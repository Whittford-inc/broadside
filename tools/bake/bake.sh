#!/bin/sh
# Rebuilds everything in assets/ from source. Needs gcc, node, and python3 with numpy, scipy, opencv-python and pillow.
#   ./bake.sh          everything (about 25 minutes on two cores)
#   ./bake.sh ships    only the ship shading; run this after any change to ships.js or yard.js
# The ships drawn on the interface come from plans.py, which needs playwright and a web server at the repository root.
set -e
here=$(cd "$(dirname "$0")" && pwd); mkdir -p "$here/out"; cd "$here/out"
for p in clouds cliffs fluid ao; do gcc -O3 -march=native -ffast-math -fopenmp -I"$here" "$here/$p.c" -o $p -lm; done
if [ "$1" != ships ]; then
  ./clouds 6144 1152 2 sky_full.raw; for k in 0 1 2; do ./cliffs $k coast$k.raw; done; python3 "$here/foam.py"; python3 "$here/encode.py" sky coast foam
  ./fluid 0 fx0.raw 64 256; ./fluid 1 fx1.raw 64 256; ./fluid 2 fx2.raw 64 128; ./fluid 3 fx3.raw 32 192; ./fluid 4 fx4.raw 64 128; python3 "$here/packfx.py"
  python3 "$here/surfaces.py"; python3 "$here/chart.py"
fi
node "$here/hulls.mjs" .
for d in 2 1; do for s in carrier dreadnought cruiser submarine destroyer; do ./ao hull_${d}_$s.raw shade_${d}_$s.u8; done; done
python3 "$here/shade.py"
