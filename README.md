# rpi-viewport

Fait passer un Raspberry Pi 4 pour un UniFi Protect Viewport : il apparaît dans Protect, affiche la Live View qu'on lui assigne et suit les changements.
Client indépendant, non officiel, écrit d'après l'analyse du protocole du Viewport 1.4.39. Il ne contient pas de code Ubiquiti.

**État : prototype.** Testé de bout en bout contre une console simulée (`test/fake-console.js`), pas encore contre une vraie console ni sur un vrai Pi.

## Carte SD prête à démarrer
Sur un PC Linux (environ 6 Go libres) :

    tar xzf rpi-viewport.tar.gz && cd rpi-viewport
    sudo ./make-image.sh

Le script télécharge Raspberry Pi OS Lite 64 bits, vérifie sa somme SHA-256 et produit `rpi-viewport.img`, à écrire avec Raspberry Pi Imager (« Use custom », **sans** personnalisation) ou `dd`.
Au premier démarrage, le Pi doit être en **Ethernet avec accès à Internet**, sur le **même réseau (VLAN) que la console**. Il installe ses paquets en quelques minutes, puis affiche « en attente d'adoption ».
Dans Protect, ouvrir Devices, cliquer sur **Adopt**, puis assigner une Live View. Aucune connexion au Pi n'est nécessaire.

## Installation sur un Pi existant
Raspberry Pi OS **Lite 64 bits**, écran HDMI en 1080p de préférence.

    sudo ./install.sh
    journalctl -u rpi-viewport -f

Si l'appareil n'apparaît pas dans Protect (autre VLAN par exemple), `viewport-adopt` fait l'adoption depuis le Pi avec un compte **local** administrateur, sans double authentification. Le compte n'est pas enregistré.
Ports à ouvrir du Pi vers la console : TCP 7442 (contrôle), 7446 (vidéo), 443 (`viewport-adopt` seulement). De la console vers le Pi : UDP 10001 (découverte) et TCP 8080 (adoption, fermé ensuite).

## Réglages (`/opt/rpi-viewport/config.json`)
| Clé | Rôle |
|---|---|
| `maxHeight` | Hauteur maximale des flux demandés. 1080 sur Pi 4 : son décodeur H.264 ne va pas au-delà. |
| `hwdec` | Décodeur mpv par codec. `no` force le logiciel. mpv repasse seul en logiciel si le décodeur échoue. |
| `screen` | `[largeur, hauteur]` si la détection échoue. |
| `debug` | Journalise les messages de la console et écrit `/tmp/viewport-mpv-N.log`. Contient des données de votre installation : à relire avant de partager. |

## Dépannage
- **Premier démarrage** : `journalctl -u viewport-firstboot -f`.
- **Vérifier le décodage matériel** : `debug: true`, redémarrer, puis `grep -i "hardware decoding" /tmp/viewport-mpv-*.log` (le service n'isole pas /tmp).
- **« le certificat a changé »** : normal après le remplacement de la console ou de son certificat. Supprimer `state/pins.json`.
- **Appareil supprimé de Protect** : il revient tout seul en attente d'adoption, immédiatement ou après une dizaine de minutes de refus.
- **La console a changé d'adresse IP** : supprimer l'appareil de Protect ne suffit pas, il faut réécrire la carte ou vider `state/`.

## Limites
Pas de son, de PTZ ni de correction fisheye. La rotation « par mouvement » se fait au temps. Les mises à jour de firmware envoyées par Protect sont refusées.
Un emplacement sans flux devient noir après 5 à 20 secondes au lieu de rester figé.
