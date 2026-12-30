'use strict';
/* Headless logic tests for Pebble & Pressure: node test.cjs */
const G = require('./game/src/game.js');
let failures = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${detail}`); if (!ok) failures++; };
const stoneAt = (team, dx, dy) => { const s = { team, x: G.HOUSE.x + dx, y: G.HOUSE.y + dy, vx: 0, vy: 0, moving: false }; return s; };

// 1. scoring: closest counts, count all nearer than opponent best
let r = G.scoreEnd([stoneAt('you', 10, 0), stoneAt('you', 40, 0), stoneAt('ai', 90, 0), stoneAt('ai', 300, 0)]);
check('scoring counts 2', r.team === 'you' && r.points === 2, `team=${r.team} points=${r.points}`);
r = G.scoreEnd([stoneAt('ai', 5, 0), stoneAt('you', 30, 0), stoneAt('you', 35, 0)]);
check('scoring steals 1', r.team === 'ai' && r.points === 1, `team=${r.team} points=${r.points}`);
r = G.scoreEnd([stoneAt('you', 400, 0)]);
check('blank end', r.team === null && r.points === 0, `team=${r.team}`);

// 2. hammer flips to non-scoring team, stays on blank
check('hammer flips', G.nextHammer('you', 'you') === 'ai' && G.nextHammer('ai', 'you') === 'ai', 'scorer loses hammer');
check('hammer stays blank', G.nextHammer('you', null) === 'you', 'blank keeps hammer');

// 3. sweeping reduces friction AND curl (same delivery, swept vs not)
const ice = G.makeIceMap(G.mulberry32(1), 1); ice.frostPatches = []; ice.wornLanes = []; ice.sweepHeat = [];
const plain = G.simulateShot(ice, 0, G.powerToSpeed(46), 0.8, false);
const swept = G.simulateShot(ice, 0, G.powerToSpeed(46), 0.8, true);
check('sweep extends', swept.rest.x > plain.rest.x + 40, `plain x=${plain.rest.x.toFixed(0)} swept x=${swept.rest.x.toFixed(0)}`);
check('sweep straightens', Math.abs(swept.rest.y - G.HACK.y) < Math.abs(plain.rest.y - G.HACK.y),
  `plain dy=${(plain.rest.y - G.HACK.y).toFixed(0)} swept dy=${(swept.rest.y - G.HACK.y).toFixed(0)}`);

// 4. frost increases curl + friction vs worn lane
const frostIce = { frostPatches: [{ x: 500, y: 398, rx: 400, ry: 300, strength: 1.1 }], wornLanes: [], sweepHeat: [] };
const wornIce = { frostPatches: [], wornLanes: [{ y: 398, halfWidth: 200, strength: 1 }], sweepHeat: [] };
check('frost curl > worn curl', G.curlCoefficient(frostIce, 500, 398) > G.curlCoefficient(wornIce, 500, 398) * 2,
  `frost=${G.curlCoefficient(frostIce, 500, 398).toFixed(2)} worn=${G.curlCoefficient(wornIce, 500, 398).toFixed(2)}`);
const frostShot = G.simulateShot(frostIce, 0, G.powerToSpeed(46), 0.8, false);
const wornShot = G.simulateShot(wornIce, 0, G.powerToSpeed(46), 0.8, false);
check('frost shot stops far shorter than worn', frostShot.rest.x < wornShot.rest.x - 200,
  `frost rest=(${frostShot.rest.x.toFixed(0)},${frostShot.rest.y.toFixed(0)}) worn rest=(${wornShot.rest.x.toFixed(0)},${wornShot.rest.y.toFixed(0)})`);

// 5. draw weight reaches the house on neutral ice
check('draw reaches house', Math.hypot(plain.rest.x - G.HOUSE.x, plain.rest.y - G.HOUSE.y) < 190,
  `rest=(${plain.rest.x.toFixed(0)},${plain.rest.y.toFixed(0)}) house=(${G.HOUSE.x},${G.HOUSE.y})`);

// 6. AI completes ends; full 4-end match completes (both sides AI-driven)
function playMatch(seed) {
  const st = G.newMatch(seed);
  let guard = 0;
  while (st.end <= 4 && guard++ < 40) {
    while (!(st.thrown.you >= 4 && st.thrown.ai >= 4)) {
      const team = st.turn;
      const dec = team === 'ai' ? G.aiSkipDecision(st)
        : { type: 'draw', target: { x: G.HOUSE.x - 10, y: G.HOUSE.y + (st.rng() * 60 - 30) } };
      const d = G.aiDelivery(st, dec);
      G.deliver(st, team, d.angle, d.speed, d.spin);
      let steps = 0;
      while (st.stones.some((s) => s.moving) && steps++ < 60 * 30) {
        for (const s of st.stones) if (s.moving) G.stepStone(s, st.iceMap, 1 / 60, false);
        G.collideStones(st.stones);
      }
      G.advanceAfterSlide(st);
      if (st.phase === 'endComplete') break;
    }
    if (st.end >= 4) break;
    st.end++; G.startEnd(st);
  }
  return st;
}
const m = playMatch(42);
check('match completes 4 ends', m.end === 4 && m.phase === 'endComplete', `end=${m.end} score you=${m.score.you} ai=${m.score.ai} hammer=${m.hammerTeam}`);
const m2 = playMatch(7);
check('second seed completes', m2.phase === 'endComplete', `score you=${m2.score.you} ai=${m2.score.ai}`);

console.log(failures ? `\n${failures} FAILURES` : '\nALL TESTS PASS');
process.exit(failures ? 1 : 0);
