# rpi-viewport

Makes a Raspberry Pi 4 pass for a UniFi Protect Viewport: it shows up in Protect, displays the Live View assigned to it and follows changes.
An independent, unofficial client, written from an analysis of the Viewport 1.4.39 protocol. It contains no Ubiquiti code.

**Status: prototype.** Tested end to end against a simulated console (`test/fake-console.js`), not yet against a real console nor on a real Pi.

## Ready-to-boot SD card
On a Linux PC (about 6 GB free):

    tar xzf rpi-viewport.tar.gz && cd rpi-viewport
    sudo ./make-image.sh

The script downloads Raspberry Pi OS Lite 64-bit, verifies its SHA-256 sum and produces `rpi-viewport.img`, to be written with Raspberry Pi Imager ("Use custom", **without** customisation) or `dd`.
On first boot, the Pi must be on **Ethernet with Internet access**, on the **same network (VLAN) as the console**. It installs its packages in a few minutes, then displays "waiting for adoption".
In Protect, open Devices, click **Adopt**, then assign a Live View. No connection to the Pi is needed.

## Installing on an existing Pi
Raspberry Pi OS **Lite 64-bit**, HDMI display at 1080p preferably.

    sudo ./install.sh
    journalctl -u rpi-viewport -f

If the device does not show up in Protect (a different VLAN, for instance), `viewport-adopt` performs the adoption from the Pi with a **local** administrator account, without two-factor authentication. The account is not stored.
Ports to open from the Pi to the console: TCP 7442 (control), 7446 (video), 443 (`viewport-adopt` only). From the console to the Pi: UDP 10001 (discovery) and TCP 8080 (adoption, closed afterwards).

## Settings (`/opt/rpi-viewport/config.json`)
| Key | Purpose |
|---|---|
| `maxHeight` | Maximum height of the requested streams. 1080 on a Pi 4: its H.264 decoder goes no higher. |
| `hwdec` | mpv decoder per codec. `no` forces software decoding. mpv falls back to software on its own if the decoder fails. |
| `screen` | `[width, height]` if detection fails. |
| `debug` | Logs the console's messages and writes `/tmp/viewport-mpv-N.log`. Contains data from your installation: read it again before sharing it. |

## Troubleshooting
- **First boot**: `journalctl -u viewport-firstboot -f`.
- **Check hardware decoding**: `debug: true`, reboot, then `grep -i "hardware decoding" /tmp/viewport-mpv-*.log` (the service does not isolate /tmp).
- **"the certificate changed"**: normal after the console or its certificate has been replaced. Delete `state/pins.json`.
- **Device removed from Protect**: it goes back to waiting for adoption on its own, either immediately or after about ten minutes of refusals.
- **The console changed IP address**: removing the device from Protect is not enough, you have to rewrite the card or empty `state/`.

## Limitations
No audio, no PTZ, no fisheye correction. "Motion-based" rotation is time-based. Firmware updates sent by Protect are refused.
A slot with no stream turns black after 5 to 20 seconds instead of staying frozen.
