#!/bin/bash
# Volg Johnny: Telegram-bot koppelen. Draai: bash ~/volgjohnny/pi/telegram.sh
# Vraagt het bot-token (van BotFather) en zet het alleen in ~/volgjohnny-instellingen.json op de Pi.
set -e
echo
echo "Plak het token dat BotFather je gaf (het ziet eruit als 123456789:ABC-def...)."
echo "Je ziet niets verschijnen terwijl je plakt; dat is normaal. Druk daarna op Enter."
read -r -s -p "Token: " TOKEN
echo
TOKEN="$(echo "$TOKEN" | tr -d '[:space:]')"
if ! [[ "$TOKEN" =~ ^[0-9]+:[A-Za-z0-9_-]{30,}$ ]]; then
  echo ">> Dat lijkt geen geldig token. Probeer het opnieuw."
  exit 1
fi
if ! curl -s -m 20 "https://api.telegram.org/bot$TOKEN/getMe" | grep -q '"ok":true'; then
  echo ">> Telegram kent dit token niet. Kopieer het nog eens uit BotFather."
  exit 1
fi
TOKEN="$TOKEN" python3 - <<'PY'
import json, os
p = os.path.expanduser('~/volgjohnny-instellingen.json')
d = json.load(open(p, encoding='utf-8'))
d['telegram_token'] = os.environ['TOKEN']
json.dump(d, open(p, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
PY
chmod 600 ~/volgjohnny-instellingen.json
sudo systemctl restart volgjohnny.service
echo
echo ">> Gelukt. Open nu je bot in Telegram en tik op START (of stuur /start)."
echo ">> Je krijgt dan een welkomstbericht terug. Daarna is de bot alleen nog van jou."
