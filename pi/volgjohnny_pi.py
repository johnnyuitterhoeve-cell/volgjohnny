#!/usr/bin/env python3
"""
Volg Johnny — dienst op de Raspberry Pi.

Luistert naar een geheim ntfy-topic. Stuur je daar een GPX-bestand naartoe (vanaf je telefoon:
Delen → ntfy; vanaf de pc: ntfy.sh in de browser, bestand erin slepen), dan zet deze dienst de
route in de repository `volgjohnny` (map routes/) en pusht naar GitHub. Daar rekent de GitHub
Action "Route voorbereiden" het hoogteprofiel, de klimmen en de bergnamen uit.

- Meerdere GPX'en kort na elkaar (binnen 15 minuten) met hetzelfde tekstje = één reis.
- Thuis: gedeelde map "Volg Johnny" op de Pi (Samba) met Gepland en Gereden. Erin slepen = online,
  een map met GPX'en = reis, weggooien = van de site, hernoemen = nieuwe titel.
- Tekstberichten (gelden tot het eind van de dag): "rijd clubrondje" (route vastzetten), "rijd alpen dag 3",
  "dag 4", "geen route" (uit), "automatisch" (weer zelf kiezen).
- Na elke actie stuurt de dienst een bevestiging terug in hetzelfde topic.

Instellingen (geheim, NIET in de repository): ~/volgjohnny-instellingen.json
Logboek en status: ~/volgjohnny-data/
Alleen de standaardbibliotheek van Python; geen extra pakketten nodig.
"""
import base64
import html
import json
import math
import random
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

THUIS = Path.home()
INSTELLINGEN = THUIS / 'volgjohnny-instellingen.json'
DATA = THUIS / 'volgjohnny-data'
STATUS = DATA / 'status.json'
LOG = DATA / 'volgjohnny.log'
AFZENDER = 'Volg Johnny'           # titel van onze eigen bevestigingen (die negeren we bij het lezen)
REIS_VENSTER = 15 * 60             # seconden: GPX'en binnen dit venster met hetzelfde tekstje = één reis
UA = 'volgjohnny-pi (https://github.com/johnnyuitterhoeve-cell/volgjohnny)'

slot = threading.Lock()            # één git-actie tegelijk
_app_antwoord = {}                 # id → antwoorden voor de deelpagina (zie inbox)


# ---------------------------------------------------------------- hulpjes
def log(tekst):
    regel = f"{datetime.now():%Y-%m-%d %H:%M:%S}  {tekst}"
    print(regel, flush=True)
    DATA.mkdir(exist_ok=True)
    try:
        oud = LOG.read_text(encoding='utf-8') if LOG.exists() else ''
        LOG.write_text((regel + '\n' + oud)[:300_000], encoding='utf-8')   # nieuwste bovenaan, max 300 KB
    except OSError:
        pass


def lees_json(pad, standaard):
    try:
        return json.loads(Path(pad).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return standaard


def schrijf_json(pad, data):
    Path(pad).parent.mkdir(parents=True, exist_ok=True)
    Path(pad).write_text(json.dumps(data, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')


def slug(tekst):
    t = unicodedata.normalize('NFKD', tekst).encode('ascii', 'ignore').decode().lower()
    t = re.sub(r'[^a-z0-9]+', '-', t).strip('-')
    return t[:50] or 'route'


def veilige_bestandsnaam(naam):
    stam, ext = os.path.splitext(os.path.basename(naam or 'route.gpx'))
    return slug(stam) + (ext.lower() if ext else '.gpx')


# ---------------------------------------------------------------- privacyzone rond huis
# Je huis staat alleen in ~/volgjohnny-instellingen.json ("huis": "51.12345, 3.12345").
# Online komt alleen een cirkel van 200 m waarvan het middelpunt willekeurig tot 60 m naast je huis ligt:
# je huis ligt dus altijd minstens 140 m binnen de rand, en is niet uit de cirkel af te leiden.
# (Tot 2 dec 2026: 800 m / 300 m; daarna 500/200; Johnny wilde: vanaf het begin van zijn straat.)
STRAAL = 200
VERSCHUIF = 60


def afstand_m(a, b):
    x = (b[1] - a[1]) * 111320 * math.cos(math.radians((a[0] + b[0]) / 2))
    y = (b[0] - a[0]) * 111320
    return math.hypot(x, y)


def lees_huis(inst):
    h = inst.get('huis')
    if not h:
        return None
    if isinstance(h, str):
        h = [float(x) for x in re.findall(r'-?\d+(?:\.\d+)?', h)[:2]]
    if len(h) != 2 or not (-90 <= h[0] <= 90 and -180 <= h[1] <= 180):
        raise ValueError('"huis" in de instellingen is geen geldige plek (bijv. "51.12345, 3.12345")')
    return [float(h[0]), float(h[1])]


def privacy_cirkel(inst):
    """De openbare cirkel (lat, lng, straal) of None; wordt één keer gemaakt en bewaard."""
    huis = lees_huis(inst)
    if not huis:
        return None
    status = lees_json(STATUS, {})
    p = status.get('privacy')
    if not p or afstand_m(p['huis'], huis) > 1 or p.get('straal') != STRAAL:   # nieuw huis of nieuwe maat
        hoek, d = random.uniform(0, 2 * math.pi), math.sqrt(random.random()) * VERSCHUIF
        lat = huis[0] + d * math.cos(hoek) / 111320
        lng = huis[1] + d * math.sin(hoek) / (111320 * math.cos(math.radians(huis[0])))
        p = {'huis': huis, 'lat': round(lat, 5), 'lng': round(lng, 5), 'straal': STRAAL}
        status['privacy'] = p
        schrijf_json(STATUS, status)
    return {'lat': p['lat'], 'lng': p['lng'], 'straal': p['straal']}


GPX_PUNT = re.compile(r'<(gpxx:rpt|rtept|trkpt|wpt)\b([^>]*?)(?:/>|>.*?</\1>)', re.S)


def knip_gpx(data, cirkel):
    """Haalt alle punten binnen de privacycirkel uit een GPX (tracks, routes, BaseCamp-tussenpunten, waypoints)."""
    if not cirkel:
        return data
    midden = (cirkel['lat'], cirkel['lng'])
    tekst = data.decode('utf-8', 'replace')

    def vervang(m):
        la = re.search(r'\blat\s*=\s*["\']([-\d.]+)', m.group(2))
        lo = re.search(r'\blon\s*=\s*["\']([-\d.]+)', m.group(2))
        if la and lo and afstand_m(midden, (float(la.group(1)), float(lo.group(1)))) < cirkel['straal']:
            return ''
        return m.group(0)
    vorige = None
    while vorige != tekst:                       # eerst de binnenste (gpxx:rpt), dan de punten eromheen
        vorige, tekst = tekst, GPX_PUNT.sub(vervang, tekst)
    return tekst.encode('utf-8')


def zet_privacy(inst, repo):
    """Zet privacy.json online en knipt bestaande routes bij. Binnen `slot`."""
    cirkel = privacy_cirkel(inst)
    if not cirkel:
        return
    git(repo, 'pull', '--rebase', '--autostash', controleer=False)
    pad = repo / 'privacy.json'
    if lees_json(pad, None) == cirkel and lees_json(STATUS, {}).get('privacy_geknipt'):
        return
    schrijf_json(pad, cirkel)
    for g in (repo / 'routes').glob('*/*.gpx'):
        if lees_json(g.parent / 'route.json', {}).get('voorbeeld'):
            continue
        oud = g.read_bytes()
        nieuw = knip_gpx(oud, cirkel)
        if nieuw != oud:
            g.write_bytes(nieuw)
    bewaar_en_push(repo, ['privacy.json', 'routes'], 'Privacyzone rond huis')
    status = lees_json(STATUS, {})
    status['privacy_geknipt'] = True
    schrijf_json(STATUS, status)
    log('privacyzone online gezet en routes bijgeknipt')


# ---------------------------------------------------------------- git
def git(repo, *args, controleer=True):
    r = subprocess.run(['git', '-C', str(repo), *args], capture_output=True, text=True, timeout=180)
    if controleer and r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr.strip() or r.stdout.strip()}")
    return r.stdout.strip()


def bewaar_en_push(repo, paden, bericht):
    """Zet bestanden in git (ook weggehaalde) en push; bij een botsing eerst de nieuwste versie ophalen."""
    git(repo, 'add', '-A', '--', *paden)
    if not git(repo, 'diff', '--cached', '--name-only'):
        return False
    git(repo, 'commit', '-m', bericht)
    for poging in range(4):
        try:
            git(repo, 'pull', '--rebase', '--autostash')
            git(repo, 'push')
            return True
        except RuntimeError as e:
            log(f"push mislukt (poging {poging + 1}): {e}")
            time.sleep(10 * (poging + 1))
    raise RuntimeError('push lukt niet na 4 pogingen')


# ---------------------------------------------------------------- ntfy
def ntfy_stuur(inst, topic, tekst, tags='white_check_mark'):
    if str(topic).startswith('app:'):                   # antwoord voor de deelpagina in de app
        _app_antwoord.setdefault(topic[4:], []).append(('\u26a0\ufe0f ' if tags == 'warning' else '') + tekst)
        return
    if str(topic).startswith('telegram:'):              # antwoord in de Telegram-chat in plaats van ntfy
        telegram_stuur(inst, topic.split(':', 1)[1], tekst, tags)
        return
    try:
        req = urllib.request.Request(f"{inst['ntfy_server']}/{topic}", data=tekst.encode('utf-8'),
                                     headers={'Title': AFZENDER, 'Tags': tags, 'User-Agent': UA}, method='POST')
        urllib.request.urlopen(req, timeout=20).read()
    except Exception as e:  # een bevestiging mag nooit de dienst laten vastlopen
        log(f"bevestiging sturen mislukt: {e}")


def download(url, max_bytes=20_000_000):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ValueError('bestand te groot')
    return data


def luister(inst, topic, verwerk, sleutel):
    """Blijft altijd luisteren; haalt na een storing gemiste berichten op (ntfy.sh bewaart ze ±12 uur)."""
    wacht = 5
    while True:
        status = lees_json(STATUS, {})
        sinds = status.get(sleutel) or '12h'
        url = f"{inst['ntfy_server']}/{topic}/json?since={sinds}"
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=120) as stroom:   # ntfy stuurt elke ±45 s een keepalive
                wacht = 5
                for regel in stroom:
                    if not regel.strip():
                        continue
                    m = json.loads(regel)
                    if m.get('event') != 'message':
                        continue
                    if m.get('title') != AFZENDER:
                        try:
                            verwerk(inst, topic, m)
                        except Exception as e:
                            log(f"fout bij bericht {m.get('id')}: {e}")
                            ntfy_stuur(inst, topic, f"Er ging iets mis: {e}", tags='warning')
                    status = lees_json(STATUS, {})
                    status[sleutel] = m['id']
                    schrijf_json(STATUS, status)
        except Exception as e:
            log(f"verbinding met ntfy weg ({e}); over {wacht} s opnieuw")
            time.sleep(wacht)
            wacht = min(wacht * 2, 300)


# ---------------------------------------------------------------- routes
# Standaardteksten die ntfy (of Android) zelf invult als je een bestand deelt zonder tekstje.
STANDAARD_TEKST = re.compile(r'^(you received a file|a file was shared|er is een bestand|je hebt een bestand|'
                             r'bestand gedeeld|file shared|file|bestand)\b', re.I)


def naam_uit_gpx(data, bestandsnaam):
    """Titel als je geen tekstje meestuurt: de naam in de GPX, anders een nette bestandsnaam."""
    kop = data[:200_000].decode('utf-8', 'ignore')
    for m in re.finditer(r'<name>\s*(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?\s*</name>', kop, re.S):
        naam = html.unescape(m.group(1)).strip()
        if naam:
            return naam[:80]
    stam = re.sub(r'[_\-]+', ' ', os.path.splitext(bestandsnaam)[0]).strip()
    return (stam[:1].upper() + stam[1:])[:80] or 'Route'


def reisnaam_uit(m, bestandsnaam):
    tekst = (m.get('message') or '').strip()
    if not tekst or STANDAARD_TEKST.match(tekst) or tekst == bestandsnaam:
        return None
    return tekst.splitlines()[0][:80]


def titel_uit_bestandsnaam(naam, data):
    """Titel voor een GPX die je in de map sleept: de bestandsnaam, of de naam in de GPX als de
    bestandsnaam nietszeggend is (Track_548.gpx, route.gpx, 12345.gpx)."""
    stam = os.path.splitext(naam)[0]
    if re.fullmatch(r'(?i)(track|route|rte|trk|export|activity|course|nieuw|new|gpx)?[\s_\-]*\d*', stam):
        return naam_uit_gpx(data, naam)
    stam = re.sub(r'[_]+', ' ', stam).strip()
    return (stam[:1].upper() + stam[1:])[:80]


def nieuwe_mapnaam(repo, titel, wanneer=None):
    datum = datetime.fromtimestamp(wanneer or time.time()).strftime('%Y-%m-%d')
    basis = f"{datum}-{slug(titel)}"
    naam, n = basis, 2
    while (repo / 'routes' / naam).exists():
        naam = f"{basis}-{n}"; n += 1
    return naam


def schrijf_route(repo, map_naam, bestanden, titel=None, soort=None, weekdagen=None, vervang=False, bericht=None):
    """Zet GPX'en (lijst van (naam, bytes)) in routes/<map_naam>/ en push. Roep aan binnen `slot`."""
    git(repo, 'pull', '--rebase', '--autostash', controleer=False)
    map_pad = repo / 'routes' / map_naam
    map_pad.mkdir(parents=True, exist_ok=True)
    if vervang:
        for oud in map_pad.glob('*.gpx'):
            oud.unlink()
    geschreven = []
    cirkel = lees_json(repo / 'privacy.json', None)
    for naam, data in bestanden:
        data = knip_gpx(data, cirkel)
        doel = map_pad / veilige_bestandsnaam(naam)
        n = 2
        while doel.exists():
            doel = map_pad / f"{Path(veilige_bestandsnaam(naam)).stem}-{n}.gpx"; n += 1
        doel.write_bytes(data)
        geschreven.append(doel.name)
    opzet = lees_json(map_pad / 'route.json', {})
    if titel:
        opzet['titel'] = titel
    opzet.setdefault('titel', map_naam)
    if soort is not None:                        # 'gepland' | 'gereden' | 'vast'
        opzet.pop('gereden', None); opzet.pop('vast', None); opzet.pop('weekdagen', None)
        if soort in ('gereden', 'vast'):
            opzet[soort] = True
        if soort == 'vast' and weekdagen:
            opzet['weekdagen'] = weekdagen
    schrijf_json(map_pad / 'route.json', opzet)
    bewaar_en_push(repo, [f"routes/{map_naam}"], bericht or f"Route: {map_naam}")
    return geschreven


def verwijder_route(repo, map_naam, bericht=None):
    """Haalt een route van de site (map + uitgerekende JSON + regel in het overzicht). Binnen `slot`."""
    git(repo, 'pull', '--rebase', '--autostash', controleer=False)
    shutil.rmtree(repo / 'routes' / map_naam, ignore_errors=True)
    (repo / 'routes' / f"{map_naam}.json").unlink(missing_ok=True)
    overzicht = repo / 'routes' / 'routes.json'
    lijst = lees_json(overzicht, [])
    if isinstance(lijst, list):
        schrijf_json(overzicht, [r for r in lijst if r.get('naam') != map_naam])
    bewaar_en_push(repo, ['routes'], bericht or f"Route weggehaald: {map_naam}")


# ---------------------------------------------------------------- gedeelde map (Samba)
# ~/VolgJohnny/Gepland  ← GPX'en (of een map met GPX'en = reis) hierin = online
# ~/VolgJohnny/Gereden  ← gereden routes; blijven online maar doen niet meer mee bij het herkennen
# ~/VolgJohnny/Vast     ← vaste rondjes (clubrondje): doen altijd mee, ook na 30 dagen;
#                         "Clubrondje (zaterdag).gpx" = alleen op zaterdag
# Weggooien = van de site. Hernoemen = nieuwe titel. Verplaatsen tussen de mappen = soort wijzigen.
DEEL = THUIS / 'VolgJohnny'
GEPLAND = DEEL / 'Gepland'
GEREDEN = DEEL / 'Gereden'
VAST = DEEL / 'Vast'
SOORTEN = ((GEPLAND, 'gepland'), (GEREDEN, 'gereden'), (VAST, 'vast'))
DAGNAMEN = {'zondag': 0, 'zo': 0, 'maandag': 1, 'ma': 1, 'dinsdag': 2, 'di': 2, 'woensdag': 3, 'wo': 3,
            'donderdag': 4, 'do': 4, 'vrijdag': 5, 'vr': 5, 'zaterdag': 6, 'za': 6}


def weekdagen_uit(naam):
    """'Clubrondje (zaterdag)' → ('Clubrondje', [6]); zonder dagen tussen haakjes → (naam, None)."""
    m = re.search(r'\s*\(([^)]*)\)\s*$', naam)
    if m:
        delen = [d.strip().lower() for d in re.split(r'[,&+/]|\ben\b', m.group(1)) if d.strip()]
        if delen and all(d in DAGNAMEN for d in delen):
            return naam[:m.start()].strip(), sorted({DAGNAMEN[d] for d in delen})
    return naam, None


def soort_van(opzet):
    return 'gereden' if opzet.get('gereden') else 'vast' if opzet.get('vast') else 'gepland'


def soort_oud(v):                                # koppelingen van vóór de map Vast
    return v.get('soort') or ('gereden' if v.get('gereden') else 'gepland')
VERBODEN = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def win_naam(t):
    t = VERBODEN.sub('', t).strip().rstrip('. ')
    return t[:80] or 'Route'


def uniek(map_pad, naam):
    doel = map_pad / naam
    stam, ext = os.path.splitext(naam) if naam.lower().endswith('.gpx') else (naam, '')
    n = 2
    while doel.exists():
        doel = map_pad / f"{stam} ({n}){ext}"; n += 1
    return doel


def is_gpx(p):
    return p.is_file() and p.suffix.lower() == '.gpx' and not p.name.startswith(('.', '~'))


def handtekening(p):
    """Wat er in een item zit (namen binnen een reis, grootte, tijd), zonder de naam van het item zelf."""
    if p.is_file():
        st = p.stat()
        return [['', st.st_size, st.st_mtime_ns]]
    return [[q.name, q.stat().st_size, q.stat().st_mtime_ns] for q in sorted(p.iterdir()) if is_gpx(q)]


def bekijk_map():
    """{naam: (pad, soort, handtekening)} voor alles in Gepland, Gereden en Vast."""
    items = {}
    for sub, gereden in SOORTEN:
        if not sub.is_dir():
            continue
        for p in sorted(sub.iterdir()):
            if p.name.startswith(('.', '~')) or p.name in items:
                continue
            if is_gpx(p) or (p.is_dir() and any(is_gpx(q) for q in p.iterdir())):
                items[p.name] = (p, gereden, handtekening(p))
    return items


def zoek_in_map(sleutel):
    for sub, _ in SOORTEN:
        if (sub / sleutel).exists():
            return sub / sleutel
    return None


def spiegel(repo, map_naam):
    """Zet een route die via ntfy binnenkwam (of al op de site stond) ook in de gedeelde map. Binnen `slot`."""
    if not GEPLAND.is_dir():
        return
    rdir = repo / 'routes' / map_naam
    gpx = sorted(q for q in rdir.glob('*.gpx'))
    if not gpx:
        return
    opzet = lees_json(rdir / 'route.json', {})
    if opzet.get('voorbeeld'):
        return
    titel = opzet.get('titel') or map_naam
    status = lees_json(STATUS, {})
    kop = status.setdefault('koppeling', {})
    oud = next((k for k, v in kop.items() if v['map'] == map_naam), None)
    pad = zoek_in_map(oud) if oud else None
    if pad and pad.is_file() and len(gpx) == 1:
        return                                   # staat er al
    basis = pad.parent if pad else dict((b, a) for a, b in SOORTEN)[soort_van(opzet)]
    if pad:                                      # bijv. losse GPX wordt een reis: opnieuw opbouwen
        shutil.rmtree(pad) if pad.is_dir() else pad.unlink()
        kop.pop(oud, None)
    if len(gpx) == 1:
        doel = uniek(basis, win_naam(titel) + '.gpx')
        shutil.copyfile(gpx[0], doel)
    else:
        doel = uniek(basis, win_naam(titel))
        doel.mkdir()
        for g in gpx:
            shutil.copyfile(g, doel / g.name)
    kop[doel.name] = {'map': map_naam, 'sig': handtekening(doel), 'soort': dict(SOORTEN)[basis]}
    schrijf_json(STATUS, status)
    log(f"in de gedeelde map gezet: {basis.name}/{doel.name}")


def lees_gpx_item(pad):
    """(naam, bytes) per GPX in een item; controleert dat het echte GPX'en zijn."""
    bestanden = [pad] if pad.is_file() else sorted(q for q in pad.iterdir() if is_gpx(q))
    uit = []
    for q in bestanden:
        data = q.read_bytes()
        if len(data) > 20_000_000:
            raise ValueError(f"'{q.name}' is te groot")
        if b'<gpx' not in data[:5000]:
            raise ValueError(f"'{q.name}' lijkt geen geldige GPX")
        uit.append((q.name, data))
    return uit


def synchroniseer(inst, repo, nu, mislukt):
    """Vergelijkt de gedeelde map met wat er online staat en voert de verschillen door. Binnen `slot`."""
    topic = inst['route_topic']
    status = lees_json(STATUS, {})
    kop = status.setdefault('koppeling', {})
    weg = [k for k in kop if k not in nu]
    nieuw = [k for k in nu if k not in kop]

    def bewaar():
        schrijf_json(STATUS, status)

    # hernoemd: zelfde inhoud, andere naam → alleen de titel aanpassen
    for k in list(nieuw):
        for w in list(weg):
            if kop[w]['sig'] == nu[k][2]:
                pad, soort, sig = nu[k]
                titel, weekdagen = weekdagen_uit(os.path.splitext(k)[0] if pad.is_file() else k)
                schrijf_route(repo, kop[w]['map'], [], titel=titel, soort=soort, weekdagen=weekdagen,
                              bericht=f"Route hernoemd: {titel}")
                was = soort_oud(kop[w])
                kop[k] = dict(kop.pop(w), sig=sig, soort=soort); kop[k].pop('gereden', None); bewaar()
                nieuw.remove(k); weg.remove(w)
                ntfy_stuur(inst, topic, f"{titel}: " + ('nu een vaste route' if soort == 'vast' and was != 'vast'
                                                        else f"nu {soort}" if soort != was else 'nieuwe titel'))
                break

    for k in nieuw:
        pad, soort, sig = nu[k]
        if mislukt.get(k) == sig:
            continue
        try:
            bestanden = lees_gpx_item(pad)
            naam, weekdagen = weekdagen_uit(os.path.splitext(k)[0] if pad.is_file() else k)
            titel = titel_uit_bestandsnaam(naam + '.gpx', bestanden[0][1]) if pad.is_file() else naam
            map_naam = nieuwe_mapnaam(repo, titel)
            schrijf_route(repo, map_naam, bestanden, titel=titel, soort=soort, weekdagen=weekdagen,
                          bericht=f"Route uit de map: {map_naam}")
            kop[k] = {'map': map_naam, 'sig': sig, 'soort': soort}; bewaar()
            mislukt.pop(k, None)
            dagen = f" ({len(bestanden)} dagen)" if len(bestanden) > 1 else ''
            antwoord = f"Route online: {titel}{dagen}. Over een paar minuten op volgjohnny.nl/route.html?r={map_naam}"
            log(antwoord); ntfy_stuur(inst, topic, antwoord)
        except Exception as e:
            mislukt[k] = sig
            log(f"'{k}' uit de map lukt niet: {e}")
            ntfy_stuur(inst, topic, f"'{k}' uit de map lukt niet: {e}", tags='warning')

    for k, (pad, soort, sig) in nu.items():
        if k not in kop or k in nieuw:
            continue
        v = kop[k]
        if v['sig'] != sig and mislukt.get(k) != sig:
            try:
                bestanden = lees_gpx_item(pad)
                schrijf_route(repo, v['map'], bestanden, soort=soort, weekdagen=weekdagen_uit(os.path.splitext(k)[0])[1],
                              vervang=True, bericht=f"Route bijgewerkt: {v['map']}")
                v.update(sig=sig, soort=soort); v.pop('gereden', None); bewaar()
                ntfy_stuur(inst, topic, f"Route bijgewerkt: {k}")
            except Exception as e:
                mislukt[k] = sig
                ntfy_stuur(inst, topic, f"'{k}' bijwerken lukt niet: {e}", tags='warning')
        elif soort_oud(v) != soort:
            schrijf_route(repo, v['map'], [], soort=soort, weekdagen=weekdagen_uit(os.path.splitext(k)[0])[1],
                          bericht=f"Route naar {soort}: {v['map']}")
            v['soort'] = soort; v.pop('gereden', None); bewaar()
            log(f"{k}: nu {soort}")
            if soort == 'vast':
                ntfy_stuur(inst, topic, f"{os.path.splitext(k)[0]} is nu een vaste route.")

    for k in weg:
        map_naam = kop[k]['map']
        verwijder_route(repo, map_naam, bericht=f"Route weggehaald: {map_naam}")
        kop.pop(k); bewaar()
        antwoord = f"Route van de site gehaald: {os.path.splitext(k)[0]}"
        log(antwoord); ntfy_stuur(inst, topic, antwoord)


def volg_gereden(inst, repo):
    """Het archief-script zet "gereden": true in route.json als je een route voor ≥ 50% gereden hebt.
    Dan verhuist het bestand in de gedeelde map van Gepland naar Gereden. Binnen `slot`."""
    git(repo, 'pull', '--rebase', '--autostash', controleer=False)
    status = lees_json(STATUS, {})
    kop = status.get('koppeling', {})
    for k, v in list(kop.items()):
        if soort_oud(v) != 'gepland':
            continue
        opzet = lees_json(repo / 'routes' / v['map'] / 'route.json', {})
        pad = GEPLAND / k
        if not opzet.get('gereden') or not pad.exists():
            continue
        doel = uniek(GEREDEN, k)
        shutil.move(str(pad), str(doel))
        kop.pop(k)
        v.update(soort='gereden', sig=handtekening(doel)); v.pop('gereden', None)
        kop[doel.name] = v
        schrijf_json(STATUS, status)
        dagen = opzet.get('gereden_dagen') or {}
        pct = round(sum(x['pct'] for x in dagen.values()) / max(len(dagen), 1)) if dagen else None
        antwoord = f"{opzet.get('titel', k)} staat nu bij Gereden" + (f" ({pct}% gereden)" if pct else '') + '.'
        log(antwoord)
        ntfy_stuur(inst, inst['route_topic'], antwoord)


# ---------------------------------------------------------------- geleerde rondjes
# Het archief zet in geleerd/kandidaten.json ritten die je ≥ 3 keer reed (zie scripts/archiveer.mjs).
# Een nieuw rondje verschijnt op de stuurpagina in de app (kaartje 'Geleerde rondjes', naam geven + Bewaren).
# Johnny krijgt een melding in de app (alleen op zijn eigen telefoon, zie johnny_melding). Tekstjes als reserve:
#   "bewaar rondje 1 Woon-werk"  → GPX in de map Vast als "Woon-werk (maandag, woensdag).gpx" (= vaste route op die dagen)
#   "weg rondje 1"               → niet meer voorstellen
#   "rondjes"                    → lijstje van de voorstellen
WEEKDAG = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag']
KORT = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za']


def rondje_regel(k):
    dagen = '/'.join(KORT[d] for d in k.get('dagen', []))
    return f"rondje {k['nr']}: {k.get('keer', len(k['ritten']))}× gereden, {str(k.get('km', '?')).replace('.', ',')} km, {dagen} rond {k.get('tijd', '?')}"


WORKER = 'https://volgjohnny-push.johnnyuitterhoeve.workers.dev'


def johnny_melding(inst, titel, tekst, url='https://volgjohnny.nl/stuur/'):
    """Melding in de Volg Johnny-app op Johnny's eigen telefoon(s), niet bij volgers.
    Bewijs: de inbox-sleutel (de worker vraagt GitHub of die bij de privé inbox kan). True als er een toestel was."""
    if not inst.get('inbox_token'):
        return False
    verzoek = urllib.request.Request(WORKER + '/voor-johnny', method='POST',
                                     data=json.dumps({'titel': titel, 'tekst': tekst, 'url': url}).encode(),
                                     headers={'Content-Type': 'application/json', 'User-Agent': UA,
                                              'Authorization': f"Bearer {inst['inbox_token']}"})
    try:
        with urllib.request.urlopen(verzoek, timeout=30) as a:
            uit = json.load(a)
        return uit.get('toestellen', 0) > 0
    except Exception as e:
        log(f"melding voor Johnny lukte niet: {e}")
        return False


def volg_geleerd(inst, repo):
    """Meldt een nieuw geleerd rondje één keer in de app op Johnny's telefoon. Binnen `slot`; de pull deed volg_gereden al."""
    kand = lees_json(repo / 'geleerd' / 'kandidaten.json', [])
    status = lees_json(STATUS, {})
    gemeld = set(status.get('geleerd_gemeld', []))
    for k in kand:
        if k.get('status') != 'nieuw' or k['id'] in gemeld:
            continue
        dagen = '/'.join(KORT[d] for d in k.get('dagen', []))
        if not johnny_melding(inst, 'Nieuw rondje geleerd 🚴',
                              f"{k.get('keer', len(k['ritten']))}× gereden, {str(k.get('km', '?')).replace('.', ',')} km, {dagen}. "
                              "Tik om het een naam te geven."):
            continue                                 # nog geen telefoon aangemeld of geen verbinding: later opnieuw
        gemeld.add(k['id'])
        log(f"geleerd rondje {k['nr']} gemeld in de app")
    status['geleerd_gemeld'] = sorted(gemeld)
    schrijf_json(STATUS, status)


def rondje_opdracht(inst, repo, topic, tekst):
    """'bewaar rondje 1 naam' / 'weg rondje 1' / 'rondjes'. Geeft True als het een rondje-opdracht was."""
    bewaar = re.fullmatch(r'(?i)bewaar\s+rondje\s+(\d+)\s*(.*)', tekst)
    weg = re.fullmatch(r'(?i)(?:weg|verwijder)\s+rondje\s+(\d+)', tekst)
    if not (bewaar or weg or tekst.lower() in ('rondjes', 'geleerde rondjes')):
        return False
    with slot:
        git(repo, 'pull', '--rebase', '--autostash', controleer=False)
        pad = repo / 'geleerd' / 'kandidaten.json'
        kand = lees_json(pad, [])
        if not (bewaar or weg):
            open_ = [k for k in kand if k.get('status') == 'nieuw']
            ntfy_stuur(inst, topic, ('Voorstellen:\n' + '\n'.join(rondje_regel(k) for k in open_)) if open_
                       else 'Er staan geen geleerde rondjes klaar. Na 3 keer hetzelfde rondje komt er vanzelf een voorstel.')
            return True
        nr = int((bewaar or weg).group(1))
        k = next((x for x in kand if x.get('nr') == nr), None)
        if not k:
            ntfy_stuur(inst, topic, f"Rondje {nr} bestaat niet. Stuur \"rondjes\" voor het lijstje.", tags='warning')
            return True
        if weg:
            k['status'] = 'weg'
            antwoord = f"Rondje {nr} wordt niet meer voorgesteld."
        else:
            naam = win_naam(bewaar.group(2).strip() or f"Rondje {nr}")
            dagen = k.get('dagen') or []
            achter = f" ({', '.join(WEEKDAG[d] for d in dagen)})" if 0 < len(dagen) < 6 else ''
            gpx = (repo / 'geleerd' / f"{k['id']}.gpx").read_bytes()
            if VAST.is_dir():                    # de map-bewaker zet hem online als vaste route
                doel = uniek(VAST, naam + achter + '.gpx')
                doel.write_bytes(gpx)
            else:
                titel, wd = weekdagen_uit(naam + achter)
                schrijf_route(repo, nieuwe_mapnaam(repo, titel), [(naam + '.gpx', gpx)], titel=titel, soort='vast',
                              weekdagen=wd, bericht=f"Geleerd rondje: {titel}")
            k.update(status='goed', naam=naam)
            antwoord = (f"'{naam}' is nu een vaste route" + (f" op {', '.join(WEEKDAG[d] for d in dagen)}" if achter else '') +
                        ". Hij staat in de map Vast; over een paar minuten ook op de site.")
        schrijf_json(pad, kand)
        bewaar_en_push(repo, ['geleerd'], f"Geleerd rondje {nr}: {k['status']}")
    log(antwoord)
    ntfy_stuur(inst, topic, antwoord)
    return True


def reis_opdracht(inst, repo, topic, tekst):
    """'hernoem reis <naam> <nieuwe titel>' (van de stuurpagina). True als het deze opdracht was."""
    m = re.fullmatch(r'(?i)hernoem\s+reis\s+([\w-]+)\s+(.+)', tekst.strip())
    if not m:
        return False
    naam, titel = m.group(1), m.group(2).strip()[:80]
    with slot:
        git(repo, 'pull', '--rebase', '--autostash', controleer=False)
        pad = repo / 'reizen' / f'{naam}.json'
        reis = lees_json(pad, None)
        if not reis:
            antwoord = f"De reis {naam} bestaat niet (meer)."
        else:
            reis.update(titel=titel, titelZelf=True)
            pad.write_text(json.dumps(reis, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')   # compact, zoals het archief
            lijst = lees_json(repo / 'reizen' / 'reizen.json', [])
            for r in lijst:
                if r.get('naam') == naam:
                    r['titel'] = titel
            schrijf_json(repo / 'reizen' / 'reizen.json', lijst)
            paden = ['reizen']
            for rit in reis.get('ritten', []):
                rp = repo / 'archief' / 'ritten' / f'{rit}.json'
                det = lees_json(rp, None)
                if det is not None:
                    det['reisTitel'] = titel
                    schrijf_json(rp, det)
                    paden.append(f'archief/ritten/{rit}.json')
            bewaar_en_push(repo, paden, f"Reis {naam} heet nu {titel}")
            antwoord = f"De reis heet nu '{titel}'."
    log(antwoord)
    ntfy_stuur(inst, topic, antwoord)
    return True


def bewaak_map(inst):
    """Kijkt elke 10 s in de gedeelde map; handelt pas als er 10 s niets meer verandert (kopiëren klaar)."""
    repo = Path(os.path.expanduser(inst['repo']))
    vorige, mislukt, eerste, laatst_gekeken = None, {}, True, 0
    while True:
        try:
            if GEPLAND.is_dir() and GEREDEN.is_dir() and time.time() - laatst_gekeken > 300:
                laatst_gekeken = time.time()             # elke 5 min: zijn er routes gereden?
                with slot:
                    volg_gereden(inst, repo)
                    volg_geleerd(inst, repo)
                vorige = None
            if GEPLAND.is_dir() and GEREDEN.is_dir():
                VAST.mkdir(exist_ok=True)
                if eerste:                        # routes die al online staan ook in de map zetten
                    with slot:
                        bekend = {v['map'] for v in lees_json(STATUS, {}).get('koppeling', {}).values()}
                        git(repo, 'pull', '--rebase', '--autostash', controleer=False)
                        for d in sorted((repo / 'routes').iterdir()):
                            if d.is_dir() and d.name not in bekend:
                                spiegel(repo, d.name)
                    eerste = False
                nu = bekijk_map()
                staat = {k: (g, s) for k, (p, g, s) in nu.items()}
                if staat == vorige:
                    kop = lees_json(STATUS, {}).get('koppeling', {})
                    if staat != {k: (soort_oud(v), v['sig']) for k, v in kop.items()}:
                        with slot:
                            synchroniseer(inst, repo, bekijk_map(), mislukt)
                        nu = bekijk_map()
                        staat = {k: (g, s) for k, (p, g, s) in nu.items()}
                vorige = staat
        except Exception as e:
            log(f"fout bij de gedeelde map: {e}")
        time.sleep(10)


# ---------------------------------------------------------------- ntfy-routes
def verwerk_route(inst, topic, m):
    repo = Path(os.path.expanduser(inst['repo']))
    bijlage = m.get('attachment')
    tekst = (m.get('message') or '').strip()

    if not bijlage:                                  # tekstbericht: bijsturen
        commando = tekst.lower()
        actief_pad = repo / 'routes' / 'actief.json'
        actief = lees_json(actief_pad, {'modus': 'auto'})
        status = lees_json(STATUS, {})
        tot_vanavond = ' (tot het eind van de dag).'
        if rondje_opdracht(inst, repo, topic, tekst) or reis_opdracht(inst, repo, topic, tekst):
            return
        rijd = re.fullmatch(r'rijd\s+(.+?)(?:\s+dag\s*(\d+))?', commando)
        if commando in ('club aan', 'club uit', 'met de club', 'tca aan', 'tca uit'):
            aan = commando in ('club aan', 'met de club', 'tca aan')
            club = {'club': aan, 'datum': datetime.now().strftime('%Y-%m-%d')}    # tcarendskerke.nl leest dit
            with slot:
                git(repo, 'pull', '--rebase', '--autostash', controleer=False)
                schrijf_json(repo / 'club.json', club)
                bewaar_en_push(repo, ['club.json'], f"Club: {'aan' if aan else 'uit'}")
            antwoord = ('Je rijdt vandaag met de club: zodra je live bent, staat "TCA is live" op tcarendskerke.nl.'
                        if aan else 'Club staat uit: op tcarendskerke.nl staat geen live-melding.')
            log(antwoord)
            ntfy_stuur(inst, topic, antwoord)
            return
        if commando in ('geen route', 'route uit', 'uit'):
            actief = {'modus': 'uit'}
            antwoord = 'Geplande route staat uit' + tot_vanavond + ' Stuur "automatisch" om hem eerder weer aan te zetten.'
        elif commando in ('automatisch', 'auto', 'route aan', 'aan'):
            actief = {'modus': 'auto'}
            antwoord = 'De site kiest de route weer zelf, op basis van je positie.'
        elif rijd:
            gezocht = slug(rijd.group(1))
            lijst = [r for r in lees_json(repo / 'routes' / 'routes.json', []) if not r.get('voorbeeld')]
            treffers = ([r for r in lijst if slug(r.get('titel', '')) == gezocht] or
                        [r for r in lijst if gezocht in slug(r.get('titel', '')) or gezocht in r['naam']])
            if not treffers:
                ntfy_stuur(inst, topic, f"Geen route gevonden met '{rijd.group(1)}'.", tags='warning')
                return
            r = sorted(treffers, key=lambda r: r['naam'])[-1]           # bij twijfel de nieuwste
            actief = {'modus': 'route', 'route': r['naam']}
            if rijd.group(2):
                actief['dag'] = int(rijd.group(2))
            antwoord = (f"'{r.get('titel')}'" + (f" dag {actief['dag']}" if 'dag' in actief else '') +
                        ' staat vast als je route' + tot_vanavond)
        elif re.fullmatch(r'dag\s*\d+', commando):
            dag = int(re.findall(r'\d+', commando)[0])
            route = actief.get('route') if actief.get('modus') == 'route' else status.get('laatste_route')
            actief = {'modus': 'route', 'route': route, 'dag': dag}
            antwoord = f"Dag {dag} van '{route or '?'}' staat vast als je route" + tot_vanavond
        else:
            log(f"onbekend bericht genegeerd: {tekst[:60]}")
            return
        actief['datum'] = datetime.now().strftime('%Y-%m-%d')   # geldt alleen vandaag; morgen weer automatisch
        actief['tijd'] = datetime.now().isoformat(timespec='seconds')
        with slot:
            git(repo, 'pull', '--rebase', '--autostash', controleer=False)
            schrijf_json(actief_pad, actief)
            bewaar_en_push(repo, ['routes/actief.json'], f"Route: {commando}")
        log(antwoord)
        ntfy_stuur(inst, topic, antwoord)
        return

    naam = bijlage.get('name') or 'route.gpx'
    if not naam.lower().endswith('.gpx'):
        ntfy_stuur(inst, topic, f"'{naam}' is geen GPX-bestand; ik heb het genegeerd.", tags='warning')
        return
    data = bijlage.get('data') or download(bijlage['url'])
    if b'<gpx' not in data[:5000]:
        raise ValueError(f"'{naam}' lijkt geen geldige GPX")

    status = lees_json(STATUS, {})
    reis = reisnaam_uit(m, naam)                 # alleen mét een tekstje kunnen GPX'en samen een reis worden
    titel = reis or naam_uit_gpx(data, naam)
    nu = m.get('time') or time.time()
    zelfde_reis = (reis and status.get('laatste_route') and nu - status.get('laatste_route_tijd', 0) < REIS_VENSTER
                   and status.get('laatste_reisnaam') == reis
                   and (repo / 'routes' / status['laatste_route']).is_dir())
    with slot:
        map_naam = status['laatste_route'] if zelfde_reis else nieuwe_mapnaam(repo, titel, nu)
        schrijf_route(repo, map_naam, [(naam, data)], titel=None if zelfde_reis else titel,
                      bericht=f"Route ontvangen: {map_naam}/{veilige_bestandsnaam(naam)}")
        spiegel(repo, map_naam)

    aantal = len(list((repo / 'routes' / map_naam).glob('*.gpx')))
    status = lees_json(STATUS, {})
    status.update({'laatste_route': map_naam, 'laatste_route_tijd': nu, 'laatste_reisnaam': reis})
    schrijf_json(STATUS, status)
    antwoord = (f"Route ontvangen: {titel}" + (f" (bestand {aantal})" if aantal > 1 else '') +
                f". Over een paar minuten staat hij op volgjohnny.nl/route.html?r={map_naam}")
    log(antwoord)
    ntfy_stuur(inst, topic, antwoord)


# ---------------------------------------------------------------- foto's onderweg
# Deel een foto naar het geheime foto-topic (Android: Delen → ntfy). De Pi:
#  - haalt alle EXIF/GPS eruit, maakt een grote versie (±2000 px) en een kleine (480 px); geen originelen online;
#  - zoekt waar je op dat moment was: de Bryton-positie op het tijdstip van de foto (EXIF-tijd, anders verzendtijd);
#  - binnen de privacyzone rond huis: foto wel online, maar zonder plek;
#  - zet het in fotos/sessies/<Bryton-sessie>.json en pusht; site toont ze op de live kaart en bij de rit.
# Tekstje bij de foto = onderschrift. Tekstbericht "verwijder laatste foto" haalt de laatste weer weg.
SCRIPT_URL = ('https://script.google.com/macros/s/AKfycbzcBnyV376SO_-_Hg8-GMpIrOOg2_t5mL4VVxR1YcaxaGQETP3gK6xpf7CbVyvtMF0M'
              '/exec?format=json')
FOTO_GROOT, FOTO_KLEIN = 2000, 480
FOTO_NA = 30 * 60 * 1000             # ms: foto mag tijdens de rit of tot een half uur na het laatste punt
_historie = {}                        # sessie → (opgehaald_om, punten)


def haal_json(url, timeout=30):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def bryton_api(sessie):
    return f"https://gr{sessie.split('-')[0]}.brytonsport.com/api/v1/report/{sessie}"


def historie(sessie):
    oud = _historie.get(sessie)
    if oud and time.time() - oud[0] < 60:
        return oud[1]
    pts = list(oud[1]) if oud else []
    while True:
        d = haal_json(f"{bryton_api(sessie)}/history?skip={len(pts)}&limit=100")
        data = (d.get('result') or {}).get('data') or []
        pts.extend(data)
        if len(data) < 100:
            break
    _historie[sessie] = (time.time(), pts)
    return pts


def foto_tijd(img, verzonden_ms):
    """EXIF-opnametijd (met tijdzone als die erin staat, anders Nederlandse tijd), anders verzendtijd. In ms."""
    try:
        from zoneinfo import ZoneInfo
        exif = img.getexif()
        sub = exif.get_ifd(0x8769) if hasattr(exif, 'get_ifd') else {}
        t = sub.get(36867) or exif.get(306)
        if t:
            dt = datetime.strptime(str(t).strip()[:19], '%Y:%m:%d %H:%M:%S')
            off = sub.get(36881)
            if off and re.fullmatch(r'[+-]\d\d:\d\d', str(off).strip()):
                dt = datetime.fromisoformat(dt.strftime('%Y-%m-%dT%H:%M:%S') + str(off).strip())
            else:
                dt = dt.replace(tzinfo=ZoneInfo('Europe/Amsterdam'))
            ms = int(dt.timestamp() * 1000)
            if abs(ms - verzonden_ms) < 7 * 864e5:      # onzin-tijden (camera verkeerd ingesteld) negeren
                return ms, 'opname'
    except Exception:
        pass
    return verzonden_ms, 'verzonden'


def dag_van(ms):
    return datetime.fromtimestamp(ms / 1000).strftime('%Y-%m-%d')


def rit_punten(repo, sessie, rit=None):
    """Bryton-punten van een sessie; lukt dat niet (oude rit), dan de punten uit het archief zonder tijd.
    Strava-activiteiten (sessie 'strava-…') hebben geen Bryton-historie: meteen het archief."""
    try:
        if str(sessie).startswith('strava-'):
            raise LookupError('geen Bryton')
        pts = historie(sessie)
        if pts:
            return pts, True
    except LookupError:
        pass
    except Exception as e:
        log(f"Bryton-historie {sessie} lukt niet: {e}")
    if rit:
        detail = lees_json(repo / 'archief' / 'ritten' / f"{rit['id']}.json", {})
        seg = [p for p in (detail.get('segmenten') or {}).get(sessie, []) if p]
        return [{'location': {'lat': p[0], 'lng': p[1]}} for p in seg], False
    return [], False


def zoek_plek(repo, ms, verzonden=None, gps=None, met_tijd=True):
    """Bij welke rit hoort de foto, en waar? Kijkt naar datum, tijd en plek (GPS in de foto).
    → (sessie, punt) met punt = {'location', 'distance'} of None (bij de rit, zonder plek); niets: (None, None).
      1. gemaakt tijdens de rit (of tot een half uur erna): plek uit de foto-GPS als die bij de rit past,
         anders de Bryton-positie op dat moment;
      2. op de dag van een rit, met GPS vlak bij het gereden spoor (≤ 500 m): die rit, op de GPS-plek;
      3. op de dag van een rit (zonder bruikbare GPS): die rit, zonder plek."""
    index = lees_json(repo / 'archief' / 'ritten.json', [])
    ritten = [(s_, r) for r in index for s_ in reversed(r.get('sessies', []))]
    try:
        r = haal_json(SCRIPT_URL, timeout=40)
        m = re.search(r'[?&]id=([\w-]+)', r.get('link') or '')
        if r.get('actief') and m and not any(s_ == m.group(1) for s_, _ in ritten):
            ritten.insert(0, (m.group(1), None))
    except Exception as e:
        log(f"Apps Script niet bereikbaar: {e}")
    dag = dag_van(ms if met_tijd else (verzonden or ms))

    def dichtst(pts, lat, lng):
        return min(pts, key=lambda p: afstand_m((lat, lng), (p['location']['lat'], p['location']['lng'])))

    def op_gps(pts, p_tijd=None):
        if not gps:
            return p_tijd
        bij = dichtst(pts, gps[0], gps[1])
        if afstand_m((gps[0], gps[1]), (bij['location']['lat'], bij['location']['lng'])) > 1000:
            return p_tijd                                    # GPS past niet bij de rit: Bryton-positie houden
        return {'location': {'lat': gps[0], 'lng': gps[1]}, 'distance': bij.get('distance') or (p_tijd or {}).get('distance')}

    zelfde_dag = []
    for sessie, rit in ritten:
        if rit and dag not in (dag_van(rit.get('start', 0)), dag_van(rit.get('eind', 0))) and not (
                met_tijd and rit.get('start', 0) <= ms <= rit.get('eind', 0) + FOTO_NA):
            continue
        pts, met_tijden = rit_punten(repo, sessie, rit)
        if not pts:
            continue
        if met_tijden and dag not in (dag_van(pts[0]['timestamp']), dag_van(pts[-1]['timestamp'])):
            continue
        zelfde_dag.append((sessie, pts, met_tijden))
        if met_tijd and not met_tijden and rit and rit.get('bron') == 'strava' and rit.get('start', 0) <= ms <= rit.get('eind', 0) + FOTO_NA:
            return sessie, op_gps(pts) if gps else None                                         # 1 (Strava: tijd uit het archief)
        if met_tijd and met_tijden and pts[0]['timestamp'] <= ms <= pts[-1]['timestamp'] + FOTO_NA:
            return sessie, op_gps(pts, min(pts, key=lambda p: abs(p['timestamp'] - ms)))       # 1
    if gps:
        beste = None
        for sessie, pts, _ in zelfde_dag:
            bij = dichtst(pts, gps[0], gps[1])
            d = afstand_m((gps[0], gps[1]), (bij['location']['lat'], bij['location']['lng']))
            if d <= 500 and (not beste or d < beste[0]):
                beste = (d, sessie, pts)
        if beste:
            return beste[1], op_gps(beste[2])                                                      # 2
    if zelfde_dag:
        return zelfde_dag[0][0], None                                                              # 3
    return None, None


def rit_label(repo, sessie):
    for rit in lees_json(repo / 'archief' / 'ritten.json', []):
        if sessie in rit.get('sessies', []):
            d = datetime.fromtimestamp(rit['start'] / 1000)
            return f"je rit van {['ma','di','wo','do','vr','za','zo'][d.weekday()]} {d.day} {['jan','feb','mrt','apr','mei','jun','jul','aug','sep','okt','nov','dec'][d.month - 1]}"
    return 'je rit van vandaag'


def hoogte_van(lat, lng):
    try:
        j = haal_json(f"https://api.open-meteo.com/v1/elevation?latitude={lat:.5f}&longitude={lng:.5f}", timeout=15)
        return round(j['elevation'][0])
    except Exception:
        return None


def zet_uitleg():
    """Zet 'LEES MIJ - zo werkt het.txt' in de gedeelde map (Windows-regeleinden, voor Kladblok)."""
    try:
        bron = Path(__file__).with_name('LEES-MIJ.txt')
        if DEEL.is_dir() and bron.exists():
            tekst = bron.read_text(encoding='utf-8').replace('\r\n', '\n').replace('\n', '\r\n')
            doel = DEEL / 'LEES MIJ - zo werkt het.txt'
            if not doel.exists() or doel.read_text(encoding='utf-8-sig', errors='ignore') != tekst:
                doel.write_text(tekst, encoding='utf-8-sig', newline='')
    except Exception as e:
        log(f"uitleg in de gedeelde map lukt niet: {e}")


def maak_versies(data):
    """(groot_jpg, klein_jpg, breedte, hoogte, opname_img) — zonder EXIF (geen GPS, geen toestel)."""
    from io import BytesIO
    from PIL import Image, ImageOps
    img = Image.open(BytesIO(data))
    img.load()
    gedraaid = ImageOps.exif_transpose(img).convert('RGB')
    uit = []
    for maat, kwaliteit in ((FOTO_GROOT, 82), (FOTO_KLEIN, 78)):
        kopie = gedraaid.copy()
        kopie.thumbnail((maat, maat), Image.LANCZOS)
        buf = BytesIO()
        kopie.save(buf, 'JPEG', quality=kwaliteit, optimize=True, progressive=True)   # geen exif= → alles eruit
        uit.append((buf.getvalue(), kopie.size))
    return uit[0][0], uit[1][0], uit[0][1][0], uit[0][1][1], img


VIDEO_EXT = ('.mp4', '.mov', '.m4v', '.3gp', '.webm', '.mkv')
VIDEO_MAX_S = 60                      # langere video's: alleen de eerste minuut
VIDEO_MAAT = 1280                     # langste zijde (720p)


def maak_video(data):
    """Video kleiner maken voor de site (H.264, max. 1280 px, max. VIDEO_MAX_S s, zonder metadata = zonder GPS)
    plus een voorplaatje. → {'mp4', 'groot', 'klein', 'b', 'h', 'duur', 'ms' (opname, UTC) of None, 'gps' of None}."""
    import tempfile, subprocess
    with tempfile.TemporaryDirectory() as tmp:
        bron, uit, plaat = Path(tmp) / 'bron', Path(tmp) / 'uit.mp4', Path(tmp) / 'plaat.jpg'
        bron.write_bytes(data)
        info = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', str(bron)],
                                         capture_output=True, text=True, timeout=60, check=True).stdout or '{}')
        if not any(st.get('codec_type') == 'video' for st in info.get('streams', [])):
            raise ValueError('geen video')
        tags = {k.lower(): v for k, v in ((info.get('format') or {}).get('tags') or {}).items()}
        for st in info.get('streams', []):
            for k, v in (st.get('tags') or {}).items():
                tags.setdefault(k.lower(), v)
        duur = float((info.get('format') or {}).get('duration') or 0)
        ms = None
        t = tags.get('creation_time') or tags.get('com.apple.quicktime.creationdate')
        if t:
            try:
                ms = int(datetime.fromisoformat(t.replace('Z', '+00:00')).timestamp() * 1000)
            except ValueError:
                pass
        gps = None
        plek = tags.get('location') or tags.get('com.apple.quicktime.location.iso6709') or tags.get('location-eng') or ''
        g = re.match(r'([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)', plek)
        if g and not (float(g.group(1)) == 0 and float(g.group(2)) == 0):
            gps = (float(g.group(1)), float(g.group(2)), None)
        subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', str(bron), '-t', str(VIDEO_MAX_S),
                        '-map', '0:v:0', '-map', '0:a:0?',
                        '-vf', f"scale=w='min({VIDEO_MAAT},iw)':h='min({VIDEO_MAAT},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
                        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-profile:v', 'main',
                        '-c:a', 'aac', '-b:a', '96k', '-ac', '1',
                        '-map_metadata', '-1', '-map_chapters', '-1', '-movflags', '+faststart', str(uit)],
                       capture_output=True, timeout=900, check=True)
        subprocess.run(['ffmpeg', '-y', '-v', 'error', '-ss', str(min(1.0, duur / 2)), '-i', str(uit), '-frames:v', '1',
                        '-q:v', '3', str(plaat)], capture_output=True, timeout=120, check=True)
        groot, klein, b, h, _ = maak_versies(plaat.read_bytes())
        return {'mp4': uit.read_bytes(), 'groot': groot, 'klein': klein, 'b': b, 'h': h,
                'duur': round(min(duur, VIDEO_MAX_S)), 'ms': ms, 'gps': gps}


def verwerk_foto(inst, topic, m):
    repo = Path(os.path.expanduser(inst['repo']))
    bijlage = m.get('attachment')
    tekst = (m.get('message') or '').strip()

    if not bijlage:
        if tekst.lower() in ('verwijder laatste foto', 'weg', 'laatste foto weg', 'verwijder'):
            with slot:
                git(repo, 'pull', '--rebase', '--autostash', controleer=False)
                status = lees_json(STATUS, {})
                laatste = status.get('laatste_foto')
                if not laatste:
                    ntfy_stuur(inst, topic, 'Er is geen foto om weg te halen.', tags='warning'); return
                lijst_pad = repo / laatste['lijst']
                lijst = lees_json(lijst_pad, {'fotos': []})
                for f in lijst['fotos']:                  # reisfoto: ook het origineel uit de gedeelde map
                    if f['bestand'] == laatste['bestand'] and str(f.get('bron', '')).startswith('map:'):
                        rel = f['bron'][4:]
                        (FOTOS_MAP / rel).unlink(missing_ok=True)
                        status.get('reisfotos', {}).pop(rel, None)
                lijst['fotos'] = [f for f in lijst['fotos'] if f['bestand'] != laatste['bestand']]
                for b in (laatste['bestand'], laatste['klein'], laatste.get('video')):
                    if b:
                        (repo / b).unlink(missing_ok=True)
                if lijst['fotos']:
                    schrijf_json(lijst_pad, lijst)
                else:
                    lijst_pad.unlink(missing_ok=True)
                bewaar_en_push(repo, ['fotos'], 'Foto weggehaald')
                status.pop('laatste_foto', None); schrijf_json(STATUS, status)
            ntfy_stuur(inst, topic, 'De laatste video is weggehaald.' if laatste.get('video') else 'De laatste foto is weggehaald.')
        else:
            log(f"onbekend foto-bericht genegeerd: {tekst[:60]}")
        return

    naam = bijlage.get('name') or 'foto.jpg'
    is_video = (bijlage.get('type') or '').startswith('video') or naam.lower().endswith(VIDEO_EXT)
    data = bijlage.get('data') or download(bijlage['url'], max_bytes=60_000_000 if is_video else 30_000_000)
    verzonden = int((m.get('time') or time.time()) * 1000)
    video = None
    if is_video:
        try:
            video = maak_video(data)
        except Exception as e:
            log(f"video {naam}: {e}")
            ntfy_stuur(inst, topic, f"'{naam}' kan ik niet openen als video. Stuur een MP4 of MOV.", tags='warning'); return
        groot, klein, b, h = video['groot'], video['klein'], video['b'], video['h']
        if video['ms'] and abs(video['ms'] - verzonden) < 7 * 864e5:
            ms, bron = video['ms'], 'opname'
        else:
            ms, bron = verzonden, 'verzonden'
        info = {'gps': video['gps'], 'tijd': datetime.fromtimestamp(ms / 1000).strftime('%Y-%m-%dT%H:%M:%S') if bron == 'opname' else None}
    else:
        try:
            groot, klein, b, h, img = maak_versies(data)
        except Exception:
            ntfy_stuur(inst, topic, f"'{naam}' kan ik niet openen als foto. Stuur een JPG (bij HEIC: zet je camera op 'meest compatibel').",
                       tags='warning'); return
        ms, bron = foto_tijd(img, verzonden)
        info = exif_info(img)
    soort = 'Video' if video else 'Foto'

    with slot:
        git(repo, 'pull', '--rebase', '--autostash', controleer=False)
        sessie, punt = (zoek_plek(repo, ms, verzonden, gps=info['gps'], met_tijd=bron == 'opname')
                        if bron == 'opname' or not reis_bij(repo, info['tijd']) else (None, None))
        if not sessie and video:
            ntfy_stuur(inst, topic, 'Ik vind geen rit bij deze video (video\'s kunnen alleen bij een rit, nog niet bij een reis). '
                       'Niet geplaatst.', tags='warning'); return
        if not sessie:                                   # oude foto? dan misschien bij een reis
            antwoord, waarom = reisfoto_via_ntfy(inst, repo, data, tekst, naam, m)
            if antwoord:
                log(antwoord); ntfy_stuur(inst, topic, antwoord); return
            if m.get('comprimeerd'):
                ntfy_stuur(inst, topic, 'Ik vind geen rit bij deze foto. Is het een oude foto? Stuur hem dan als bestand '
                           '(paperclip > Bestand), dan blijven datum en plek erin.', tags='warning'); return
            if reis_bij(repo, info['tijd']):
                ntfy_stuur(inst, topic, f"Niet geplaatst: {waarom}.", tags='warning'); return
            ntfy_stuur(inst, topic, 'Ik vind geen rit of reis bij deze foto. Niet geplaatst.', tags='warning'); return
        cirkel = lees_json(repo / 'privacy.json', None)
        lat, lng = (punt['location']['lat'], punt['location']['lng']) if punt else (None, None)
        prive = bool(punt) and bool(cirkel) and afstand_m((cirkel['lat'], cirkel['lng']), (lat, lng)) < cirkel['straal']
        zonder_plek = prive or not punt
        map_pad = repo / 'fotos' / 'sessies' / sessie
        map_pad.mkdir(parents=True, exist_ok=True)
        nr = len(list(map_pad.glob('*-klein.jpg'))) + 1
        stam = f"{nr:03d}-{datetime.fromtimestamp(ms / 1000):%H%M%S}"
        (map_pad / f"{stam}.jpg").write_bytes(groot)
        (map_pad / f"{stam}-klein.jpg").write_bytes(klein)
        if video:
            (map_pad / f"{stam}.mp4").write_bytes(video['mp4'])
        onderschrift = '' if STANDAARD_TEKST.match(tekst) or tekst == naam else tekst[:500]
        foto = {
            'bestand': f"fotos/sessies/{sessie}/{stam}.jpg", 'klein': f"fotos/sessies/{sessie}/{stam}-klein.jpg",
            'b': b, 'h': h, 'tijd': datetime.fromtimestamp(ms / 1000).strftime('%Y-%m-%dT%H:%M'),
            'ms': ms, 'km': round(punt['distance'] / 1000, 2) if punt and punt.get('distance') is not None else None,
            'lat': None if zonder_plek else round(lat, 5), 'lng': None if zonder_plek else round(lng, 5),
            'hoogte': None if zonder_plek else hoogte_van(lat, lng), 'tekst': onderschrift,
        }
        if video:
            foto.update(video=f"fotos/sessies/{sessie}/{stam}.mp4", duur=video['duur'])
        lijst_pad = repo / 'fotos' / 'sessies' / f"{sessie}.json"
        lijst = lees_json(lijst_pad, {'sessie': sessie, 'fotos': []})
        lijst['fotos'].append(foto)
        lijst['fotos'].sort(key=lambda f: f.get('ms', 0))
        schrijf_json(lijst_pad, lijst)
        bewaar_en_push(repo, ['fotos'], f"{soort} onderweg: {sessie}/{stam}")
        status = lees_json(STATUS, {})
        status['laatste_foto'] = {'lijst': str(lijst_pad.relative_to(repo)), 'bestand': foto['bestand'], 'klein': foto['klein'],
                                  'video': foto.get('video')}
        schrijf_json(STATUS, status)
    welke = rit_label(repo, sessie)
    plek = (f"bij {welke}, zonder plek op de kaart" if not punt
            else f"bij {welke}, zonder plek (privacyzone)" if prive
            else f"bij {welke}, km {str(foto['km']).replace('.', ',')}" if foto['km'] is not None else f"bij {welke}")
    antwoord = (f"Video ({foto['duur']} s) geplaatst {plek}" if video else f"Foto geplaatst {plek}") + \
        (f": \u201c{onderschrift[:40]}\u201d" if onderschrift else '') + '.'
    log(antwoord + f" ({bron}stijd)")
    ntfy_stuur(inst, topic, antwoord)


# ---------------------------------------------------------------- foto's bij een reis (ook achteraf)
# Een foto waarvan de opnamedatum binnen een reis valt (reizen/reizen.json: start + aantal dagen) komt op de
# reispagina, op de plek uit de GPS van de foto. Twee manieren:
#  - via ntfy (oude foto delen vanuit de galerij, tekstje erbij = onderschrift);
#  - via de gedeelde map: Foto's\<reis>\ (erin slepen = online, weggooien = weg). Onderschrift: in Windows
#    rechtsklik → Eigenschappen → Details → Opmerkingen (dat staat dan in de foto zelf, XPComment).
# Op de site: fotos/<reis>.json en fotos/<reis>/<stam>.jpg (+ -klein.jpg). Stam = opnamedatum en -tijd.
FOTOS_MAP = DEEL / "Foto's"
REIS_MAX_AF = 50_000                 # m: verder van de reisroute = hoort niet bij deze reis
FOTO_EXT = ('.jpg', '.jpeg')


def exif_info(img):
    """{'tijd': 'YYYY-MM-DDTHH:MM:SS' (lokale opnametijd) of None, 'gps': (lat, lng, hoogte|None) of None,
    'tekst': Windows-opmerking (of titel) of ''}."""
    uit = {'tijd': None, 'gps': None, 'tekst': '', 'offset': None}
    try:
        exif = img.getexif()
    except Exception:
        return uit
    sub = exif.get_ifd(0x8769) if hasattr(exif, 'get_ifd') else {}
    t = sub.get(36867) or exif.get(306)
    if t:
        try:
            uit['tijd'] = datetime.strptime(str(t).strip()[:19], '%Y:%m:%d %H:%M:%S').strftime('%Y-%m-%dT%H:%M:%S')
        except ValueError:
            pass
    o = str(sub.get(36881) or sub.get(36880) or '').strip()      # OffsetTimeOriginal, bijv. "+02:00"
    if re.fullmatch(r'[+-]\d\d:\d\d', o):
        uit['offset'] = o
    try:
        g = exif.get_ifd(0x8825)
        if g.get(2) and g.get(4):
            def graden(v, ref):
                x = float(v[0]) + float(v[1]) / 60 + float(v[2]) / 3600
                return -x if str(ref).upper() in ('S', 'W') else x
            lat, lng = graden(g[2], g.get(1, 'N')), graden(g[4], g.get(3, 'E'))
            hoogte = round(float(g[6])) if g.get(6) is not None else None
            if hoogte is not None and str(g.get(5, 0)) in ('1', "b'\\x01'"):
                hoogte = -hoogte
            if abs(lat) > 0.0001 or abs(lng) > 0.0001:
                uit['gps'] = (lat, lng, hoogte)
    except Exception:
        pass
    for tag in (0x9C9C, 0x9C9B):               # XPComment (Opmerkingen), XPTitle (Titel): UTF-16LE
        v = exif.get(tag)
        if v:
            try:
                b = bytes(v) if not isinstance(v, str) else v.encode('latin-1')
                tekst = b.decode('utf-16-le', 'ignore').rstrip('\x00').strip()
            except Exception:
                tekst = ''
            if tekst:
                uit['tekst'] = tekst[:500]
                break
    return uit


# ---- plek uit de gereden GPX (Bryton/Strava, met tijden) in Foto's\<reis>: voor foto's zonder GPS
_sporen = {}


def tijdspoor(map_pad):
    """Alle trackpunten met tijd uit de .gpx-bestanden in deze map: [(epoch, lat, lng, hoogte)], gesorteerd."""
    import xml.etree.ElementTree as ET
    gpx = sorted(p for p in Path(map_pad).rglob('*') if p.is_file() and p.suffix.lower() == '.gpx') if Path(map_pad).is_dir() else []
    sleutel = tuple((str(p), *foto_handtekening(p)) for p in gpx)
    if _sporen.get(str(map_pad), (None,))[0] == sleutel:
        return _sporen[str(map_pad)][1]
    punten = []
    for p in gpx:
        try:
            for _, el in ET.iterparse(str(p)):
                if el.tag.rsplit('}', 1)[-1] not in ('trkpt', 'rtept'):
                    continue
                t = ele = None
                for k in el:
                    naam = k.tag.rsplit('}', 1)[-1]
                    if naam == 'time' and k.text:
                        t = k.text.strip()
                    elif naam == 'ele' and k.text:
                        try:
                            ele = round(float(k.text))
                        except ValueError:
                            pass
                if t:
                    try:
                        dt = datetime.fromisoformat(t.replace('Z', '+00:00'))
                        if dt.tzinfo is None:
                            from datetime import timezone
                            dt = dt.replace(tzinfo=timezone.utc)
                        punten.append((dt.timestamp(), float(el.get('lat')), float(el.get('lon')), ele))
                    except (ValueError, TypeError):
                        pass
                el.clear()
        except Exception as e:
            log(f"GPX {p.name} niet te lezen: {e}")
    punten.sort()
    _sporen[str(map_pad)] = (sleutel, punten)
    return punten


def plek_uit_spoor(punten, tijd, offset=None, marge=1800):
    """(lat, lng, hoogte) waar Johnny fietste op lokale opnametijd `tijd`, binnen `marge` seconden; anders None."""
    if not punten or not tijd:
        return None
    import bisect
    try:
        lokaal = datetime.fromisoformat(tijd[:19])
        if offset:
            moment = datetime.fromisoformat(tijd[:19] + offset).timestamp()
        else:
            from zoneinfo import ZoneInfo
            moment = lokaal.replace(tzinfo=ZoneInfo('Europe/Amsterdam')).timestamp()
    except Exception:
        return None
    i = bisect.bisect_left(punten, (moment,))
    kandidaten = [punten[j] for j in (i - 1, i) if 0 <= j < len(punten)]
    beste = min(kandidaten, key=lambda x: abs(x[0] - moment), default=None)
    if not beste or abs(beste[0] - moment) > marge:
        return None
    return (beste[1], beste[2], beste[3])


def reismap(reis):
    return FOTOS_MAP / win_naam(reis['titel'])


def vul_plek_uit_gpx(repo, reis):
    """Geeft reisfoto's zonder plek de plek uit de gereden GPX (binnen `slot`). Pusht niet. Aantal bijgewerkt."""
    punten = tijdspoor(reismap(reis))
    lijst_pad = repo / 'fotos' / f"{reis['naam']}.json"
    lijst = lees_json(lijst_pad, None)
    if not punten or not lijst:
        return 0
    cirkel = lees_json(repo / 'privacy.json', None)
    n = 0
    for f in lijst['fotos']:
        if f.get('lat') is not None:
            continue
        gps = plek_uit_spoor(punten, f['tijd'])
        if not gps:
            continue
        if cirkel and afstand_m((cirkel['lat'], cirkel['lng']), gps[:2]) < cirkel['straal']:
            continue
        plek = plek_op_reis(repo, reis, f['tijd'], gps)
        if not plek or plek[3] > REIS_MAX_AF:
            continue
        f.update({'lat': round(gps[0], 5), 'lng': round(gps[1], 5), 'dag': plek[0], 'km': plek[1],
                  'hoogte': gps[2] if gps[2] is not None else plek[2], 'plek_uit_gpx': True})
        n += 1
    if n:
        schrijf_json(lijst_pad, lijst)
    return n


def reis_bij(repo, tijd):
    """De reis (uit reizen/reizen.json) waarin opnametijd `tijd` valt, met een dag speling; anders None."""
    if not tijd:
        return None
    dag = datetime.fromisoformat(tijd[:10])
    for r in lees_json(repo / 'reizen' / 'reizen.json', []):
        if not r.get('start') or not r.get('dagen'):
            continue
        start = datetime.fromisoformat(r['start'])
        n = (dag - start).days
        lengte = (datetime.fromisoformat(r['einde']) - start).days + 1 if r.get('einde') else r['dagen']   # automatische reis: rustdagen tellen mee
        if -1 <= n <= lengte:
            return r
    return None


def plek_op_reis(repo, reis, tijd, gps):
    """(dag, km, hoogte_route, afstand_m) van het dichtstbijzijnde punt van de reis; de dag van de foto gaat voor."""
    data = lees_json(repo / 'reizen' / f"{reis['naam']}.json", None)
    if not data:
        return None
    dagnr = (datetime.fromisoformat(tijd[:10]) - datetime.fromisoformat(reis['start'])).days + 1
    datums = [d.get('datum') for d in data['dagen']]
    if tijd[:10] in datums:                      # automatische reis: dag op datum (rustdagen overgeslagen)
        dagnr = datums.index(tijd[:10]) + 1
    beste = {}
    for i, d in enumerate(data['dagen'], start=1):
        for p in d['punten'][::2] + d['punten'][-1:]:
            a = afstand_m((gps[0], gps[1]), (p[0], p[1]))
            if i not in beste or a < beste[i][3]:
                beste[i] = (i, p[3], p[2], a)
    if not beste:
        return None
    alles = min(beste.values(), key=lambda x: x[3])
    eigen = beste.get(dagnr)
    return eigen if eigen and eigen[3] < 5000 else alles


def plaats_reisfoto(repo, data, tekst, sleutel, oude_tekst_houden=False):
    """Zet één foto bij de juiste reis (binnen `slot`, na een pull). Pusht niet.
    Geeft (reis, foto) of gooit ValueError met een uitleg voor Johnny."""
    groot, klein, b, h, img = maak_versies(data)
    info = exif_info(img)
    reis = reis_bij(repo, info['tijd'])
    if not reis:
        raise ValueError('de opnamedatum valt niet binnen een reis' if info['tijd'] else 'er staat geen opnamedatum in de foto')
    uit_gpx = False
    if not info['gps']:                              # geen GPS in de foto: kijk in de gereden GPX op dat tijdstip
        info['gps'] = plek_uit_spoor(tijdspoor(reismap(reis)), info['tijd'], info.get('offset'))
        uit_gpx = bool(info['gps'])
    if info['gps']:
        plek = plek_op_reis(repo, reis, info['tijd'], info['gps'])
        if not plek or plek[3] > REIS_MAX_AF:
            raise ValueError(f"de foto is te ver van de route van {reis['titel']} gemaakt")
        cirkel = lees_json(repo / 'privacy.json', None)
        if cirkel and afstand_m((cirkel['lat'], cirkel['lng']), info['gps'][:2]) < cirkel['straal']:
            raise ValueError('de foto is in de privacyzone gemaakt')
    else:                                            # geen GPS (bijv. weggehaald bij het delen): wel bij de dag
        dagnr = (datetime.fromisoformat(info['tijd'][:10]) - datetime.fromisoformat(reis['start'])).days + 1
        plek = (min(max(dagnr, 1), reis['dagen']), None, None, None)
    naam = reis['naam']
    lijst_pad = repo / 'fotos' / f"{naam}.json"
    lijst = lees_json(lijst_pad, {'reis': naam, 'fotos': []})
    stam = info['tijd'].replace('-', '').replace(':', '').replace('T', '_')
    oud = next((f for f in lijst['fotos'] if f.get('bron') == sleutel), None) or \
        next((f for f in lijst['fotos'] if not f.get('bron') and f['tijd'] == info['tijd'][:16]), None)   # er stond al een kopie
    if oud:
        stam = Path(oud['bestand']).stem
    else:
        bestaand = {Path(f['bestand']).stem for f in lijst['fotos']}
        basis, n = stam, 2
        while stam in bestaand:
            stam = f"{basis}-{n}"; n += 1
    map_pad = repo / 'fotos' / naam
    map_pad.mkdir(parents=True, exist_ok=True)
    (map_pad / f"{stam}.jpg").write_bytes(groot)
    (map_pad / f"{stam}-klein.jpg").write_bytes(klein)
    onderschrift = '' if STANDAARD_TEKST.match(tekst or '') else (tekst or '')[:500]
    if not onderschrift and oude_tekst_houden and oud:
        onderschrift = oud.get('tekst', '')
    lat, lng, hoogte = info['gps'] or (None, None, None)
    if not info['gps'] and oud and oud.get('lat') is not None and oud.get('plek_handmatig'):
        plek = (oud['dag'], oud.get('km'), oud.get('hoogte'), None)    # plek die Johnny zelf heeft aangetikt
        lat, lng = oud['lat'], oud['lng']
    foto = {'bestand': f"fotos/{naam}/{stam}.jpg", 'klein': f"fotos/{naam}/{stam}-klein.jpg", 'b': b, 'h': h,
            'tijd': info['tijd'][:16], 'dag': plek[0], 'km': plek[1],
            'lat': round(lat, 5) if lat is not None else None, 'lng': round(lng, 5) if lng is not None else None,
            'hoogte': hoogte if hoogte is not None else plek[2], 'tekst': onderschrift, 'bron': sleutel}
    if not info['gps'] and lat is not None:
        foto['plek_handmatig'] = True
    if uit_gpx:
        foto['plek_uit_gpx'] = True
    lijst['fotos'] = [f for f in lijst['fotos'] if f.get('bron') != sleutel and f['bestand'] != foto['bestand']] + [foto]
    lijst['fotos'].sort(key=lambda f: f['tijd'])
    schrijf_json(lijst_pad, lijst)
    return reis, foto


def zet_reisfoto_plek(repo, reis_naam, bestand, lat, lng):
    """Plek die Johnny in de app op de route heeft aangetikt (binnen `slot`, na een pull). Pusht niet."""
    if not re.fullmatch(r'[\w-]{1,80}', str(reis_naam)):
        raise ValueError('onbekende reis')
    lijst_pad = repo / 'fotos' / f"{reis_naam}.json"
    lijst = lees_json(lijst_pad, None)
    foto = next((f for f in (lijst or {}).get('fotos', []) if f['bestand'] == bestand), None)
    if not foto:
        raise ValueError('die foto staat niet (meer) op de site')
    data = lees_json(repo / 'reizen' / f"{reis_naam}.json", None)
    if not data:
        raise ValueError('de route van deze reis is niet gevonden')
    lat, lng = float(lat), float(lng)
    per_dag = {}
    for i, d in enumerate(data['dagen'], start=1):
        for pt in d['punten']:
            a = afstand_m((lat, lng), (pt[0], pt[1]))
            if i not in per_dag or a < per_dag[i][0]:
                per_dag[i] = (a, i, pt)
    eigen = per_dag.get(foto.get('dag'))
    beste = eigen if eigen and eigen[0] < 2000 else min(per_dag.values(), key=lambda x: x[0], default=None)
    if not beste or beste[0] > 2000:
        raise ValueError('die plek ligt te ver van de route')
    cirkel = lees_json(repo / 'privacy.json', None)
    if cirkel and afstand_m((cirkel['lat'], cirkel['lng']), (lat, lng)) < cirkel['straal']:
        raise ValueError('die plek ligt in de privacyzone')
    a, dag, pt = beste
    foto.update({'lat': round(pt[0], 5), 'lng': round(pt[1], 5), 'km': pt[3], 'hoogte': pt[2], 'dag': dag,
                 'plek_handmatig': True})
    schrijf_json(lijst_pad, lijst)
    return foto


def haal_foto_weg(repo, bestand):
    """Foto weghalen vanaf de site (binnen `slot`, na een pull). Pusht niet. Gooit ook het origineel in
    Foto's\\<reis> weg (naar de prullenbak), anders zet de map hem er weer op."""
    for lijst_pad in sorted((repo / 'fotos').glob('*.json')) + sorted((repo / 'fotos' / 'sessies').glob('*.json')):
        lijst = lees_json(lijst_pad, None)
        foto = next((f for f in (lijst or {}).get('fotos', []) if f.get('bestand') == bestand), None)
        if not foto:
            continue
        lijst['fotos'] = [f for f in lijst['fotos'] if f is not foto]
        for k in ('bestand', 'klein', 'video'):
            if foto.get(k):
                (repo / foto[k]).unlink(missing_ok=True)
        if lijst['fotos']:
            schrijf_json(lijst_pad, lijst)
        else:
            lijst_pad.unlink(missing_ok=True)
        status = lees_json(STATUS, {})
        bron = str(foto.get('bron', ''))
        if bron.startswith('map:'):
            rel = bron[4:]
            origineel = FOTOS_MAP / rel
            if origineel.is_file():
                bak = DEEL / '.prullenbak'
                bak.mkdir(parents=True, exist_ok=True)
                try:
                    shutil.move(str(origineel), str(bak / f"{int(time.time())}-{origineel.name}"))
                except OSError:
                    origineel.unlink(missing_ok=True)
            status.get('reisfotos', {}).pop(rel, None)
        if (status.get('laatste_foto') or {}).get('bestand') == bestand:
            status.pop('laatste_foto', None)
        schrijf_json(STATUS, status)
        return foto
    raise ValueError('die foto staat niet (meer) op de site')


def zet_rittitel(repo, rit_id, titel):
    """Eigen titel van een rit (binnen `slot`, na een pull). Leeg = weer de datum. Pusht niet."""
    if not isinstance(rit_id, str) or not re.fullmatch(r'[\w-]{4,40}', rit_id):
        raise ValueError('onbekende rit')
    titel = re.sub(r'\s+', ' ', str(titel or '')).strip()[:80]
    index_pad = repo / 'archief' / 'ritten.json'
    index = lees_json(index_pad, [])
    rit = next((r for r in index if r.get('id') == rit_id), None)
    detail_pad = repo / 'archief' / 'ritten' / f'{rit_id}.json'
    detail = lees_json(detail_pad, None)
    if not rit or detail is None:
        raise ValueError('die rit staat niet (meer) in het archief')
    for x in (rit, detail):
        if titel:
            x['titel'] = titel
        else:
            x.pop('titel', None)
    schrijf_json(index_pad, index)
    schrijf_json(detail_pad, detail)
    return titel


def zet_verslag(repo, sleutel, kop, tekst):
    """Verslag van een dag (archief/verslagen.json; binnen `slot`, na een pull). Lege tekst = weghalen. Pusht niet.
    Sleutel: datum "2026-12-05" of, bij een reis zonder datums, "reisnaam#3". Geeft (verslag of None, was er al een) terug."""
    if not isinstance(sleutel, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}|[\w-]{2,60}#\d{1,3}', sleutel):
        raise ValueError('onbekende dag')
    kop = re.sub(r'\s+', ' ', str(kop or '')).strip()[:100]
    tekst = re.sub(r'[ \t]+', ' ', str(tekst or '').replace('\r', '')).strip()[:8000]
    pad = repo / 'archief' / 'verslagen.json'
    alle = lees_json(pad, {})
    was = sleutel in alle
    if tekst:
        alle[sleutel] = {'kop': kop, 'tekst': tekst, 'ms': int(time.time() * 1000)}
    else:
        alle.pop(sleutel, None)
    schrijf_json(pad, dict(sorted(alle.items())))
    return (alle.get(sleutel), was)


def volgers_melding(inst, titel, tekst, url):
    """Melding aan de volgers (niet Johnny's eigen telefoons), via de worker. Bewijs: de inbox-sleutel."""
    if not inst.get('inbox_token'):
        return 0
    verzoek = urllib.request.Request(WORKER + '/voor-volgers', method='POST',
                                     data=json.dumps({'titel': titel, 'tekst': tekst, 'url': url}).encode(),
                                     headers={'Content-Type': 'application/json', 'User-Agent': UA,
                                              'Authorization': f"Bearer {inst['inbox_token']}"})
    try:
        with urllib.request.urlopen(verzoek, timeout=30) as a:
            return json.load(a).get('gelukt', 0)
    except Exception as e:
        log(f"melding aan volgers lukte niet: {e}")
        return 0


def zet_fototekst(repo, bestand, tekst):
    """Nieuw onderschrift vanaf de site (binnen `slot`, na een pull). Pusht niet. Geeft de foto terug."""
    for lijst_pad in sorted((repo / 'fotos').glob('*.json')) + sorted((repo / 'fotos' / 'sessies').glob('*.json')):
        lijst = lees_json(lijst_pad, None)
        foto = next((f for f in (lijst or {}).get('fotos', []) if f.get('bestand') == bestand), None)
        if foto:
            foto['tekst'] = str(tekst or '').strip()[:500]
            schrijf_json(lijst_pad, lijst)
            return foto
    raise ValueError('die foto staat niet (meer) op de site')


def haal_reisfoto_weg(repo, sleutel):
    """Haalt de foto met deze bron weg (binnen `slot`). Pusht niet. True als er iets weg is."""
    for lijst_pad in (repo / 'fotos').glob('*.json'):
        lijst = lees_json(lijst_pad, None)
        if not lijst or 'reis' not in lijst:
            continue
        weg = [f for f in lijst['fotos'] if f.get('bron') == sleutel]
        if not weg:
            continue
        for f in weg:
            for k in ('bestand', 'klein'):
                (repo / f[k]).unlink(missing_ok=True)
        lijst['fotos'] = [f for f in lijst['fotos'] if f.get('bron') != sleutel]
        schrijf_json(lijst_pad, lijst)
        return True
    return False


def reisfoto_bericht(reis, foto):
    return (f"Foto geplaatst bij {reis['titel']}, dag {foto['dag']}"
            + ('' if foto['lat'] is not None else ' (zonder plek op de kaart: er zat geen GPS in de foto)')
            + (f": “{foto['tekst'][:40]}”" if foto['tekst'] else '') + '.')


def foto_handtekening(p):
    st = p.stat()
    return [st.st_size, st.st_mtime_ns]


def reis_mappen(repo):
    """Maakt Foto's\\<reis> aan voor elke reis; {mapnaam: reis}."""
    uit = {}
    for r in lees_json(repo / 'reizen' / 'reizen.json', []):
        m = FOTOS_MAP / win_naam(r['titel'])
        m.mkdir(parents=True, exist_ok=True)
        uit[m.name] = r
    return uit


def bewaak_fotomap(inst):
    """Kijkt elke 15 s in de map Foto's; handelt pas als er 15 s niets meer verandert (kopiëren klaar)."""
    repo = Path(os.path.expanduser(inst['repo']))
    vorige, laatst_mappen = None, 0
    while True:
        try:
            if DEEL.is_dir():
                if time.time() - laatst_mappen > 600:
                    laatst_mappen = time.time()
                    reis_mappen(repo)
                nu = {}
                if FOTOS_MAP.is_dir():
                    for p in FOTOS_MAP.rglob('*'):
                        if p.is_file() and p.suffix.lower() in FOTO_EXT + ('.gpx',) and not any(
                                x.startswith(('.', '~')) for x in p.relative_to(FOTOS_MAP).parts):
                            nu[p.relative_to(FOTOS_MAP).as_posix()] = foto_handtekening(p)
                bekend = lees_json(STATUS, {}).get('reisfotos', {})
                if nu == vorige and nu != {k: v['sig'] for k, v in bekend.items()}:
                    with slot:
                        synchroniseer_fotos(inst, repo, nu)
                vorige = nu
        except Exception as e:
            log(f"fout bij de fotomap: {e}")
        time.sleep(15)


def synchroniseer_fotos(inst, repo, nu):
    git(repo, 'pull', '--rebase', '--autostash', controleer=False)
    status = lees_json(STATUS, {})
    bekend = status.setdefault('reisfotos', {})
    berichten, veranderd = [], False
    gpx_anders = {rel.split('/')[0] for rel in set(bekend) ^ set(nu) if rel.lower().endswith('.gpx')} | \
        {rel.split('/')[0] for rel in nu if rel.lower().endswith('.gpx') and bekend.get(rel, {}).get('sig') != nu[rel]}
    for rel in [r for r in nu if r.lower().endswith('.gpx')]:
        bekend[rel] = {'sig': nu[rel]}
    for rel in [r for r in bekend if r.lower().endswith('.gpx') and r not in nu]:
        bekend.pop(rel)
    nu = {k: v for k, v in nu.items() if not k.lower().endswith('.gpx')}
    if gpx_anders:                                                # gereden GPX erbij: eerst het spoor, dan de foto's
        _sporen.clear()
    for rel in sorted(r for r in set(bekend) - set(nu) if not r.lower().endswith('.gpx')):   # weggegooid
        if haal_reisfoto_weg(repo, 'map:' + rel):
            berichten.append(f"Foto {Path(rel).name} weggehaald.")
            veranderd = True
        bekend.pop(rel)
    for rel, sig in sorted(nu.items()):                           # nieuw of veranderd (bijv. opmerking getypt)
        if bekend.get(rel, {}).get('sig') == sig:
            continue
        pad = FOTOS_MAP / rel
        try:
            data = pad.read_bytes()
            from io import BytesIO
            from PIL import Image
            tekst = exif_info(Image.open(BytesIO(data)))['tekst']
            reis, foto = plaats_reisfoto(repo, data, tekst, 'map:' + rel, oude_tekst_houden=rel in bekend)
            if rel in bekend:
                berichten.append(f"Foto {pad.name} bijgewerkt" + (f": “{foto['tekst'][:40]}”" if foto['tekst'] else '') + '.')
            else:
                berichten.append(reisfoto_bericht(reis, foto) + f" ({pad.name})")
            veranderd = True
        except Exception as e:
            berichten.append(f"{pad.name} niet geplaatst: {e}.")
        bekend[rel] = {'sig': sig}
    if gpx_anders:
        for mapnaam, reis in reis_mappen(repo).items():
            if mapnaam in gpx_anders:
                n = vul_plek_uit_gpx(repo, reis)
                if n:
                    berichten.append(f"{n} foto{'' if n == 1 else "'s"} van {reis['titel']} {'kreeg' if n == 1 else 'kregen'} een plek op de kaart uit de gereden GPX.")
                    veranderd = True
    if veranderd:
        bewaar_en_push(repo, ['fotos'], "Reisfoto's bijgewerkt (gedeelde map)")
    schrijf_json(STATUS, status)
    for b in berichten:
        log(b)
    topic = inst.get('foto_topic')
    if berichten and inst.get('telegram_token') and telegram_eigenaar(inst):
        topic = f"telegram:{telegram_eigenaar(inst)}"
    if berichten and topic and 'VUL-IN' not in topic:
        ntfy_stuur(inst, topic, '\n'.join(berichten[:20]) + (f"\n… en nog {len(berichten) - 20}" if len(berichten) > 20 else ''),
                   tags='white_check_mark' if all('niet geplaatst' not in b for b in berichten) else 'warning')


def reisfoto_via_ntfy(inst, repo, data, tekst, naam, m):
    """Binnen `slot`. Zet een (oude) foto bij een reis en ook in de gedeelde map. Antwoord of None."""
    try:
        reis, foto = plaats_reisfoto(repo, data, tekst, 'ntfy:' + (m.get('id') or str(time.time())))
    except ValueError as e:
        return None, str(e)
    if DEEL.is_dir():                                            # origineel ook in Foto's\<reis>, zodat je hem daar kunt weggooien
        try:
            mappen = {v['naam']: k for k, v in reis_mappen(repo).items()}
            doel = FOTOS_MAP / mappen[reis['naam']] / win_naam(os.path.basename(naam) or 'foto.jpg')
            if doel.suffix.lower() not in FOTO_EXT:
                doel = doel.with_suffix('.jpg')
            n = 2
            while doel.exists():
                doel = doel.with_name(f"{doel.stem.split(' (')[0]} ({n}){doel.suffix}"); n += 1
            doel.write_bytes(data)
            rel = doel.relative_to(FOTOS_MAP).as_posix()
            lijst_pad = repo / 'fotos' / f"{reis['naam']}.json"
            lijst = lees_json(lijst_pad, {'fotos': []})
            for f in lijst['fotos']:
                if f['bestand'] == foto['bestand']:
                    f['bron'] = 'map:' + rel
            schrijf_json(lijst_pad, lijst)
            status = lees_json(STATUS, {})
            status.setdefault('reisfotos', {})[rel] = {'sig': foto_handtekening(doel)}
            schrijf_json(STATUS, status)
        except Exception as e:
            log(f"reisfoto niet in de gedeelde map gezet: {e}")
    bewaar_en_push(repo, ['fotos'], f"Reisfoto: {foto['bestand']}")
    status = lees_json(STATUS, {})
    status['laatste_foto'] = {'lijst': f"fotos/{reis['naam']}.json", 'bestand': foto['bestand'], 'klein': foto['klein']}
    schrijf_json(STATUS, status)
    return reisfoto_bericht(reis, foto), None


# ---------------------------------------------------------------- Telegram (foto's onderweg, tot 20 MB)
# ntfy.sh neemt zonder account maar 2 MB per bijlage; Telegram-bots tot 20 MB. Johnny maakt een eigen bot
# (BotFather) en zet het token met pi/telegram.sh in ~/volgjohnny-instellingen.json ("telegram_token").
# De eerste chat die daarna /start stuurt wordt de eigenaar (status.json); andere chats worden genegeerd.
# Foto "als bestand" = met datum en GPS (ook voor reizen achteraf); gewone foto = Telegram haalt de gegevens
# eruit, dan telt de verzendtijd (prima tijdens een rit). Bijschrift = onderschrift. Tekst = zelfde opdrachten
# als het foto-topic (bijv. "verwijder laatste foto"). De Pi vraagt zelf op (long polling): niets hoeft open.
TG_API = 'https://api.telegram.org'


def telegram_api(inst, methode, params=None, timeout=70):
    data = json.dumps(params or {}).encode('utf-8')
    req = urllib.request.Request(f"{TG_API}/bot{inst['telegram_token']}/{methode}", data=data,
                                 headers={'Content-Type': 'application/json', 'User-Agent': UA}, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            j = json.loads(r.read().decode('utf-8'))
    except urllib.error.HTTPError as e:                # nooit de URL (met het token) in het logboek
        raise RuntimeError(f"Telegram {methode}: HTTP {e.code}") from None
    except urllib.error.URLError as e:
        raise RuntimeError(f"Telegram {methode}: {e.reason}") from None
    if not j.get('ok'):
        raise RuntimeError(f"Telegram {methode}: {j.get('description')}")
    return j['result']


def telegram_stuur(inst, chat, tekst, tags=''):
    try:
        teken = '⚠️ ' if tags == 'warning' else ''
        telegram_api(inst, 'sendMessage', {'chat_id': int(chat), 'text': teken + tekst}, timeout=20)
    except Exception as e:
        log(f"Telegram-bericht sturen mislukt: {e}")


def telegram_eigenaar(inst):
    return inst.get('telegram_chat') or lees_json(STATUS, {}).get('telegram_eigenaar')


def telegram_naar_ntfy(inst, msg):
    """Maakt van een Telegram-bericht hetzelfde soort bericht als ntfy, zodat verwerk_foto het kan doen."""
    m = {'id': f"tg{msg['message_id']}", 'time': msg.get('date') or time.time(),
         'message': (msg.get('caption') or msg.get('text') or '').strip()}
    bestand = None
    if msg.get('document'):
        d = msg['document']
        bestand = (d['file_id'], d.get('file_name') or 'foto.jpg', d.get('mime_type') or '', d.get('file_size') or 0)
    elif msg.get('photo'):
        p = max(msg['photo'], key=lambda x: x.get('file_size') or x.get('width', 0))
        bestand = (p['file_id'], f"foto-{msg['message_id']}.jpg", 'image/jpeg', p.get('file_size') or 0)
    elif msg.get('video') or msg.get('video_note'):
        v = msg.get('video') or msg.get('video_note')
        bestand = (v['file_id'], v.get('file_name') or f"video-{msg['message_id']}.mp4", v.get('mime_type') or 'video/mp4', v.get('file_size') or 0)
    if bestand:
        if bestand[3] > 20_000_000:
            raise ValueError('Dit bestand is groter dan 20 MB; dat kan Telegram niet doorgeven. Verklein hem eerst.')
        info = telegram_api(inst, 'getFile', {'file_id': bestand[0]}, timeout=30)
        m['attachment'] = {'name': bestand[1], 'type': bestand[2],
                           'url': f"{TG_API}/file/bot{inst['telegram_token']}/{info['file_path']}"}
    return m


def luister_telegram(inst):
    wacht = 5
    while True:
        try:
            status = lees_json(STATUS, {})
            vanaf = status.get('telegram_vanaf', 0)
            updates = telegram_api(inst, 'getUpdates', {'offset': vanaf, 'timeout': 50,
                                                        'allowed_updates': ['message']}, timeout=70)
            wacht = 5
            for u in updates:
                status = lees_json(STATUS, {})
                status['telegram_vanaf'] = u['update_id'] + 1
                schrijf_json(STATUS, status)
                msg = u.get('message')
                if not msg or not msg.get('chat'):
                    continue
                chat = msg['chat']['id']
                eigenaar = telegram_eigenaar(inst)
                if not eigenaar:
                    if (msg.get('text') or '').strip().startswith('/start'):
                        status['telegram_eigenaar'] = chat
                        schrijf_json(STATUS, status)
                        log("Telegram: eigenaar ingesteld")
                        telegram_stuur(inst, chat, 'Hoi Johnny! Deze bot is nu van jou. Stuur foto\'s als bestand '
                                       '(paperclip > Bestand) zodat datum en plek erin blijven. Een bijschrift wordt het onderschrift.')
                    continue
                if int(chat) != int(eigenaar):
                    continue                                   # vreemden: niets doen, niets zeggen
                tekst = (msg.get('text') or '').strip()
                if tekst.startswith('/start') or tekst.lower() in ('/help', 'help', 'hulp'):
                    telegram_stuur(inst, chat, "Stuur een foto als bestand (paperclip > Bestand): dan blijven datum en plek erin. "
                                   "Een gewone foto kan ook tijdens een rit (dan telt de verzendtijd). Bijschrift = onderschrift. "
                                   "\"verwijder laatste foto\" haalt de laatste weer weg.")
                    continue
                try:
                    m = telegram_naar_ntfy(inst, msg)
                    if msg.get('photo') and not msg.get('document'):
                        m['comprimeerd'] = True
                    route_tekst = not m.get('attachment') and re.match(r'(?i)^(rijd\s|geen route|route uit|uit$|dag\s*\d|automatisch|club |met de club|tca |bewaar rondje|weg rondje|verwijder rondje|rondjes$|hernoem reis )', tekst)
                    if route_tekst or str((m.get('attachment') or {}).get('name', '')).lower().endswith('.gpx'):
                        verwerk_route(inst, f"telegram:{chat}", m)     # GPX naar de bot = route, net als het route-topic
                    else:
                        verwerk_foto(inst, f"telegram:{chat}", m)
                except Exception as e:
                    log(f"fout bij Telegram-bericht: {e}")
                    telegram_stuur(inst, chat, f"Er ging iets mis: {e}", 'warning')
        except Exception as e:
            log(f"Telegram niet bereikbaar ({e}); over {wacht} s opnieuw")
            time.sleep(wacht)
            wacht = min(wacht * 2, 300)


# ---------------------------------------------------------------- de app: delen naar een privé inbox
# De deelpagina volgjohnny.nl/stuur/ (Delen → Volg Johnny op de telefoon) zet het originele bestand met
# de GitHub-API in een PRIVÉ repository (standaard johnnyuitterhoeve-cell/volgjohnny-inbox):
#   inbox/<id>.<ext>   het bestand (foto of GPX), en daarna
#   inbox/<id>.json    {"naam", "tekst", "verzonden" (ms), "type"} — pas als dit er is, is het bericht compleet.
# De Pi kijkt elke 20 s, verwerkt het zoals een ntfy-bericht, schrijft het antwoord naar uitslag/<id>.json
# (de pagina laat dat zien) en gooit inbox/<id>.* weg. Sleutel: "inbox_token" in de instellingen
# (fine-grained token, alleen Contents lezen/schrijven op die ene repository), in te stellen met pi/inbox.sh.


def inbox_api(inst, pad, methode='GET', body=None, ruw=False, timeout=60):
    repo = inst.get('inbox_repo') or 'johnnyuitterhoeve-cell/volgjohnny-inbox'
    url = f"https://api.github.com/repos/{repo}/contents/{pad}"
    kop = {'Authorization': f"Bearer {inst['inbox_token']}", 'User-Agent': UA,
           'Accept': 'application/vnd.github.raw' if ruw else 'application/vnd.github+json',
           'X-GitHub-Api-Version': '2022-11-28'}
    data = None
    if body is not None:
        data = json.dumps(body).encode('utf-8'); kop['Content-Type'] = 'application/json'
    req = urllib.request.Request(url, data=data, headers=kop, method=methode)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            inhoud = r.read()
    except urllib.error.HTTPError as e:
        if e.code == 404 and methode == 'GET':
            return None
        raise RuntimeError(f"inbox {methode} {pad}: HTTP {e.code}") from None
    except urllib.error.URLError as e:
        raise RuntimeError(f"inbox {methode} {pad}: {e.reason}") from None
    return inhoud if ruw else (json.loads(inhoud.decode('utf-8')) if inhoud else {})


def inbox_schrijf(inst, pad, data, bericht):
    oud = inbox_api(inst, pad)
    body = {'message': bericht, 'content': base64.b64encode(data).decode('ascii')}
    if oud and isinstance(oud, dict) and oud.get('sha'):
        body['sha'] = oud['sha']
    inbox_api(inst, pad, 'PUT', body)


def inbox_weg(inst, item):
    inbox_api(inst, item['path'], 'DELETE', {'message': f"verwerkt: {item['name']}", 'sha': item['sha']})


def verwerk_inbox(inst):
    lijst = inbox_api(inst, 'inbox') or []
    if not isinstance(lijst, list):
        return
    grens = time.strftime('%Y%m%d-%H%M%S', time.localtime(time.time() - 86400))   # ouder dan een dag
    op_stam = {}
    for it in lijst:
        if it.get('type') == 'file':
            op_stam.setdefault(it['name'].rsplit('.', 1)[0], []).append(it)
    for stam in sorted(op_stam):
        items = op_stam[stam]
        meta_item = next((x for x in items if x['name'].endswith('.json')), None)
        if not meta_item:                              # bestand nog aan het uploaden (of half blijven steken)
            if stam[:15] < grens:
                for x in items:
                    inbox_weg(inst, x)
            continue
        if not re.fullmatch(r'[\w-]{4,80}', stam):
            for x in items:
                inbox_weg(inst, x)
            continue
        meta = json.loads(inbox_api(inst, meta_item['path'], ruw=True) or b'{}')
        bestand = next((x for x in items if x is not meta_item), None)
        m = {'id': f"app{stam}", 'time': (meta.get('verzonden') or time.time() * 1000) / 1000,
             'message': str(meta.get('tekst') or '')[:500]}
        if bestand:
            if bestand.get('size', 0) > 40_000_000:
                ntfy_stuur(inst, f"app:{stam}", 'Dit bestand is groter dan 40 MB; verklein hem eerst.', tags='warning')
            else:
                m['attachment'] = {'name': str(meta.get('naam') or bestand['name'])[:120], 'type': str(meta.get('type') or ''),
                                   'url': '', 'data': inbox_api(inst, bestand['path'], ruw=True, timeout=180)}
        status = lees_json(STATUS, {})
        if stam not in status.get('inbox_klaar', []):
            try:
                naam = (m.get('attachment') or {}).get('name', '').lower()
                if meta.get('actie') == 'weg':
                    repo = Path(os.path.expanduser(inst['repo']))
                    try:
                        with slot:
                            git(repo, 'pull', '--rebase', '--autostash', controleer=False)
                            haal_foto_weg(repo, meta.get('bestand'))
                            bewaar_en_push(repo, ['fotos'], 'Foto weggehaald (via de site)')
                        ntfy_stuur(inst, f"app:{stam}", 'Foto weggehaald. Over een paar minuten is hij van de site.')
                    except ValueError as e:
                        ntfy_stuur(inst, f"app:{stam}", f"Foto niet weggehaald: {e}.", tags='warning')
                elif meta.get('actie') == 'tekst':
                    repo = Path(os.path.expanduser(inst['repo']))
                    try:
                        with slot:
                            git(repo, 'pull', '--rebase', '--autostash', controleer=False)
                            foto = zet_fototekst(repo, meta.get('bestand'), meta.get('tekst'))
                            bewaar_en_push(repo, ['fotos'], 'Tekst bij foto aangepast')
                        ntfy_stuur(inst, f"app:{stam}", 'Tekst opgeslagen.' if foto['tekst'] else 'Tekst weggehaald.')
                    except ValueError as e:
                        ntfy_stuur(inst, f"app:{stam}", f"Tekst niet opgeslagen: {e}.", tags='warning')
                elif meta.get('actie') == 'rittitel':
                    repo = Path(os.path.expanduser(inst['repo']))
                    try:
                        with slot:
                            git(repo, 'pull', '--rebase', '--autostash', controleer=False)
                            titel = zet_rittitel(repo, meta.get('rit'), meta.get('titel'))
                            bewaar_en_push(repo, ['archief'], 'Titel van rit aangepast')
                        ntfy_stuur(inst, f"app:{stam}", f"Titel opgeslagen: {titel}." if titel else 'Eigen titel weggehaald; de datum staat er weer.')
                    except ValueError as e:
                        ntfy_stuur(inst, f"app:{stam}", f"Titel niet opgeslagen: {e}.", tags='warning')
                elif meta.get('actie') == 'strava':
                    # Strava-activiteiten (uit de ingebouwde browser, compact formaat) → archief via scripts/strava.mjs
                    repo = Path(os.path.expanduser(inst['repo']))
                    lijst = meta.get('activiteiten')
                    if not isinstance(lijst, list):
                        ntfy_stuur(inst, f"app:{stam}", 'Strava: geen activiteiten ontvangen.', tags='warning')
                    else:
                        bron = Path('/tmp') / f"strava-{stam}.json"
                        bron.write_text(json.dumps(lijst), encoding='utf-8')
                        try:
                            with slot:
                                git(repo, 'pull', '--rebase', '--autostash', controleer=False)
                                uit = subprocess.run(['node', 'scripts/strava.mjs', str(bron)], cwd=repo, capture_output=True, text=True, timeout=300)
                                if uit.returncode != 0:
                                    raise RuntimeError((uit.stderr or uit.stdout)[-300:])
                                m = re.search(r'Klaar: (\d+) nieuw', uit.stdout)
                                n = int(m.group(1)) if m else 0
                                if n:
                                    bewaar_en_push(repo, ['archief'], f"Archief: {n} Strava-activiteit(en)")
                            log(f"strava: {n} nieuw")
                            ntfy_stuur(inst, f"app:{stam}", f"Strava: {n} nieuwe activiteit(en) in het archief." if n else 'Strava: niets nieuws.')
                        except Exception as e:
                            log(f"strava lukt niet: {e}")
                            ntfy_stuur(inst, f"app:{stam}", 'Strava: verwerken lukte niet.', tags='warning')
                        finally:
                            bron.unlink(missing_ok=True)
                elif meta.get('actie') == 'verslag':
                    repo = Path(os.path.expanduser(inst['repo']))
                    try:
                        with slot:
                            git(repo, 'pull', '--rebase', '--autostash', controleer=False)
                            verslag, was = zet_verslag(repo, meta.get('sleutel'), meta.get('kop'), meta.get('tekst'))
                            bewaar_en_push(repo, ['archief'], 'Verslag ' + ('opgeslagen' if verslag else 'weggehaald'))
                        if not verslag:
                            ntfy_stuur(inst, f"app:{stam}", 'Verslag weggehaald.')
                        else:
                            ntfy_stuur(inst, f"app:{stam}", 'Verslag opgeslagen. Over een paar minuten staat het op de site.')
                            pagina = str(meta.get('pagina') or '')
                            if not was and re.fullmatch(r'(rit|route)\.html\?[\w=%&.-]{1,120}(#[\w-]{1,80})?', pagina):   # alleen bij een nieuw verslag
                                n = volgers_melding(inst, 'Johnny schreef een verslag \u270d\ufe0f',
                                                    verslag['kop'] or (verslag['tekst'][:90] + ('…' if len(verslag['tekst']) > 90 else '')),
                                                    'https://volgjohnny.nl/' + pagina)
                                log(f"verslag gemeld aan {n} volger(s)")
                                johnny_melding(inst, 'Je verslag staat online \u270d\ufe0f',
                                               f"{n} volger{'s' if n != 1 else ''} kreeg{'en' if n != 1 else ''} een seintje. Tik om het te bekijken of te delen.",
                                               'https://volgjohnny.nl/' + pagina)
                    except ValueError as e:
                        ntfy_stuur(inst, f"app:{stam}", f"Verslag niet opgeslagen: {e}.", tags='warning')
                elif meta.get('actie') == 'plek':
                    repo = Path(os.path.expanduser(inst['repo']))
                    try:
                        with slot:
                            git(repo, 'pull', '--rebase', '--autostash', controleer=False)
                            foto = zet_reisfoto_plek(repo, meta.get('reis'), meta.get('bestand'), meta.get('lat'), meta.get('lng'))
                            bewaar_en_push(repo, ['fotos'], 'Plek van reisfoto aangetikt')
                        ntfy_stuur(inst, f"app:{stam}", f"Plek opgeslagen: dag {foto['dag']}, km {round(foto['km'] or 0)}."
                                   " Over een paar minuten staat hij op de kaart.")
                    except ValueError as e:
                        ntfy_stuur(inst, f"app:{stam}", f"Plek niet opgeslagen: {e}.", tags='warning')
                elif naam.endswith('.gpx') or (not bestand and re.match(r'(?i)^(rijd\s|geen route|route uit|dag\s*\d|automatisch|club |met de club|tca |bewaar rondje|weg rondje|verwijder rondje|rondjes$|hernoem reis )', m['message'])):
                    verwerk_route(inst, f"app:{stam}", m)
                elif bestand or m['message']:
                    verwerk_foto(inst, f"app:{stam}", m)
            except Exception as e:
                log(f"fout bij app-bericht {stam}: {e}")
                ntfy_stuur(inst, f"app:{stam}", f"Er ging iets mis: {e}", tags='warning')
            status = lees_json(STATUS, {})
            status['inbox_klaar'] = (status.get('inbox_klaar', []) + [stam])[-200:]
            schrijf_json(STATUS, status)
        antwoord = _app_antwoord.pop(stam, None) or ['Ontvangen.']
        log('app: ' + ' / '.join(antwoord))
        inbox_schrijf(inst, f"uitslag/{stam}.json",
                      json.dumps({'tekst': '\n'.join(antwoord), 'ok': not any(a.startswith('⚠') for a in antwoord),
                                  'klaar': int(time.time() * 1000)}, ensure_ascii=False).encode('utf-8'),
                      f"uitslag {stam}")
        for x in items:
            inbox_weg(inst, x)
    # antwoorden die de pagina nooit heeft opgehaald (app dicht) na een dag opruimen
    for it in inbox_api(inst, 'uitslag') or []:
        if isinstance(it, dict) and it.get('type') == 'file' and it['name'][:15] < grens:
            inbox_weg(inst, it)


def bewaak_inbox(inst):
    wacht = 20
    while True:
        try:
            verwerk_inbox(inst)
            wacht = 20
        except Exception as e:
            log(f"inbox niet bereikbaar: {e}")
            wacht = min(wacht * 2, 600)
        time.sleep(wacht)


# ---------------------------------------------------------------- start
def wek_archief(inst):
    """GitHub start de geplande archieftaak vaak pas na uren (soms maar één keer per dag). Zolang er een rit loopt
    (en tot een uur na het laatste punt) tikt de Pi elke 10 minuten .wekker/archief aan; die push start de taak meteen.
    Daarna nog één keer 3¼ en 4¼ uur na het laatste punt: dan zijn de klussen 'na afloop' aan de beurt (reisdag af
    na 3 uur; hoogteprofiel, route naar Gereden en geleerde rondjes na 4 uur)."""
    repo = Path(os.path.expanduser(inst['repo']))
    laatste = None                  # tijd (ms) van het laatste punt van de laatste rit die we zagen
    gewekt = set()                  # (laatste, minuten) al gedaan

    def wek(reden):
        with slot:
            git(repo, 'pull', '--rebase', '--autostash', controleer=False)
            pad = repo / '.wekker' / 'archief'
            pad.parent.mkdir(exist_ok=True)
            pad.write_text(datetime.now().strftime('%Y-%m-%d %H:%M') + f' {reden}\n')
            bewaar_en_push(repo, ['.wekker'], f'Wekker: archief bijwerken ({reden})')

    while True:
        try:
            r = haal_json(SCRIPT_URL, timeout=60)
            nu = r.get('nu') or {}
            if r.get('actief') and nu.get('timestamp'):
                laatste = max(laatste or 0, nu['timestamp'])
            verstreken = (time.time() * 1000 - laatste) / 60000 if laatste else None
            if verstreken is not None and verstreken < 70:
                wek('rit bezig')
            elif verstreken is not None:
                for minuten in (195, 255):
                    if verstreken >= minuten and (laatste, minuten) not in gewekt:
                        gewekt.add((laatste, minuten))
                        if verstreken < minuten + 60:          # niet alsnog na een herstart uren later
                            wek(f'{minuten // 60}u{minuten % 60:02d} na de rit')
        except Exception as e:
            log(f"wekker archief: {e}")
        time.sleep(600)


def main():
    inst = lees_json(INSTELLINGEN, None)
    if not inst or not inst.get('route_topic') or 'VUL-IN' in inst.get('route_topic', ''):
        print(f"Vul eerst je instellingen in: {INSTELLINGEN}", file=sys.stderr)
        sys.exit(1)
    inst.setdefault('ntfy_server', 'https://ntfy.sh')
    inst.setdefault('repo', '~/volgjohnny')
    log(f"Volg Johnny gestart; luistert naar het route-topic op {inst['ntfy_server']}")
    try:
        with slot:
            zet_privacy(inst, Path(os.path.expanduser(inst['repo'])))
    except Exception as e:
        log(f"privacyzone lukt niet: {e}")
    draden = [threading.Thread(target=luister, args=(inst, inst['route_topic'], verwerk_route, 'route_sinds'), daemon=True),
              threading.Thread(target=bewaak_map, args=(inst,), daemon=True),
              threading.Thread(target=bewaak_fotomap, args=(inst,), daemon=True),
              threading.Thread(target=wek_archief, args=(inst,), daemon=True)]
    zet_uitleg()
    if inst.get('foto_topic') and 'VUL-IN' not in inst['foto_topic']:
        draden.append(threading.Thread(target=luister, args=(inst, inst['foto_topic'], verwerk_foto, 'foto_sinds'), daemon=True))
        log("luistert ook naar het foto-topic")
    if inst.get('inbox_token'):
        draden.append(threading.Thread(target=bewaak_inbox, args=(inst,), daemon=True))
        log("kijkt ook in de inbox van de app")
    if inst.get('telegram_token'):
        draden.append(threading.Thread(target=luister_telegram, args=(inst,), daemon=True))
        log("luistert ook naar Telegram" + ('' if telegram_eigenaar(inst) else ' (stuur /start naar je bot)'))
    for d in draden:
        d.start()
    while True:
        time.sleep(3600)


if __name__ == '__main__':
    main()
