# Broadside

A 3D naval battle for the browser, fought beyond the horizon. You see your own fleet riding the swell at dusk; the enemy is out of sight, and your radar scope is the only thing that tells you whether a salvo landed.

**[Play it now](https://whittford-inc.github.io/broadside/)** · no install, no account

![A fleet at dusk with the radar scope on the right](docs/battle.jpg)

## How it plays

- **Fire by radar.** Pick any square on the scope. A blip means a hit; nothing means open water. Marks fade as they age, because ships move.
- **Health.** Each ship's health equals its length. A ship left alone for 3 of its owner's turns starts repairing one point per turn.
- **Manoeuvre.** Instead of firing, move one ship up to 3 squares (and turn it). It uses your turn.
- **Air strikes.** Two per game. Bombs fall only on the square you choose and do double damage.
- **Radar scan.** Miss 5 times in a row and one occupied enemy square is revealed.
- **Sinking.** A ship at zero health breaks in two at the hit, burns and goes down. Submarines fire torpedoes; you see their wakes.

Solo play has three computer opponents (Ensign, Captain, Admiral) that hunt by contact, chase ships that slip away and manoeuvre under fire.

## Online: 2 to 4 captains

One player hosts and shares the 4-letter room code or invite link; up to three more join. Everyone places a fleet and presses Ready, then the host starts.

- **Turns** go round the table, one captain at a time.
- **Free-for-all:** on your turn, pick which opponent's waters to fire into using the tabs above the radar. A captain whose fleet is sunk is out; the last fleet afloat wins.
- **Teams:** the host can switch to teams (seats 1 and 3 against seats 2 and 4). You cannot fire on an ally, the sides alternate turns, and a side wins when every opposing fleet is gone.
- Results of every shot are public, so hits by other captains also appear on your radar.
- A captain who loses contact for 30 seconds is removed by the host so the game can continue.

## Devices

Phones (portrait and landscape), laptops and TVs. Mouse, touch and keyboard all work; the radar and fleet grids are focusable, so arrow keys and Enter are enough on a TV remote or keyboard.

## The fleet and the sea

- **Ships to scale.** All five hulls are built to the length, beam and draught of a real class on one scale (one board square is 57.4 m): Essex-class carrier, Nagato-class battleship, Atlanta-class cruiser, I-400-class submarine, Fletcher-class destroyer.
- **Sea.** A geometry-clipmap mesh that stays fine under the camera, swell plus crossing wind chop, ripples that turn into rough, blurred reflections with distance, foam on the crests.
- **Sky and light.** Rayleigh and Mie scattering sky, image-based lighting taken from that sky, and crepuscular rays from the sun.
- **Camera.** Level with the horizon during play; low off the flagship's bow on the title screen.

## Photo mode

Press **Photo** (or `P`) to hide the interface and orbit the camera freely. **Next ship** moves the camera along your fleet. **Save image** renders a PNG at up to 4K wide.

## How online play works

All players connect to free public MQTT brokers over WebSocket and meet on a topic named after the room code (`net.js`). Each fleet stays on its owner's device. An attack is sent to its target, who publishes one numbered result record; every device applies the records in order, so all of them agree on whose turn it is. There is no server to run. The brokers are public, so treat room codes as casual, not private.

## Code

Plain JavaScript modules and WebGL, with no framework, build step or server.

- `main.js` rules, battle flow, scene, effects, HUD, online protocol
- `ships.js` warships built in code: lofted hulls, turrets, masts, rails, painted textures
- `ocean.js` the sea: three.js Water (MIT) extended with rolling swell and crest foam
- `net.js` dependency-free MQTT relay client
- `classic.html` the original lightweight 2D game
- `vendor/` three.js (MIT)

## Run it locally

```sh
git clone https://github.com/Whittford-inc/broadside.git
cd broadside
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Credits

Built with [three.js](https://threejs.org), used under the MIT license ([vendor/THREE-LICENSE](vendor/THREE-LICENSE)).
