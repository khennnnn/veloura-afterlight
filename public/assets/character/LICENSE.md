# Character asset provenance & licence

`minh.glb` (male), `vy.glb` (female) and their `-lod.glb` variants are
original hero characters for VELOURA: AFTERLIGHT, rebuilt locally on
2026-12-18 with the hero pipeline in `tools/character/` (see its
README for the full process and the Blender Studio Human Base Meshes
CC0 evaluation — inspected as a sculpt base, not shipped, because it
has no rig/clothes/hair/textures).

Base generation: Ara 3D Gen CLI 0.30.0 (`npx ara3d@0.30.0 export`,
detail `medium`) from MakeHuman CC0 data. Exact generator inputs are
in `minh.recipe.json` / `vy.recipe.json`. Minh: `short02` hair,
`male_casualsuit01` button shirt + jeans (split Shirt/Pants at the
waistline during processing) + oxfords. Vy: `toigo_curled_under_bob` hair (no
fringe), `eyelashes01`, light nude makeup, silk blouse + trousers +
heels. Face recipes use near-neutral attractiveness (0.58), fuller
cheeks/face fat and near-stock lip volume for mature Vietnamese
adults.

Sculpt bake + hair authoring: Blender 4.5.0 headless
(`tools/character/blender_hero.py`) — symmetric cheek/jaw/chin/lip/
nose/forehead displacement fields applied to the basis mesh and every
shape key; the stock MakeHuman hair shell is deleted and replaced
with original layered alpha-strand hair cards authored on guide
curves over a fitted scalp ellipsoid (sleek pulled-back ponytail
for Vy (iteration 4, 2026-12-19; tail weighted Head/Neck/Spine2,
hidden for the bun style), short fade + textured sweep for Minh) using an original procedural strand
alpha texture generated in-script — no third-party hair asset.
Garment/proportion shaping (slimmed trousers/jeans, blouse over
waistband) and shoe slimming included. Rig, weights, clips and body
UVs unchanged.

GLB processing: glTF-Transform (`tools/character/process-glb.mjs`) —
phone prop primitives removed; materials renamed to the runtime
contract (Shirt/Pants/Blouse/Shoes, accent hardware keeps its own
material); garment/shoe textures neutralised to light grayscale
shading so appearance colours tint them; hair strand contrast lifted with dark
base-colour factor restored, alpha cutoff 0.3; morph targets trimmed to the 20 facial shapes on
body primitives (visemes dropped) with resting weights blink 0.05 /
smile 0.10 / press 0.05; animation resample, dedup/prune/sparse,
textures WebP ≤1024 (LOD ≤512, simplify ratio 0.42), meshopt
compression.

Clips baked in: idle, crouch, walk, run, jump_air, fall, wave,
sit_idle, drive_sports_car, sit_sports_car_passenger,
ride_motorcycle, swim_freestyle, phone_call, carry_walk,
dance_groove, take_picture, ladder_up, cheer, look_around,
talk_gestures.

SHA-256 of shipped files:
- minh.glb `b2f9b1fbf553995bb18d5ea78c3f72e806c2919a4d5b58eb23cfc26f1afe62b9`
- minh-lod.glb `e337d3349e6015c5189a1bfb1318e8c49011965d6c6ea8af214bc11336faf56a`
- vy.glb `7985c44f1a4e90435a753969667068ebe3f0114ffc6bc6ed9395da424a17bc63`
- vy-lod.glb `83a9a549efa63729a7b6c88fce376f23e8d2f3acac7f2e800c1a8f284cdaca08`

## Licences

- Ara 3D Gen tool code: MIT. Official docs state: "The tool is MIT. The
  characters it makes are built from CC0 MakeHuman data and the animations
  come from the CMU Graphics Lab Motion Capture Database, so you can use
  them in commercial projects." — https://www.ara3dgen.com/docs/cli/
- Character mesh/skin/hair/clothes data: MakeHuman core assets, CC0 1.0
  (public domain), no attribution required. MakeHuman Community licence
  page: "All core assets are shared under Creative Commons, CC0." —
  https://static.makehumancommunity.org/about/license.html
  The licence file inside Ara's own ZIP export says the same: "Character
  assets derive from MakeHuman (makehumancommunity.org), released as CC0 1.0
  (public domain) by Data Collection AB, Joel Palmius and Jonas Hauquier.
  Free for commercial and non-commercial use, no attribution required."
- Animation clips: retargeted from the CMU Graphics Lab Motion Capture
  Database (mocap.cs.cmu.edu, NSF EIA-0196217). CMU terms: free for all
  uses; may be included in commercially-sold products, but the motion data
  itself may not be resold on its own. Credit requested by CMU: "The data
  used in this project was obtained from mocap.cs.cmu.edu. The database was
  created with funding from NSF EIA-0196217." — https://mocap.cs.cmu.edu/
- Blender Studio Human Base Meshes v1.4.1 (CC0) were downloaded and
  evaluated during the rebuild but no part of them is shipped in these
  GLBs.

No other third-party character assets are used. The procedural fallback body
in `src/entities/character.ts` is original project code.
