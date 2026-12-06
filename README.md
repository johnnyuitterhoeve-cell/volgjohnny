# Volg Johnny 🚴

Live volgen van Johnny tijdens zijn fietsrit, op **[volgjohnny.nl](https://volgjohnny.nl)**.

## Hoe het werkt

1. Bij het starten van een rit stuurt de Bryton Active-app automatisch een Live Track-mail naar Johnny's Gmail.
2. Een Google Apps Script (`script/Code.gs`) leest de nieuwste Bryton-mail, haalt de rit-code eruit en vraagt bij Bryton de positie en route op.
3. Het script toont dat op een eigen kaart (OpenStreetMap) die elke 30 seconden ververst. Geen recente rit (12 uur)? Dan staat er "Johnny rijdt nu niet".
4. Deze repository is de website op volgjohnny.nl (GitHub Pages). De site haalt de ritgegevens op via `...exec?format=json` en tekent zelf de kaart (Leaflet + CARTO/OpenStreetMap). Hij is ook als app te installeren.

## Bestanden

| Bestand | Wat |
|---|---|
| `index.html` | De website (secties: kop met status, live kaart + fietscomputer, telefoon-uitleg) |
| `css/site.css` | Opmaak: kleuren en lettertypes staan bovenaan als variabelen |
| `js/live.js` | Haalt de ritgegevens op en tekent de kaart |
| `manifest.webmanifest`, `sw.js` | Maken de site installeerbaar als app |
| `icoon*.png`, `icoon.svg` | Het app-icoon |
| `rit.html`, `js/rit.js` | Pagina van één gearchiveerde rit |
| `js/ritten.js` | Overzicht van eerdere ritten op de homepage |
| `archief/` | Alle bewaarde ritten (wordt automatisch bijgewerkt) |
| `scripts/archiveer.mjs`, `.github/workflows/archief.yml` | Archiveert elke 10 minuten de huidige rit |
| `CNAME` | Koppelt het domein volgjohnny.nl |
| `script/Code.gs` | Reservekopie van het Google Apps Script (project "VolgJohnny" op script.google.com) |

## App installeren

- **iPhone:** open volgjohnny.nl in Safari → deel-icoon → *Zet op beginscherm*
- **Android:** open volgjohnny.nl in Chrome → ⋮ → *App installeren*

## Script aanpassen

Wijzig het script op script.google.com en kies daarna **Implementeren → Implementaties beheren → ✏️ → Nieuwe versie → Implementeren**. Het web-adres blijft dan hetzelfde. Zet de nieuwe versie ook hier in `script/Code.gs` als backup.

Let op: Bryton biedt de live-gegevens niet officieel aan; als zij hun site veranderen kan de kaart stoppen met werken.

## Iets toevoegen aan de site

Nieuwe onderdelen zijn een extra `<section>` in `index.html` (tussen de andere secties), met een link in het menu (`<nav class="menu">`). Kleuren en lettertypes staan bovenaan in `css/site.css`.

## Ritten-archief

Elke 10 minuten draait een GitHub Action (*Ritten archiveren*) die de huidige rit opslaat in `archief/`.

Bryton geeft geen verschil door tussen pauze en afronden. Daarom:
- **Nieuwe Live Track-sessie die bij 0 km begint** = nieuwe rit; de vorige is klaar.
- **Sessie die begint met afstand of rijtijd > 0** = een hervatte rit; die wordt aan de laatste rit toegevoegd.
- Dezelfde sessie die na een pauze doorloopt, werkt gewoon dezelfde rit bij. Zo werkt Bryton in de praktijk: een hervatte rit stuurt geen nieuwe mail en gebruikt dezelfde Live Track-sessie (tot 14 dagen later, zie `ZOEK_DAGEN` in het script).

Een rit verwijderen: haal hem uit `archief/ritten.json` en verwijder `archief/ritten/<id>.json`.

**Na een wijziging aan css/js:** verhoog het `?v=`-nummer achter `css/site.css` en `js/*.js` in `index.html` en `rit.html`, zodat bezoekers meteen de nieuwe versie krijgen.

## Geplande routes (GPX)

Werkt met GPX'en uit Garmin BaseCamp, Komoot e.d.: sporen (`trk`) én routes met tussenpunten (`rte` + Garmin `gpxx:rpt`). Meerdere sporen/routes in één bestand = meerdere dagen. Ontbreken (veel) hoogtes, dan worden ze aangevuld via Open-Meteo.

Zet een map in `routes/`, bijvoorbeeld `routes/ardennen-2027/`, met één GPX per dag (`dag1.gpx`, `dag2.gpx`, … op naamvolgorde) en eventueel een `route.json` met titels:

```json
{ "titel": "Ardennen 2027", "dagen": [ { "titel": "Maastricht – Spa", "gpx": "dag1.gpx" } ] }
```

De GitHub Action *Route voorbereiden* (`scripts/route.mjs`) maakt daar automatisch `routes/<naam>.json` van: punten met hoogte, klimmen (vanaf 80 m stijging en 3% gemiddeld) en de naam van de berg/col uit OpenStreetMap. Klopt een bergnaam niet, of wil je zelf een naam geven? Zet in `route.json` per dag `"namen": ["Col du Télégraphe", null, …]` (in volgorde van de klimmen; `null` = automatisch). Bekijken: `volgjohnny.nl/route.html?r=<naam>`. Voorbeeld: `route.html?r=voorbeeld`.

## Geen automatische mail? Rit handmatig delen

Komt de Live Track-mail van Bryton niet (bijv. geen signaal bij de start), deel de rit dan in de Bryton Active-app via **Gmail naar jezelf** (je eigen Gmail-adres). Het script zoekt naar elke mail met een `brytonsport.com`-link, ook verzonden mails.

## Raspberry Pi: routes (en later foto's) via ntfy

De dienst `pi/volgjohnny_pi.py` draait op de Pi (systemd `volgjohnny.service`) en luistert naar een **geheim ntfy-topic**.

- **Route sturen:** telefoon: GPX → Delen → ntfy → het route-topic. Pc: ntfy.sh in de browser, het topic openen, GPX erin slepen. Meerdere GPX'en binnen 15 minuten met hetzelfde tekstje (bijv. "Alpen 2027") = één reis.
- **Bijsturen:** stuur als tekst `geen route`, `dag 4` of `automatisch` (komt in `routes/actief.json`).
- De Pi stuurt een bevestiging terug in hetzelfde topic.
- **Thuis: gedeelde map** `\\RASPBERRY\Volg Johnny` (Samba, alleen thuisnetwerk) met `Gepland\` en `Gereden\`. GPX erin slepen = online; een map met GPX'en = reis (mapnaam = titel); hernoemen = nieuwe titel; naar `Gereden\` = `"gereden": true` in route.json (doet niet meer mee bij het herkennen); weggooien = van de site (de Pi bewaart weggegooide bestanden in `.prullenbak`). Routes via ntfy verschijnen ook in de map. Koppeling map ↔ `routes/` in `~/volgjohnny-data/status.json`.
- Een push in `routes/` laat de Action alleen de veranderde routes opnieuw uitrekenen.
- Derde map `Vast\` voor vaste rondjes (clubrondje): doen altijd mee bij het herkennen. `Clubrondje (zaterdag).gpx` = alleen op zaterdag (ook `(za)`, `(za, zo)`).
- Tekstjes naar het route-topic (gelden alleen vandaag): `rijd clubrondje`, `rijd alpen dag 3`, `dag 4`, `geen route`, `automatisch`. De Pi schrijft ze in `routes/actief.json`.

## Foto's onderweg (Pi, ntfy)
- Tweede geheim ntfy-topic: `"foto_topic"` in `~/volgjohnny-instellingen.json`. Foto delen naar dat topic (tekstje = onderschrift). **Let op:** ntfy.sh anoniem = max **2 MB per bijlage**, 20 MB totaal, bijlagen 3 uur bewaard (`https://ntfy.sh/v1/account`, 30 nov 2026). Grotere foto's eerst verkleinen of via de gedeelde map.
- De Pi haalt alle EXIF/GPS eruit, maakt ±2000 px en 480 px JPEG's (geen originelen online), zoekt de Bryton-positie op het tijdstip van de foto (datum, tijd én GPS uit de foto, wanneer hij ook gestuurd wordt: tijdens de rit of tot 30 min erna = op de plek (GPS van de foto als die bij het spoor past, anders Bryton-positie); zelfde dag met GPS ≤ 500 m van het spoor = die rit op de GPS-plek; zelfde dag zonder bruikbare GPS = die rit zonder plek; oude ritten zonder Bryton-historie: archiefspoor) en zet alles in `fotos/sessies/<sessie>.json` + `fotos/sessies/<sessie>/`.
- Binnen de privacyzone: foto wel online, zonder plek. Tekstje `verwijder laatste foto` haalt de laatste weer weg.
- Site: `js/fotoboek.js` — fotootjes op de kaart, fotostrip en grote weergave, op de live pagina (huidige rit) en op elke ritpagina.

## Foto's via de Volg Johnny-app (aanbevolen)
- Web Share Target in de gewone app-manifest (een aparte PWA op /stuur/ kon niet: Chrome zag hem als al geïnstalleerd binnen de hoofdapp). Galerij → Delen → Volg Johnny. De root-`sw.js` vangt de gedeelde bestanden op (cache `vj-gedeeld`), `stuur/stuur.js` zet ze met de GitHub-API in de PRIVÉ repo `johnnyuitterhoeve-cell/volgjohnny-inbox`: eerst `inbox/<id>.<ext>`, dan `inbox/<id>.json` (`naam`, `tekst`, `verzonden`, `type`).
- De Pi (`bewaak_inbox`, elke 20 s) verwerkt dat als een ntfy-bericht (foto of GPX/route-tekstje), schrijft het antwoord naar `uitslag/<id>.json` (de pagina toont het en gooit het weg) en verwijdert de inbox-bestanden. Halve uploads en oude antwoorden gaan na een dag weg.
- Sleutel: fine-grained GitHub-token, alleen die ene repo, Contents lezen/schrijven. Op de Pi als `"inbox_token"` (instellen met `bash ~/volgjohnny/pi/inbox.sh`), op de telefoon in localStorage van de app. Nooit in deze repo.

- Reisfoto zonder GPS (Android haalt de plek eruit bij delen naar een web-app): plek uit **gereden GPX met tijden** in `Foto's\<reis>\*.gpx` (`tijdspoor`, `plek_uit_spoor`: opnametijd lokaal, OffsetTimeOriginal of Europe/Amsterdam, binnen 30 min; `vul_plek_uit_gpx` werkt bestaande foto's bij als er een GPX bijkomt; markering `plek_uit_gpx`). Of zelf aantikken op `/stuur/` (lijst foto's met `lat: null`, kaart met de route van die dag, `{"actie":"plek"}` in de inbox → `zet_reisfoto_plek`, snapt op de route binnen 2 km, `plek_handmatig` blijft bewaard).

- **Tekst bij een foto op de site zelf**: `js/bewerk.js` zet in de grote fotoweergave (route.js en fotoboek.js) een knop "Tekst aanpassen", alleen als `localStorage['vj-inbox-sleutel']` bestaat (Johnny's toestel). Opslaan → `{"actie":"tekst","bestand","tekst"}` in de inbox → Pi `zet_fototekst` (zoekt in alle `fotos/*.json`).

- **Route vandaag met knoppen** op `/stuur/` (oranje camera-knop rechtsboven op de homepage, alleen met sleutel): leest `routes/routes.json` + `routes/actief.json`, stuurt `rijd <naam>[ dag N]`, `automatisch` of `geen route` als tekstbericht naar de inbox → `verwerk_route`.

- **Met de club (TCA)**: `club.json` in de hoofdmap `{"club": true|false, "datum": "JJJJ-MM-DD"}`, gezet door de Pi bij tekst `club aan`/`club uit` (ntfy-route-topic of schakelaar op `/stuur/`). tcarendskerke.nl (WordPress-plugin tca-live.php) leest het elke minuut en toont "TCA is live" als club true, datum vandaag en Johnny live is. Vorm niet veranderen zonder die plugin aan te passen.

## Foto's via Telegram (aanbevolen, tot 20 MB)
- ntfy.sh anoniem neemt maar 2 MB per bijlage; daarom een eigen Telegram-bot. Token alleen op de Pi (`"telegram_token"` in `~/volgjohnny-instellingen.json`), instellen met `bash ~/volgjohnny/pi/telegram.sh`. De eerste chat die `/start` stuurt wordt de eigenaar (`telegram_eigenaar` in status.json); andere chats worden genegeerd.
- De Pi vraagt zelf op (`getUpdates`, long polling), er hoeft niets open te staan. Foto als bestand = met EXIF (ook reizen achteraf); gewone foto = zonder EXIF (verzendtijd, prima tijdens een rit). Bijschrift = onderschrift. GPX en route-tekstjes gaan naar dezelfde verwerking als het route-topic. Antwoorden komen in de chat.

## Foto's bij een reis (ook achteraf)
- Reis = item in `reizen/reizen.json` (`start` + `dagen`). Valt de EXIF-opnamedatum van een foto daarbinnen (±1 dag), dan komt hij in `fotos/<reis>.json` + `fotos/<reis>/` (2000 px en 480 px, zonder EXIF). Dag en km: dichtstbijzijnde punt van de reisroute (de dag van de foto gaat voor, binnen 5 km); verder dan 50 km = niet geplaatst. GPS en opnamedatum zijn verplicht.
- **ntfy:** oude foto delen naar het foto-topic (tekstje = onderschrift). Het origineel komt ook in de gedeelde map.
- **Gedeelde map:** `\\RASPBERRY\Volg Johnny\Foto's\<reistitel>\` (de Pi maakt per reis een map). Erin slepen = online, weggooien = weg. Onderschrift = Windows-opmerking (Eigenschappen → Details → Opmerkingen, EXIF XPComment); aanpassen = bijwerken. Koppeling bestand ↔ site via `bron` (`map:<pad>`) in de lijst en `reisfotos` in `~/volgjohnny-data/status.json`.
- `verwijder laatste foto` werkt ook voor reisfoto's (haalt ook het origineel uit de map).
- De Pi zet `pi/LEES-MIJ.txt` als **LEES MIJ - zo werkt het.txt** in de gedeelde map (routes en foto's uitgelegd).

## Automatisch naar Gereden en hoogteprofiel bij ritten
- `scripts/archiveer.mjs` maakt na afloop van een rit (15 min stil) een hoogteprofiel via Open-Meteo (`profiel` in het ritbestand, buiten de privacyzone).
- Na 4 uur stil kijkt het welke geplande routes de rit voor ≥ 50% volgde (binnen 300 m). Losse route → `"gereden": true` in route.json; reis pas na de laatste dag; vaste routes nooit. De Pi verplaatst het bestand dan naar `Gereden\` en stuurt een melding. Rit- en routepagina tonen het.
- Wekker: als de repo 45 dagen niets veranderd is, maakt de archief-taak een lege commit zodat GitHub de geplande taak niet uitzet.

## Pauzes
- Live (`js/live.js`): loopt de rijtijd 5 minuten niet op (de Bryton pauzeert vanzelf bij stilstand), dan is het een pauze. Kop "Johnny drinkt koffie in X." (Nominatim: café/bakker/restaurant, of ≥ 10 min in een dorp/stad) of "Johnny staat even stil bij X."; status "Pauze sinds 10:41 · 12 minuten"; in de balk Pauze in plaats van Snelheid; pulserend kopje in plaats van de stip. Kortere stops (stoplicht, brug) tellen niet. In de privacyzone: alleen "Johnny pauzeert even.".
- Archief: pauzes ≥ 5 min per sessie in `pauzes` van het ritbestand (met plaats en koffie ja/nee); ritpagina toont ze als kopjes op de kaart en "3 pauzes, samen 48 min".

## Johnny slaapt (op reis)
- Gestopt (geen signaal, of > 30 min stil) **niet thuis** en na 18:00 / voor 05:00, of al > 2 uur stil: "Johnny rust uit in X." (na 21:00 "slaapt"), status "Dag 3 zit erop · gestopt om 17:42 na 112 km" (dag uit de herkende reis), maantje op de stopplek, dagcijfers blijven in de balk. 's Ochtends (05–12, gestopt op een eerdere dag): "Johnny gaat zo weer op pad. Vannacht in X." — ook vanuit het archief als het Apps Script de rit niet meer geeft. Thuis (privacyzone) blijft het gewoon "Johnny rijdt nu niet.".
- Bryton-gegevens: state 1 = rijden, 8 = stil; rijtijd telt per minuut. Of zelf pauzeren een eigen state geeft is nog niet bekend (test bij een volgende rit).

## Privacyzone rond huis
- Het huis staat alleen in `~/volgjohnny-instellingen.json` op de Pi (`"huis": "51.12345, 3.12345"`). De Pi maakt daar één keer een cirkel van 500 m van, met het middelpunt willekeurig tot 200 m naast het huis, en zet alleen die cirkel online als `privacy.json`. Het huis ligt dus altijd ≥ 300 m binnen de rand.
- Pi knipt alle punten binnen de cirkel uit GPX'en voordat ze online gaan (ook bestaande routes).
- `scripts/archiveer.mjs` zet punten binnen de cirkel op `null` (onderbroken lijn) in het archief.
- `js/privacy.js`: live kaart, ritpagina's en 'laatst gezien' tonen niets binnen de cirkel (zolang `privacy.json` niet geladen is: niets).
- Let op: de ruwe Bryton-gegevens blijven via de Live Track-link op te vragen (bewuste keuze: 5 sec verversen).

## Onderweg: route herkennen en wind (`js/onderweg.js`)
- Kandidaten uit `routes/routes.json`: niet gereden, losse routes van de laatste 30 dagen, reizen tot ze gereden zijn, vaste routes op hun dag.
- Ritpunten (elke ±80 m) binnen 300 m van de route en vooruit langs de route tellen als 'op de route'. Route verschijnt na 3 km op de route; bij gelijke stand de nieuwste; afwijken mag tot 10 km.
- Toont de route blauw onder het oranje spoor, plus een vak met nog te gaan, nog klimmen, aankomsttijd, mini-hoogteprofiel en de volgende klim.
- Wind via Open-Meteo (elke 10 min of na 5 km): Beaufort, richting, temperatuur en tegen-/mee-/zijwind op basis van de rijrichting van de laatste 300 m.
- Installeren/bijwerken op de Pi: `bash ~/volgjohnny/pi/installeer.sh`. Instellingen (geheim, niet in de repo): `~/volgjohnny-instellingen.json`. Logboek: `~/volgjohnny-data/volgjohnny.log`.
- De Pi pusht met een eigen deploy key (`~/.ssh/volgjohnny_deploy`, host-alias `github-volgjohnny` in `~/.ssh/config`).

## Meldingen bij vertrek (Cloudflare Worker)
- Code: `worker/volgjohnny-push.js`, draait als Worker `volgjohnny-push` op `https://volgjohnny-push.johnnyuitterhoeve.workers.dev` (gratis Cloudflare-account van Johnny).
- KV-namespace `volgjohnny-push`, gekoppeld als binding `VJ`; Cron Trigger elke minuut.
- Elke minuut vraagt hij het Google-script; nieuwe rit (link + begintijd, > 15 min verschil = nieuw) die ≤ 20 min geleden begon → melding naar alle aangemelde toestellen.
- `/status` toont hoeveel toestellen zijn aangemeld. Knop staat in "Op je telefoon" (`js/meldingen.js`), meldingen tonen via `sw.js`.
- Code bijwerken: in het Cloudflare-dashboard → Workers → volgjohnny-push → Edit code, of opnieuw laten neerzetten door Claude.

## Geleerde rondjes
- `scripts/archiveer.mjs` → `rondjesLeren()`: ritten (≥ 4 uur afgelopen, laatste 180 dagen, > 3 km, niet al bij een route) die ≥ 3 keer grotendeels gelijk zijn (elk ≥ 80% binnen 300 m van de ander, afstand ≤ 25% anders) worden een voorstel in `geleerd/kandidaten.json` + `geleerd/rondje-N.gpx` (meest gereden variant, zonder privacyzone).
- Pi (`volg_geleerd`, elke 5 min) meldt een nieuw voorstel één keer via het route-topic. Tekstjes: `bewaar rondje N <naam>` (GPX in map Vast met de gereden weekdagen), `weg rondje N`, `rondjes`.
- **Meldingen alleen voor Johnny**: de app (js/meldingen.js) meldt het toestel ook aan als eigenaar als de inbox-sleutel van de stuurpagina erop staat (`/eigenaar`, bewijs = inbox-sleutel; de worker vraagt GitHub of die bij de privé inbox kan en bewaart alleen een vingerafdruk 1 dag). Pi stuurt via `/voor-johnny` (met `inbox_token`), bijv. bij een nieuw geleerd rondje. Berichten per toestel staan 1 uur in KV (`bericht:`); de service worker haalt `/laatste?sub=<endpoint>`.

## Reizen uit doorlopende ritten
- `archiveer.mjs` main: knipt de Bryton-historie op nachten (≥ 4 uur geen punten, of een pauze ≥ 6 uur) → `detail.dagen` [{sessie, van, tot (indexen in het segment, stukken gescheiden door null), start, eind, thuisBegin, thuisEind, km}], `rit.dagen` = aantal.
- `reizenBijwerken()`: dagen (stukken per kalenderdag) die op elkaar aansluiten (vorige dag niet thuis geëindigd, deze niet thuis begonnen, ≤ 1 rustdag) → bij ≥ 2 dagen `reizen/reis-<eerste dag>.json` (routeformaat, `automatisch: true`, `bezig`, `ritten`, per dag `sleutel`/`datum`) + regel in `reizen/reizen.json` (met `einde`). Alleen afgelopen dagen (3 uur stil of er is een volgende); elke dag wordt één keer uitgerekend (Open-Meteo, klimmen, Overpass-namen, Nominatim voor "A – B", thuis = "Thuis"). Titel: `titelZelf` > geplande reis uit `rit.routes` > "Reis 15 – 20 augustus".
- Hernoemen: stuurpagina "Je reizen" → inbox `hernoem reis <naam> <titel>` → Pi `reis_opdracht`.
- `scripts/route.mjs` exporteert zijn hoogte/klim-functies; het hoofdprogramma draait alleen als het script zelf gestart wordt.

## Video's
- Pi `verwerk_foto` herkent video (type `video/*` of .mp4/.mov/…), `maak_video()`: ffprobe (creation_time, location/ISO6709), ffmpeg → H.264 max 1280 px, max 60 s, CRF 28, AAC mono 96k, `-map_metadata -1`, faststart; voorplaatje uit seconde 1 → groot/klein JPG. Opslag `fotos/sessies/<sessie>/<stam>.mp4` naast de JPG's; in de lijst `video` + `duur`. Alleen bij ritten (nog niet bij reizen).
- Ingangen: stuurpagina/inbox (max 40 MB), ntfy (max 60 MB download, ntfy.sh zelf max 15 MB), Telegram (max 20 MB), share target accepteert `video/*`.
- Site: `js/fotoboek.js` toont ▶ + duur in de strip, op de kaart een ▶-badge, in de lichtbak een `<video>` met voorplaatje.
- Installer zet ffmpeg op de Pi.

## Lange ritten en reizen (4 dec 2026)
- Script (`script/Code.gs`): het hele spoor alleen nog met `&punten=1` (reserve); anders alleen rit-code en positie. Scheelt Google-quotum (UrlFetch) en tijd. **Moet in Apps Script opnieuw gepubliceerd worden.**
- Archief: Bryton-historie in `.ruw/<sessie>.json` (actions/cache, niet in git; punten in de privacyzone op het openbare middelpunt), alleen het nieuwe stuk ophalen; `detail.histN[sessie]` = aantal Bryton-punten.
- Live (`js/live.js`): eerder spoor uit het archief (segmenten, histN), dan bij Bryton vanaf `brytonN`; geen 50.000-grens meer.
- Batterij: niets op de achtergrond, niets als een ander tabblad open staat; op Johnny's eigen telefoon (stuurpagina-sleutel) elke 15 s i.p.v. 5 s.

## Titel van een rit
- `titel` in archief/ritten.json en het ritdetail; anders de herkende route (`routes` met hoogste pct) als titel; anders de datum (`ritTitel()` in rit.js, ritten.js, laatsterit.js).
- Aanpassen op Johnny's telefoon: rit.html → "✎ Titel aanpassen" (`VJBewerk.titelKnop`) → inbox `actie: 'rittitel'` → Pi `zet_rittitel`.
- archief.yml: bij een botsing bij het opslaan opnieuw vanaf de nieuwste stand (max 4×).

## Delen op Instagram
- `js/deel.js` (rit.html en tijdens de rit op de live kaart, alleen met inbox-sleutel; live: "Nu live", km/rijtijd/gemiddeld tot nu toe, titel = herkende route): canvas 1080×1920 met routevorm (Mercator, VJPrivacy.stukken), titel/datum, km/hm/rijtijd, volgjohnny.nl; achtergrond = foto's van de rit (wisselen) of effen zee-blauw; clubrit in TCA-blauw. Delen via `navigator.share({files})`, anders downloaden.

## Wanneer komt hij hier langs?
- `js/onderweg.js` → `toonEta()`: onzichtbare brede lijn (`tikLijn`, 30 px) over de herkende route; tik → dichtstbijzijnde routepunt, resterende m = km[idx] − stand.km, tijd = afstand / gemiddelde (12–40 km/u, uit nu.distance/ridetime) + klimmeters/1000 uur. Al voorbij / nu ongeveer hier / "Rond 10:42 (morgen)". Tip in de HUD alleen als er een route is.
- **WhatsApp bij vertrek**: Johnny's eigen toestel(len) krijgen bij vertrek "Je bent live! 🚴"; tik opent `wa.me/?text=…` met "Ik ben vertrokken! 🚴 Vandaag <route> (<km> km). Volg me live: https://volgjohnny.nl" (route uit routes/actief.json als die voor vandaag staat; met TCA: "We zijn vertrokken met TCA!"). Volgers krijgen gewoon "Johnny is vertrokken". sw.js opent externe links (WhatsApp) met openWindow.
- **Rustiger scherm voor Johnny** (html.eigen, gezet door bewerk.js als de sleutel er is): geen grote kop op de live kaart; camera-knop opent een menu (sturen / delen op Instagram: live → plaatje "Nu live", anders laatste rit via rit.html?deel=1). Telefoon: statusregel en weervakje op één rij, camera eronder.
- **Verslagen** (5 dec): js/verslag.js; één verslag per dag in archief/verslagen.json (sleutel datum, of reisnaam#dag). Schrijven/inspreken (Web Speech API, nl-NL) via inbox-actie `verslag` → Pi `zet_verslag`; nieuw verslag → worker `/voor-volgers`. Getoond op rit.html, label in Ritten, per dag op de reispagina.
- **Strava → archief** (6 dec): `node scripts/strava.mjs <bestand.json>` (lijst {id,type,naam,punten:[[lat,lng,hoogte,ms]]}, gemaakt uit de GPX-export van Johnny's eigen Strava-activiteiten via de ingebouwde browser). Slaat ritten over die al live (Bryton) in het archief staan, knipt de privacyzone eruit, maakt het profiel uit de GPX-hoogte. Velden: `soort` (fietsen/lopen), `bron: 'strava'`, `strava` (id). Tabblad Ritten heet nu **Archief**, met keuze Alles / Fietsen / Hardlopen. archiveer.mjs plakt een hervatte Bryton-sessie alleen aan een Bryton-rit. Eerste import: 22 activiteiten vanaf 1 nov 2026 (4 stonden al live).
