# rpi-viewport

Makes a Raspberry Pi 4 pass for a UniFi Protect Viewport: it shows up in Protect, displays the Live View assigned to it and follows changes.
An independent, unofficial client, written from an analysis of the Viewport 1.4.39 protocol. It contains no Ubiquiti code.

**Status: prototype.** Tested end to end against a simulated console (`test/fake-console.js`), not yet against a real console nor on a real Pi.

## Ready-to-boot SD card
On a Linux PC (about 6 GB free):

    tar xzf rpi-viewport.tar.gz && cd rpi-viewport
    sudo ./make-image.sh

The script downloads Raspberry Pi OS Lite 64-bit, verifies its SHA-256 sum and produces `rpi-viewport.img`, to be written with Raspberry Pi Imager ("Use custom", **without** customisation) or `dd`.
On first boot, the Pi must be on **Ethernet with Internet access**, on the **same network (VLAN) as the console** (see *Console on another network* otherwise). It installs its packages in a few minutes, then displays "waiting for adoption".
In Protect, open Devices, click **Adopt**, then assign a Live View. No connection to the Pi is needed.

## Installing on an existing Pi
Raspberry Pi OS **Lite 64-bit**, HDMI display at 1080p preferably.

    sudo ./install.sh
    journalctl -u rpi-viewport -f

If the device does not show up under Devices, adopt it from the Pi: see below.

## Console on another network
Protect finds devices by sending a probe to the multicast group `233.89.188.1:10001`. Routers do not forward it, so a Pi on another VLAN or subnet never appears under Devices, **however open the firewall is** — this is a routing limit, not a filtering one. Only the probe is lost: the Pi answers by unicast, and every later connection is outgoing from it.

So adopt it from the Pi instead:

    sudo viewport-adopt

It stops the service, asks for the console's IP address, then for a **local** administrator account without two-factor authentication — Ubiquiti SSO accounts are refused — and restarts the service. The password is not stored.

The console must be reachable by IP, through routing or a VPN. Its local services on 7442 and 7446 are not exposed by the Ubiquiti cloud, so remote access through `unifi.ui.com` is not a usable path.

The address you type is recorded in `state/device.json`. If the console later changes address, empty `state/` and adopt again.

## Ports
| Direction | Port | When |
|---|---|---|
| Pi → console | TCP 7442 | control, permanent |
| Pi → console | TCP 7446 | video streams |
| Pi → console | TCP 443 | `viewport-adopt` only |
| console → Pi | UDP 10001 | discovery, **same LAN only** |
| console → Pi | TCP 8080 | adoption from Protect, **same LAN only**, closed once adopted |

Nothing has to reach the Pi when it is adopted from the Pi itself.

## Settings (`/opt/rpi-viewport/config.json`)
| Key | Purpose |
|---|---|
| `maxHeight` | Maximum height of the requested streams. 1080 on a Pi 4: its H.264 decoder goes no higher. |
| `hwdec` | mpv decoder per codec. `no` forces software decoding. mpv falls back to software on its own if the decoder fails. Prefer `v4l2m2m` over `v4l2m2m-copy`: the `-copy` variant reads every frame back into system memory, which cost 31% of a core per tile on a Pi 4 against 10% without. |
| `screen` | `[width, height]` if detection fails. |
| `maxLagBytes` | How much undecoded video may queue up for one player before frames are dropped, 256 KiB by default. This is latency, not a buffer: the tile is always that far behind the camera. Divide by the stream's bitrate to read it in seconds — 256 KiB is about 8 s at 260 kbit/s, 1 s at 2 Mbit/s. |
| `ports` | Overrides `{ "api": 443, "control": 7442, "discovery": 10001, "adopt": 8080 }`, for a console behind port translation. |
| `console` | Console address used by `viewport-adopt`, instead of being prompted for it. |
| `debug` | Logs the console's messages and writes `/tmp/viewport-mpv-N.log`. Contains data from your installation: read it again before sharing it. |

## Keeping up with the streams
On a Raspberry Pi 4 the limit is not decoding, it is drawing: each tile is a separate mpv window, and the GPU has to scale and present all of them. Measured on a Pi 4B, four windows of 960x540, hardware decoding on throughout:

| Setup | Throughput | Against real time |
|---|---|---|
| Decoding alone, no window | 137 fps | ×5.5 |
| One window | 52 fps | ×2.1 |
| Four windows, 720p sources, `--vo=gpu` | 13 fps | **×0.54** |
| Four windows, 720p sources, `--vo=gpu-next` | 27 fps | ×1.08 |
| Four windows, 360p sources, `--vo=gpu-next` | 39 fps | ×1.56 |

Below ×1 the tiles fall behind for good, so `--vo=gpu-next` is in the sample config. Two settings that look like they should help do not: `--opengl-swapinterval=0` changes nothing, and `--scale=nearest` is four times **slower** than bilinear.

If the tiles still lag, lower `maxHeight` so that smaller camera channels are requested: 720 or 480 for a wall of four tiles. Fewer pixels to draw is the one lever that always works.

## Troubleshooting
- **First boot**: `journalctl -u viewport-firstboot -f`.
- **Check hardware decoding**: `debug: true`, reboot, then `grep -i "hardware decoding" /tmp/viewport-mpv-*.log` (the service does not isolate /tmp).
- **"the certificate changed"**: normal after the console or its certificate has been replaced. Delete `state/pins.json`.
- **The tiles run several seconds behind**: the GPU cannot draw them fast enough. `journalctl -u rpi-viewport` shows `player behind, skipping to the next keyframe`. See *Keeping up with the streams*; lowering `maxLagBytes` bounds the delay but drops more frames, it does not make the Pi faster.
- **Adopted, but the tiles stay black**: `journalctl -u rpi-viewport` names the address each tile failed to reach. With a console on another network, check it is the address you adopted with: the console may hand out a stream URL carrying an address of its own.
- **Device removed from Protect**: it goes back to waiting for adoption on its own, either immediately or after about ten minutes of refusals.
- **The console changed IP address**: removing the device from Protect is not enough, you have to rewrite the card or empty `state/`.

## Limitations
No audio, no PTZ, no fisheye correction. "Motion-based" rotation is time-based. Firmware updates sent by Protect are refused.
A slot with no stream turns black after 5 to 20 seconds instead of staying frozen.
