// Pebble & Pressure — a curling duel on living ice (Node 22, standard library only).
// The game is this directory's game/ folder: plain static files a desktop browser
// loads offline (game/index.html + one classic script, no library, no network,
// file:// works). This program copies game/ and screenshots/ beside this file to
// /output and writes /output/dossier.json with the vendored make.fun library.
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// The game itself: a full 4-end curling match against an AI skip on a DYNAMIC ICE
// MAP — frost patches that slow stones and amplify curl, worn lanes that run fast
// and straight, and sweep heat that melts temporary lanes later stones can ride.
// Sweeping genuinely changes physics (less friction AND less curl). Four shot
// types (Draw / Guard / Takeout / Freeze), real scoring, hammer passing, extra
// end on a tie. Keyboard + mouse; deterministic ?seed= and ?shot= states.

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
if (existsSync(join(here, 'screenshots'))) {
  cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });
}

const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
  console.log('dossier.json written to', out);
} catch (err) {
  if (err instanceof DossierError) console.error('dossier refused:', err.message);
  else throw err;
  process.exitCode = 1;
}
