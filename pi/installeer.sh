#!/bin/bash
# Volg Johnny op de Raspberry Pi installeren of bijwerken. Draai: bash ~/volgjohnny/pi/installeer.sh
set -e
cd ~/volgjohnny
git pull --rebase --autostash

# wijzigingen van de Pi op naam van Johnny, met het afgeschermde GitHub-adres
git config user.name "johnnyuitterhoeve-cell"
git config user.email "johnnyuitterhoeve-cell@users.noreply.github.com"

mkdir -p ~/volgjohnny-data
if [ ! -f ~/volgjohnny-instellingen.json ]; then
  cat > ~/volgjohnny-instellingen.json <<'JSON'
{
 "ntfy_server": "https://ntfy.sh",
 "route_topic": "VUL-IN-je-geheime-route-topic",
 "foto_topic": "VUL-IN-je-geheime-foto-topic",
 "repo": "~/volgjohnny"
}
JSON
  chmod 600 ~/volgjohnny-instellingen.json
  echo
  echo ">> Instellingen aangemaakt: ~/volgjohnny-instellingen.json"
  echo ">> Vul je geheime route-topic in (nano ~/volgjohnny-instellingen.json) en draai dit script opnieuw."
  exit 0
fi

# ---- Pillow voor de foto's (verkleinen, EXIF eruit)
if ! python3 -c 'import PIL' 2>/dev/null; then
  echo ">> Pillow installeren (voor foto's)…"
  sudo apt-get update -qq && sudo apt-get install -y -qq python3-pil
fi

# ---- ffmpeg voor video's (kleiner maken, GPS en andere gegevens eruit)
if ! command -v ffmpeg >/dev/null || ! command -v ffprobe >/dev/null; then
  echo ">> ffmpeg installeren (voor video's; dit kan een paar minuten duren)…"
  sudo apt-get update -qq && sudo apt-get install -y -qq ffmpeg
fi

# ---- Node.js voor Strava-activiteiten in het archief (scripts/strava.mjs)
if ! command -v node >/dev/null; then
  echo ">> Node.js installeren (voor Strava-ritten en -loopjes)…"
  sudo apt-get update -qq && sudo apt-get install -y -qq nodejs
fi

# ---- gedeelde map voor Windows: \\RASPBERRY\Volg Johnny (alleen thuisnetwerk)
mkdir -p ~/VolgJohnny/Gepland ~/VolgJohnny/Gereden ~/VolgJohnny/Vast "$HOME/VolgJohnny/Foto's"
if ! command -v smbd >/dev/null; then
  echo ">> Samba installeren (voor de gedeelde map)…"
  sudo apt-get update -qq && sudo apt-get install -y -qq samba
fi
if ! grep -q '^\[Volg Johnny\]' /etc/samba/smb.conf; then
  sudo tee -a /etc/samba/smb.conf >/dev/null <<SMB

[Volg Johnny]
   comment = Routes voor volgjohnny.nl
   path = $HOME/VolgJohnny
   browseable = yes
   read only = no
   valid users = $USER
   force user = $USER
   create mask = 0644
   directory mask = 0755
   hosts allow = 127. 10. 172.16.0.0/12 192.168.
   hosts deny = 0.0.0.0/0
   vfs objects = recycle
   recycle:repository = .prullenbak
   recycle:keeptree = yes
   recycle:versions = yes
SMB
fi
if ! sudo pdbedit -L 2>/dev/null | grep -q "^$USER:"; then
  echo
  echo ">> Kies een wachtwoord voor de gedeelde map (dit vraagt Windows straks één keer)."
  sudo smbpasswd -a "$USER"
fi
sudo systemctl restart smbd

sudo cp ~/volgjohnny/pi/volgjohnny.service /etc/systemd/system/volgjohnny.service
sudo systemctl daemon-reload
sudo systemctl enable volgjohnny.service
sudo systemctl restart volgjohnny.service
sleep 3
systemctl --no-pager --lines=5 status volgjohnny.service || true
echo
echo ">> Klaar. Logboek: head -20 ~/volgjohnny-data/volgjohnny.log"
echo ">> Gedeelde map in Windows: \\\\$(hostname)\\Volg Johnny   (of \\\\$(hostname -I | cut -d' ' -f1)\\Volg Johnny)"
