#!/usr/bin/env bash
# Installation sur Raspberry Pi OS Lite 64 bits (Bookworm ou plus récent). Usage : sudo ./install.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "À lancer avec sudo" >&2; exit 1; }
SRC=$(cd "$(dirname "$0")" && pwd); DST=/opt/rpi-viewport
apt-get update
apt-get install -y --no-install-recommends nodejs mpv openssl xserver-xorg xserver-xorg-legacy xinit x11-xserver-utils
id viewport >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin viewport
for g in video render input tty; do getent group $g >/dev/null && usermod -aG $g viewport; done
mkdir -p $DST; systemctl stop rpi-viewport 2>/dev/null || true
cp -r "$SRC"/{lib,test,node_modules,viewport.js,start.sh,package.json,package-lock.json,config.example.json,README.md} $DST/
[ -f $DST/config.json ] || cp "$SRC/config.example.json" $DST/config.json
chmod +x $DST/start.sh $DST/viewport.js
install -d -o viewport -g viewport -m 700 $DST/state
printf 'allowed_users=anybody\nneeds_root_rights=yes\n' > /etc/X11/Xwrapper.config
cat > /etc/systemd/system/rpi-viewport.service <<'U'
[Unit]
Description=Client Viewport UniFi Protect
Wants=network-online.target
After=network-online.target
Conflicts=getty@tty1.service
After=getty@tty1.service
StartLimitIntervalSec=0

[Service]
User=viewport
WorkingDirectory=/opt/rpi-viewport
TTYPath=/dev/tty1
StandardInput=tty
StandardOutput=journal
StandardError=journal
ExecStart=/usr/bin/xinit /opt/rpi-viewport/start.sh -- :0 vt1 -nolisten tcp -nocursor
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
U
cat > /usr/local/bin/viewport-adopt <<'A'
#!/bin/sh
# Secours, si l'appareil n'apparaît pas dans Protect : adoption avec un compte administrateur local.
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
systemctl stop rpi-viewport; cd /opt/rpi-viewport && sudo -u viewport node viewport.js adopt; systemctl start rpi-viewport
A
chmod 755 /usr/local/bin/viewport-adopt
systemctl daemon-reload
systemctl enable rpi-viewport
systemctl restart rpi-viewport
echo; echo "Installé. Dans Protect, ouvrez Devices et cliquez sur « Adopt »."
