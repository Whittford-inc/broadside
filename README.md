# Broadside

A 3D naval battle for the browser. Place your fleet, trade fire across open sea at dusk, and sink all five enemy ships before yours go down.

**Play:** https://whittford-inc.github.io/broadside/

## Features

- Real-time 3D scene: reflective ocean, sunset sky with drifting cloud layers, hazy islands, modelled warships with sun shadows, shells in flight, splashes, fire, smoke and sinking wrecks
- Solo play against three computer opponents: Ensign (random), Captain (hunt and target), Admiral (probability-density targeting)
- Online play against a friend: host a game, share the 4-letter room code or invite link, and the other player joins from any device
- Two rule sets: Classic (one shot per turn) and Salvo (one shot per ship you still have afloat)
- Works with mouse, touch (tap to aim, tap again to fire) and keyboard (the corner grids are focusable; arrow keys move, Enter fires)
- Synthesized sound, no audio files
- No build step. `classic.html` is the original lightweight 2D version

## How online play works

Both players connect to free public MQTT brokers over WebSocket and meet on a topic named after the room code (`net.js`). Each player's fleet stays on their own device; a shot is sent to the opponent, who replies with miss, hit or sunk. There is no server to run. Because the brokers are public, treat room codes as casual, not private.

## Run locally

Serve the folder over HTTP (ES modules do not load from `file://`):

    python3 -m http.server 8000

## Credits

Rendering uses [three.js](https://threejs.org) (MIT), vendored in `vendor/`. `vendor/Water.js` has one small change to base reflectance.
