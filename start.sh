#!/bin/sh
# Started by xinit: no screen blanking, then the client.
xset s off -dpms s noblank
exec node "$(dirname "$0")/viewport.js" run
