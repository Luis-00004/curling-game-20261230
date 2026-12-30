# Pebble & Pressure — a curling duel on living ice

[![make.fun bounty](https://make.fun/badge/best-curling-game-20261228-2125.svg)](https://make.fun/bounties/best-curling-game-20261228-2125?utm_source=github&utm_medium=badge&utm_campaign=curling-game-20261230)
[![make.fun rank](https://make.fun/badge/best-curling-game-20261228-2125/Luis-00004/curling-game-20261230/rank.svg)](https://make.fun/bounties/best-curling-game-20261228-2125?utm_source=github&utm_medium=badge&utm_campaign=curling-game-20261230)
[![make.fun reward](https://make.fun/badge/best-curling-game-20261228-2125/Luis-00004/curling-game-20261230/reward.svg)](https://make.fun/bounties/best-curling-game-20261228-2125?utm_source=github&utm_medium=badge&utm_campaign=curling-game-20261230)


An entry for the make.fun bounty [Make the best curling game](https://make.fun/bounty/best-curling-game-20261228-2125).

A full 4-end curling match against an AI skip, played on a **dynamic ice map**:
frost patches slow stones and amplify curl, worn pebbled lanes run fast and
straight, and sweeping melts a temporary heat lane that later stones can ride.
The ice is re-laid every end, so no two ends read the same.

## Play

Open `game/index.html` in a desktop browser — fully offline, no build step,
works from `file://`. Or serve it: `node serve.ts` is not required; any static
server works.

- **Mouse** aims · **hold mouse** to charge power · **release** to deliver
  (keyboard alternative: W/S power, Enter to throw)
- **A / D** set curl (spin) — stones break late as they slow
- **1** Draw · **2** Guard · **3** Takeout · **4** Freeze (white tick = sweet-spot power)
- While your stone slides, **hold SPACE or mouse to sweep**: sweeping cuts
  friction *and* curl, so the stone runs straighter and longer — and the melted
  lane lingers for the next stone
- **H** help overlay · **R** restart match

The dotted red guide predicts the resting spot; the orange guide shows where
the same stone ends up if swept the whole way.

## Rules implemented

4 ends × 4 stones per team, alternating delivery, hammer (last stone) passes
to the team that did not score and stays on a blank end, real scoring (closest
stone counts, every stone nearer than the opponent's best), hog-line and
back-line removal, elastic stone collisions, extra end if tied. The AI skip
calls takeouts on your shot rock, guards when ahead, freezes when behind, and
draws otherwise — with human-ish weight and line error.

## Develop / verify

- `node test.cjs` — headless logic tests (scoring, hammer, sweep physics,
  frost vs worn ice, full-match simulation)
- `mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts` — build the dossier
- `game/index.html?seed=7` deterministic match; `?shot=start|play|end&seed=1`
  frozen screenshot states

MIT licensed. Original code; `vendor/makefun-game.ts` is the make.fun kit library.
