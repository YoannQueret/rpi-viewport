#!/bin/sh
# Lancé par xinit : pas de veille écran, puis le client.
xset s off -dpms s noblank
exec node "$(dirname "$0")/viewport.js" run
