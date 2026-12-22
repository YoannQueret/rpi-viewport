#!/usr/bin/env bash
# Fabrique une carte SD prête à démarrer pour Raspberry Pi 4, à partir de Raspberry Pi OS Lite officiel.
# Usage : sudo ./make-image.sh [image_locale.img|.img.xz]
# N'écrit jamais sur une carte SD : produit seulement rpi-viewport.img dans le dossier courant.
set -euo pipefail
export PATH="$PATH:/usr/sbin:/sbin"
die() { echo "Erreur : $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "à lancer avec sudo"
BASE=${1:-}; OUT=$PWD/rpi-viewport.img; SRC=$(cd "$(dirname "$0")" && pwd)
for t in curl xz sha256sum losetup parted e2fsck resize2fs openssl mount; do command -v $t >/dev/null || die "$t manquant (sudo apt install curl xz-utils parted e2fsprogs openssl)"; done
[ -d "$SRC/node_modules/ws" ] || die "dossier node_modules absent de l'archive"
[ -z "$BASE" ] || [ -f "$BASE" ] || die "image $BASE introuvable (l'adresse de la console n'est plus nécessaire)"
[ ! -e "$OUT" ] || die "$OUT existe déjà"

PW=${PI_PASSWORD:-}
if [ -z "$PW" ]; then read -rsp "Mot de passe SSH de secours pour l'utilisateur pi (vide = pas de SSH) : " PW; echo; [ -z "$PW" ] || read -rsp "Encore une fois : " P2; echo; [ "$PW" = "${P2:-}" ] || die "les mots de passe diffèrent"; fi
[ -z "$PW" ] || [ ${#PW} -ge 8 ] || die "8 caractères minimum"
HASH='!'; [ -z "$PW" ] || HASH=$(printf '%s' "$PW" | openssl passwd -6 -stdin)

if [ -z "$BASE" ]; then
  URL=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://downloads.raspberrypi.com/raspios_lite_arm64_latest)
  BASE=$PWD/$(basename "$URL"); echo "Image de base : $(basename "$URL")"
  curl -fL -C - -o "$BASE" "$URL" || [ -s "$BASE" ]
  SUM=$(curl -fsSL "$URL.sha256" | cut -d' ' -f1)
  echo "$SUM  $BASE" | sha256sum -c - || die "somme SHA-256 incorrecte : supprimez $BASE et recommencez"
fi

L1=; L2=; MNT=$(mktemp -d); OK=
cleanup() { sync; umount "$MNT/boot" "$MNT/root" 2>/dev/null || true; for l in $L1 $L2; do losetup -d "$l" 2>/dev/null || true; done; rmdir "$MNT"/* "$MNT" 2>/dev/null || true; [ -n "$OK" ] || rm -f "$OUT"; }
trap cleanup EXIT
echo "Décompression..."
case $BASE in *.xz) xz -dc "$BASE" > "$OUT";; *) cp "$BASE" "$OUT";; esac
truncate -s +1500M "$OUT"                       # place pour les paquets, même sans agrandissement automatique
# parted peut changer l'identifiant du disque, dont dépend PARTUUID= au démarrage : on le remet ensuite.
diskid() { od -An -tx1 -j440 -N4 "$OUT" | awk '{print $4 $3 $2 $1}'; }
ID=$(diskid); SIG=$(mktemp); dd if="$OUT" of="$SIG" bs=1 skip=440 count=4 status=none
parted -s "$OUT" resizepart 2 100%
dd if="$SIG" of="$OUT" bs=1 seek=440 conv=notrunc status=none; rm -f "$SIG"
part() { parted -ms "$OUT" unit B print | awk -F: -v n="$1" '$1==n{gsub("B","");print $2, $4}'; }
attach() { local o s; read -r o s < <(part "$1"); [ -n "$s" ] || die "partition $1 introuvable"; losetup -f --show -o "$o" --sizelimit "$s" "$OUT"; }
L1=$(attach 1); L2=$(attach 2)
e2fsck -fy "$L2" >/dev/null || [ $? -le 1 ]; resize2fs "$L2" >/dev/null 2>&1
mkdir "$MNT/boot" "$MNT/root"; mount "$L1" "$MNT/boot"; mount "$L2" "$MNT/root"
B=$MNT/boot; R=$MNT/root
grep -q '^pi:' "$R/etc/shadow" || die "l'image ne contient pas l'utilisateur pi : ce n'est pas Raspberry Pi OS"

# Contrôle : l'identifiant du disque doit être celui attendu par le noyau et par fstab
for f in "$B/cmdline.txt" "$R/etc/fstab"; do
  while read -r u; do [ "$u" = "$ID" ] || die "$f attend le disque $u, l'image porte $ID"; done < <(grep -o 'PARTUUID=[0-9a-fA-F]*' "$f" | cut -d= -f2)
done
[ "$(diskid)" = "$ID" ] || die "identifiant du disque modifié"

# Démarrage : cmdline.txt et config.txt restent ceux de l'image officielle, sauf les messages rendus visibles.
# (Forcer la sortie HDMI et agrandir la mémoire CMA a empêché un Pi 4 de démarrer.)
sed -i '1s/ quiet\b//; 1s/ splash\b//' "$B/cmdline.txt"

# Compte pi + SSH, sans assistant de premier démarrage
awk -F: -v OFS=: -v h="$HASH" '$1=="pi"{$2=h}1' "$R/etc/shadow" > "$R/etc/shadow.new"; cat "$R/etc/shadow.new" > "$R/etc/shadow"; rm "$R/etc/shadow.new"
if [ -n "$PW" ]; then   # le compte pi est livré avec un shell désactivé
  sed -i '/^pi:/s#:[^:]*$#:/bin/bash#' "$R/etc/passwd"
  grep -q '^pi:.*:/bin/bash$' "$R/etc/passwd" || die "impossible d'activer le compte pi"
  rm -f "$R/etc/ssh/sshd_config.d/rename_user.conf"   # bandeau « no valid user »
fi
ln -sfn /dev/null "$R/etc/systemd/system/userconfig.service"
[ ! -d "$R/etc/cloud" ] || touch "$R/etc/cloud/cloud-init.disabled"
mkdir -p "$R/etc/systemd/system/multi-user.target.wants"
[ -z "$PW" ] || ln -sfn /lib/systemd/system/ssh.service "$R/etc/systemd/system/multi-user.target.wants/ssh.service"
OLD=$(tr -d ' \t\n' < "$R/etc/hostname"); echo rpi-viewport > "$R/etc/hostname"
[ -z "$OLD" ] || sed -i "s/^\(127\.0\.1\.1[[:space:]]*\).*/\1rpi-viewport/" "$R/etc/hosts"

# Programme + installation au premier démarrage
S=$R/opt/rpi-viewport-src; mkdir -p "$S"
cp -r "$SRC"/{lib,test,node_modules,viewport.js,start.sh,install.sh,package.json,package-lock.json,config.example.json,README.md} "$S/"
cat > "$S/firstboot.sh" <<'F'
#!/bin/bash
set -e
say() { printf '\n%s\nAdresse IP : \\4\n\n' "$1" > /etc/issue; systemctl restart getty@tty1 || true; }
if [ -L /etc/systemd/system/multi-user.target.wants/ssh.service ] && ! ls /etc/ssh/ssh_host_*_key >/dev/null 2>&1; then ssh-keygen -A; systemctl restart ssh; fi
say "Viewport : installation en cours, patientez (Internet requis)..."
# Sans horloge à l'heure, apt et TLS échouent
for i in $(seq 90); do [ "$(timedatectl show -p NTPSynchronized --value)" = yes ] && break; sleep 2; done
export DEBIAN_FRONTEND=noninteractive
/opt/rpi-viewport-src/install.sh
touch /opt/rpi-viewport/.installed
cp /usr/lib/issue /etc/issue 2>/dev/null || true   # l'affichage a pris l'écran, plus de message ici
F
chmod +x "$S"/*.sh; chown -R 0:0 "$S"
cat > "$R/etc/systemd/system/viewport-firstboot.service" <<'U'
[Unit]
Description=Installation du Viewport au premier démarrage
Wants=network-online.target
After=network-online.target
ConditionPathExists=!/opt/rpi-viewport/.installed
StartLimitIntervalSec=0

[Service]
Type=oneshot
ExecStart=/opt/rpi-viewport-src/firstboot.sh
TimeoutStartSec=infinity
Restart=on-failure
RestartSec=30

[Install]
WantedBy=multi-user.target
U
ln -sfn /etc/systemd/system/viewport-firstboot.service "$R/etc/systemd/system/multi-user.target.wants/viewport-firstboot.service"
OK=1; cleanup; trap - EXIT
[ -z "${SUDO_UID:-}" ] || chown "$SUDO_UID:$SUDO_GID" "$OUT"
echo; echo "Image prête : $OUT"
echo "Écrivez-la avec Raspberry Pi Imager (« Use custom », sans personnalisation)."
