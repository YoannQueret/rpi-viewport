#!/usr/bin/env bash
# Builds a ready-to-boot SD card image for Raspberry Pi 4, from the official Raspberry Pi OS Lite.
# Usage: sudo ./make-image.sh [local_image.img|.img.xz]
# Never writes to an SD card: only produces rpi-viewport.img in the current directory.
set -euo pipefail
export PATH="$PATH:/usr/sbin:/sbin"
die() { echo "Error: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run this with sudo"
BASE=${1:-}; OUT=$PWD/rpi-viewport.img; SRC=$(cd "$(dirname "$0")" && pwd)
for t in curl xz sha256sum losetup parted e2fsck resize2fs openssl mount; do command -v $t >/dev/null || die "$t missing (sudo apt install curl xz-utils parted e2fsprogs openssl)"; done
[ -d "$SRC/node_modules/ws" ] || die "node_modules directory missing from the archive"
[ -z "$BASE" ] || [ -f "$BASE" ] || die "image $BASE not found (the console address is no longer needed)"
[ ! -e "$OUT" ] || die "$OUT already exists"

PW=${PI_PASSWORD:-}
if [ -z "$PW" ]; then read -rsp "Fallback SSH password for the pi user (empty = no SSH): " PW; echo; [ -z "$PW" ] || read -rsp "Again: " P2; echo; [ "$PW" = "${P2:-}" ] || die "passwords do not match"; fi
[ -z "$PW" ] || [ ${#PW} -ge 8 ] || die "8 characters minimum"
HASH='!'; [ -z "$PW" ] || HASH=$(printf '%s' "$PW" | openssl passwd -6 -stdin)

if [ -z "$BASE" ]; then
  URL=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://downloads.raspberrypi.com/raspios_lite_arm64_latest)
  BASE=$PWD/$(basename "$URL"); echo "Base image: $(basename "$URL")"
  curl -fL -C - -o "$BASE" "$URL" || [ -s "$BASE" ]
  SUM=$(curl -fsSL "$URL.sha256" | cut -d' ' -f1)
  echo "$SUM  $BASE" | sha256sum -c - || die "wrong SHA-256 sum: delete $BASE and start again"
fi

L1=; L2=; MNT=$(mktemp -d); OK=
cleanup() { sync; umount "$MNT/boot" "$MNT/root" 2>/dev/null || true; for l in $L1 $L2; do losetup -d "$l" 2>/dev/null || true; done; rmdir "$MNT"/* "$MNT" 2>/dev/null || true; [ -n "$OK" ] || rm -f "$OUT"; }
trap cleanup EXIT
echo "Decompressing..."
case $BASE in *.xz) xz -dc "$BASE" > "$OUT";; *) cp "$BASE" "$OUT";; esac
truncate -s +1500M "$OUT"                       # room for the packages, even without automatic expansion
# parted can change the disk identifier that PARTUUID= relies on at boot: it is restored afterwards.
diskid() { od -An -tx1 -j440 -N4 "$OUT" | awk '{print $4 $3 $2 $1}'; }
ID=$(diskid); SIG=$(mktemp); dd if="$OUT" of="$SIG" bs=1 skip=440 count=4 status=none
parted -s "$OUT" resizepart 2 100%
dd if="$SIG" of="$OUT" bs=1 seek=440 conv=notrunc status=none; rm -f "$SIG"
part() { parted -ms "$OUT" unit B print | awk -F: -v n="$1" '$1==n{gsub("B","");print $2, $4}'; }
attach() { local o s; read -r o s < <(part "$1"); [ -n "$s" ] || die "partition $1 not found"; losetup -f --show -o "$o" --sizelimit "$s" "$OUT"; }
L1=$(attach 1); L2=$(attach 2)
e2fsck -fy "$L2" >/dev/null || [ $? -le 1 ]; resize2fs "$L2" >/dev/null 2>&1
mkdir "$MNT/boot" "$MNT/root"; mount "$L1" "$MNT/boot"; mount "$L2" "$MNT/root"
B=$MNT/boot; R=$MNT/root
grep -q '^pi:' "$R/etc/shadow" || die "the image has no pi user: this is not Raspberry Pi OS"

# Check: the disk identifier must be the one expected by the kernel and by fstab
for f in "$B/cmdline.txt" "$R/etc/fstab"; do
  while read -r u; do [ "$u" = "$ID" ] || die "$f expects disk $u, the image carries $ID"; done < <(grep -o 'PARTUUID=[0-9a-fA-F]*' "$f" | cut -d= -f2)
done
[ "$(diskid)" = "$ID" ] || die "disk identifier changed"

# Boot: cmdline.txt and config.txt stay as in the official image, except that boot messages are made visible.
# (Forcing the HDMI output and enlarging CMA memory kept a Pi 4 from booting.)
sed -i '1s/ quiet\b//; 1s/ splash\b//' "$B/cmdline.txt"

# pi account + SSH, without the first-boot wizard
awk -F: -v OFS=: -v h="$HASH" '$1=="pi"{$2=h}1' "$R/etc/shadow" > "$R/etc/shadow.new"; cat "$R/etc/shadow.new" > "$R/etc/shadow"; rm "$R/etc/shadow.new"
if [ -n "$PW" ]; then   # the pi account ships with a disabled shell
  sed -i '/^pi:/s#:[^:]*$#:/bin/bash#' "$R/etc/passwd"
  grep -q '^pi:.*:/bin/bash$' "$R/etc/passwd" || die "could not enable the pi account"
  rm -f "$R/etc/ssh/sshd_config.d/rename_user.conf"   # "no valid user" banner
fi
ln -sfn /dev/null "$R/etc/systemd/system/userconfig.service"
[ ! -d "$R/etc/cloud" ] || touch "$R/etc/cloud/cloud-init.disabled"
mkdir -p "$R/etc/systemd/system/multi-user.target.wants"
[ -z "$PW" ] || ln -sfn /lib/systemd/system/ssh.service "$R/etc/systemd/system/multi-user.target.wants/ssh.service"
OLD=$(tr -d ' \t\n' < "$R/etc/hostname"); echo rpi-viewport > "$R/etc/hostname"
[ -z "$OLD" ] || sed -i "s/^\(127\.0\.1\.1[[:space:]]*\).*/\1rpi-viewport/" "$R/etc/hosts"

# Program + install on first boot
S=$R/opt/rpi-viewport-src; mkdir -p "$S"
cp -r "$SRC"/{lib,test,node_modules,viewport.js,start.sh,install.sh,package.json,package-lock.json,config.example.json,README.md} "$S/"
cat > "$S/firstboot.sh" <<'F'
#!/bin/bash
set -e
say() { printf '\n%s\nIP address: \\4\n\n' "$1" > /etc/issue; systemctl restart getty@tty1 || true; }
if [ -L /etc/systemd/system/multi-user.target.wants/ssh.service ] && ! ls /etc/ssh/ssh_host_*_key >/dev/null 2>&1; then ssh-keygen -A; systemctl restart ssh; fi
say "Viewport: installing, please wait (Internet required)..."
# Without a correct clock, apt and TLS fail
for i in $(seq 90); do [ "$(timedatectl show -p NTPSynchronized --value)" = yes ] && break; sleep 2; done
export DEBIAN_FRONTEND=noninteractive
/opt/rpi-viewport-src/install.sh
touch /opt/rpi-viewport/.installed
cp /usr/lib/issue /etc/issue 2>/dev/null || true   # the display has taken over the screen, no message here any more
F
chmod +x "$S"/*.sh; chown -R 0:0 "$S"
cat > "$R/etc/systemd/system/viewport-firstboot.service" <<'U'
[Unit]
Description=Viewport first-boot installation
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
echo; echo "Image ready: $OUT"
echo 'Write it with Raspberry Pi Imager ("Use custom", no customisation).'
