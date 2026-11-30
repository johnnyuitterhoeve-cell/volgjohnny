#!/bin/bash
# Volg Johnny: de inbox van de app koppelen. Draai: bash ~/volgjohnny/pi/inbox.sh
# Vraagt de GitHub-sleutel (fine-grained token, alleen voor de privé repository volgjohnny-inbox)
# en zet hem alleen in ~/volgjohnny-instellingen.json op de Pi.
set -e
REPO="johnnyuitterhoeve-cell/volgjohnny-inbox"
echo
echo "Plak de GitHub-sleutel voor de inbox (hij begint met github_pat_)."
echo "Je ziet niets verschijnen terwijl je plakt; dat is normaal. Druk daarna op Enter."
read -r -s -p "Sleutel: " TOKEN
echo
TOKEN="$(echo "$TOKEN" | tr -d '[:space:]')"
if ! [[ "$TOKEN" =~ ^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$ ]]; then
  echo ">> Dat lijkt geen GitHub-sleutel. Probeer het opnieuw."
  exit 1
fi
CODE="$(curl -s -o /dev/null -w '%{http_code}' -m 20 -H "Authorization: Bearer $TOKEN" \
  -H "X-GitHub-Api-Version: 2022-11-28" "https://api.github.com/repos/$REPO")"
if [ "$CODE" = "404" ]; then
  echo ">> De sleutel kan niet bij volgjohnny-inbox. Bestaat die repository, en heb je hem"
  echo "   bij 'Repository access' gekozen?"
  exit 1
elif [ "$CODE" != "200" ]; then
  echo ">> GitHub accepteert deze sleutel niet (code $CODE). Kopieer hem nog eens."
  exit 1
fi
TOKEN="$TOKEN" python3 - <<'PY'
import json, os
p = os.path.expanduser('~/volgjohnny-instellingen.json')
d = json.load(open(p, encoding='utf-8'))
d['inbox_token'] = os.environ['TOKEN']
json.dump(d, open(p, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
PY
chmod 600 ~/volgjohnny-instellingen.json
sudo systemctl restart volgjohnny.service
echo
echo ">> Gelukt. De Pi kijkt nu elke 20 seconden in de inbox van de app."
