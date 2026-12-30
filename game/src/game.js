'use strict';
/* Pebble & Pressure — a curling duel on living ice.
   Original engine: dynamic ice map (frost patches + worn lanes + sweep heat),
   shot types, AI skip, full 4-end match with hammer and real curling scoring.
   Classic script (no modules) so file:// works offline with zero network. */

// ---------- deterministic RNG ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- sheet geometry (canvas pixels, top-down) ----------
const SHEET = { x: 36, y: 86, w: 908, h: 624 };          // ice rectangle
const HOUSE = { x: 792, y: 398, r: 152 };                 // button + rings
const HACK = { x: 118, y: 398 };                          // delivery point
const HOG_X = 452;                                        // far hog line
const BACK_X = 952;                                       // back line
const STONE_R = 17;
const BASE_FRICTION = 52;                                 // px/s^2 on neutral ice
const BASE_CURL = 17;                                     // lateral accel scale

const SHOT_TYPES = {
  draw:    { label: 'Draw',    key: '1', power: 46, blurb: 'Soft weight, curls into the house' },
  guard:   { label: 'Guard',   key: '2', power: 34, blurb: 'Stops short, shields your shot rock' },
  takeout: { label: 'Takeout', key: '3', power: 82, blurb: 'Heavy weight, blasts a stone out' },
  freeze:  { label: 'Freeze',  key: '4', power: 50, blurb: 'Draw weight, parks touching a stone' },
};
const powerToSpeed = (p) => 118 + p * 3.15;               // 0..100 -> 118..433 px/s; Draw (46) rests at the house

// ---------- dynamic ice map ----------
/* The sheet is alive: frost patches (slow, grabby, extra curl) and worn
   pebbled lanes (fast, slick, less curl) are re-laid every end, and sweeping
   lays down sweepHeat that melts a temporary fast lane later stones can ride. */
function makeIceMap(rng, endNumber) {
  const frostPatches = [];
  const patchCount = 3 + (endNumber % 2);
  for (let i = 0; i < patchCount; i++) {
    frostPatches.push({
      x: 330 + rng() * 520, y: 170 + rng() * 460,
      rx: 62 + rng() * 74, ry: 40 + rng() * 52,
      strength: 0.7 + rng() * 0.6,
    });
  }
  const wornLanes = [];
  for (let i = 0; i < 2; i++) {
    wornLanes.push({ y: 210 + rng() * 380, halfWidth: 34 + rng() * 30, strength: 0.6 + rng() * 0.5 });
  }
  return { frostPatches, wornLanes, sweepHeat: [] };      // sweepHeat: {x,y,heat}
}

function iceAt(iceMap, x, y) {
  let friction = 1, curl = 1, kind = 'neutral';
  for (const p of iceMap.frostPatches) {
    const d = ((x - p.x) / p.rx) ** 2 + ((y - p.y) / p.ry) ** 2;
    if (d < 1) { const s = (1 - d) * p.strength; friction += 0.85 * s; curl += 1.15 * s; kind = 'frost'; }
  }
  for (const lane of iceMap.wornLanes) {
    const d = Math.abs(y - lane.y) / lane.halfWidth;
    if (d < 1) { const s = (1 - d) * lane.strength; friction -= 0.34 * s; curl -= 0.62 * s; if (kind === 'neutral') kind = 'worn'; }
  }
  let heat = 0;
  for (const h of iceMap.sweepHeat) {
    const d2 = (x - h.x) ** 2 + (y - h.y) ** 2;
    if (d2 < 46 * 46) heat = Math.max(heat, h.heat * (1 - Math.sqrt(d2) / 46));
  }
  if (heat > 0.05) { friction -= 0.42 * heat; curl -= 0.55 * heat; if (kind === 'neutral') kind = 'swept'; }
  return { friction: Math.max(0.32, friction), curl: Math.max(0.12, curl), kind, heat };
}
const curlCoefficient = (iceMap, x, y) => iceAt(iceMap, x, y).curl;

// ---------- stone physics ----------
function makeStone(team, x, y) {
  return { team, x, y, vx: 0, vy: 0, spin: 0, moving: false, counted: false, id: Math.random() };
}
function stepStone(stone, iceMap, dt, sweeping) {
  const speed = Math.hypot(stone.vx, stone.vy);
  if (speed < 5) { stone.vx = stone.vy = 0; stone.moving = false; return; }
  const ice = iceAt(iceMap, stone.x, stone.y);
  let friction = BASE_FRICTION * ice.friction;
  let curl = BASE_CURL * ice.curl;
  if (sweeping) { friction *= 0.68; curl *= 0.38; }       // sweeping: faster AND straighter
  const ux = stone.vx / speed, uy = stone.vy / speed;
  // curl bites harder as the stone slows — the classic late break
  const lateBreak = 130 / (speed + 55);
  const ax = -friction * ux + (-uy) * stone.spin * curl * lateBreak;
  const ay = -friction * uy + (ux) * stone.spin * curl * lateBreak;
  stone.vx += ax * dt; stone.vy += ay * dt;
  stone.x += stone.vx * dt; stone.y += stone.vy * dt;
  stone.iceKind = ice.kind;
}
function collideStones(stones) {
  for (let i = 0; i < stones.length; i++) for (let j = i + 1; j < stones.length; j++) {
    const a = stones[i], b = stones[j];
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), min = STONE_R * 2;
    if (d === 0 || d >= min) continue;
    const nx = dx / d, ny = dy / d, overlap = (min - d) / 2;
    a.x -= nx * overlap; a.y -= ny * overlap; b.x += nx * overlap; b.y += ny * overlap;
    const rel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
    if (rel <= 0) continue;
    const impulse = rel * 0.94;                            // near-elastic, equal mass
    a.vx -= impulse * nx; a.vy -= impulse * ny;
    b.vx += impulse * nx; b.vy += impulse * ny;
    a.moving = b.moving = true;
  }
}
function pruneStones(stones) {
  return stones.filter((s) =>
    s.x > SHEET.x - 10 && s.x < BACK_X + 6 &&
    s.y > SHEET.y + 4 && s.y < SHEET.y + SHEET.h - 4 &&
    !(s.x < HOG_X - 6 && !s.moving));                      // hogged: never crossed
}

// ---------- scoring & hammer ----------
function scoreEnd(stones) {
  const inHouse = stones
    .map((s) => ({ s, d: Math.hypot(s.x - HOUSE.x, s.y - HOUSE.y) }))
    .filter((e) => e.d <= HOUSE.r + STONE_R * 0.4)
    .sort((a, b) => a.d - b.d);
  if (!inHouse.length) return { team: null, points: 0, counting: [] };
  const winner = inHouse[0].s.team;
  const oppBest = (inHouse.find((e) => e.s.team !== winner) || { d: Infinity }).d;
  const counting = inHouse.filter((e) => e.s.team === winner && e.d < oppBest);
  return { team: winner, points: counting.length, counting: counting.map((e) => e.s) };
}
function nextHammer(hammerTeam, scoredTeam) {
  if (!scoredTeam) return hammerTeam;                      // blank end: hammer stays
  return scoredTeam === 'you' ? 'ai' : 'you';              // scored -> other team gets hammer
}

// ---------- AI skip ----------
function aiSkipDecision(state) {
  const mine = state.stones.filter((s) => s.team === 'ai');
  const theirs = state.stones.filter((s) => s.team === 'you');
  const shot = scoreEnd(state.stones);
  const playerShotRock = shot.team === 'you' ? shot.counting[0] : null;
  const aiAheadInEnd = shot.team === 'ai';
  if (playerShotRock && state.thrown.ai >= 1)
    return { type: 'takeout', target: playerShotRock, reason: 'AI skip calls the takeout on your shot rock' };
  if (aiAheadInEnd && mine.length)
    return { type: 'guard', target: { x: HOUSE.x - 235, y: HOUSE.y + (mine[0].y > HOUSE.y ? 46 : -46) }, reason: 'AI skip guards its shot rock' };
  if (theirs.length && !aiAheadInEnd)
    return { type: 'freeze', target: theirs[0], reason: 'AI skip freezes onto your stone' };
  return { type: 'draw', target: { x: HOUSE.x - 18, y: HOUSE.y + (state.rng() * 70 - 35) }, reason: 'AI skip draws to the button' };
}
function aiDelivery(state, decision) {
  const t = decision.target;
  const angle = Math.atan2(t.y - HACK.y, t.x - HACK.x) + (state.rng() - 0.5) * 0.022;
  const dist = Math.hypot(t.x - HACK.x, t.y - HACK.y);
  let speed = Math.sqrt(2 * BASE_FRICTION * dist) * 1.02;
  if (decision.type === 'takeout') speed = Math.max(speed * 1.55, 400);
  if (decision.type === 'guard') speed *= 0.94;
  speed *= 1 + (state.rng() - 0.5) * 0.055;                // human-ish weight error
  const spin = (t.y >= HACK.y ? 1 : -1) * (0.45 + state.rng() * 0.4);
  return { angle, speed, spin };
}

// ---------- match state ----------
const STONES_PER_END = 4, ENDS = 4;
function newMatch(seed) {
  const rng = mulberry32(seed);
  const state = {
    seed, rng, end: 1, score: { you: 0, ai: 0 }, hammerTeam: 'you',
    stones: [], thrown: { you: 0, ai: 0 }, turn: 'ai', phase: 'aim',
    shotType: 'draw', aimAngle: 0, spin: 0.65, power: SHOT_TYPES.draw.power,
    charging: false, chargeDir: 1, sweeping: false, aiSweep: false,
    brushTrail: [], commentary: 'Read the ice: frost grabs, worn lanes run. Sweep to straighten!',
    lastResult: null, help: false, winner: null, messageTimer: 0,
  };
  state.iceMap = makeIceMap(rng, 1);
  state.turn = state.hammerTeam === 'you' ? 'ai' : 'you';  // hammer throws last
  return state;
}
function startEnd(state) {
  state.stones = []; state.thrown = { you: 0, ai: 0 }; state.brushTrail = [];
  state.iceMap = makeIceMap(state.rng, state.end);
  state.turn = state.hammerTeam === 'you' ? 'ai' : 'you';
  state.phase = 'aim'; state.lastResult = null;
}
function deliver(state, team, angle, speed, spin) {
  const stone = makeStone(team, HACK.x, HACK.y);
  stone.vx = Math.cos(angle) * speed; stone.vy = Math.sin(angle) * speed;
  stone.spin = spin; stone.moving = true; stone.deliveredBy = team;
  state.stones.push(stone); state.thrown[team]++;
  state.phase = 'sliding'; state.activeStone = stone;
  return stone;
}
function finishEnd(state) {
  const result = scoreEnd(state.stones);
  if (result.team) state.score[result.team] += result.points;
  state.lastResult = result;
  state.hammerTeam = nextHammer(state.hammerTeam, result.team);
  state.phase = 'endComplete';
  state.commentary = result.team
    ? `${result.team === 'you' ? 'You score' : 'AI scores'} ${result.points}! Hammer goes to ${state.hammerTeam === 'you' ? 'you' : 'the AI'} next end.`
    : 'Blank end — hammer stays put.';
  return result;
}
function advanceAfterSlide(state) {
  state.stones = pruneStones(state.stones);
  const done = state.thrown.you >= STONES_PER_END && state.thrown.ai >= STONES_PER_END;
  if (done) return finishEnd(state);
  state.turn = state.turn === 'you' ? 'ai' : 'you';
  if (state.thrown[state.turn] >= STONES_PER_END) state.turn = state.turn === 'you' ? 'ai' : 'you';
  state.phase = 'aim';
  return null;
}
function simulateShot(iceMap, angle, speed, spin, sweeping) {
  const ghost = makeStone('you', HACK.x, HACK.y);
  ghost.vx = Math.cos(angle) * speed; ghost.vy = Math.sin(angle) * speed;
  ghost.spin = spin; ghost.moving = true;
  const path = [];
  for (let i = 0; i < 1400 && ghost.moving; i++) {
    stepStone(ghost, iceMap, 1 / 60, !!sweeping);
    if (i % 7 === 0) path.push({ x: ghost.x, y: ghost.y });
    if (ghost.x > BACK_X + 320) break;
  }
  return { path, rest: { x: ghost.x, y: ghost.y } };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { mulberry32, makeIceMap, iceAt, curlCoefficient, stepStone, collideStones,
    pruneStones, scoreEnd, nextHammer, aiSkipDecision, aiDelivery, newMatch, startEnd,
    deliver, finishEnd, advanceAfterSlide, simulateShot, powerToSpeed, HOUSE, HACK, SHOT_TYPES };
}

// ================= browser game =================
if (typeof document !== 'undefined') {
  const params = new URLSearchParams(location.search);
  const seed = parseInt(params.get('seed') || '7', 10);
  const shotMode = params.get('shot');
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const state = newMatch(seed);
  let aiTimer = 0, endTimer = 0, mouse = { x: HOUSE.x, y: HOUSE.y }, frame = 0;

  // Pre-seeded live mid-end so the first frame is already a real game:
  // both teams in the house, brush trail from the last swept draw, HUD live.
  function seedMidEnd(phaseWanted) {
    state.end = 2; state.score = { you: 2, ai: 1 }; state.hammerTeam = 'you';
    state.iceMap = makeIceMap(mulberry32(seed), 2);
    // guarantee a readable frost patch + worn lane in frame
    state.iceMap.frostPatches[0] = { x: 560, y: 250, rx: 118, ry: 66, strength: 1.05 };
    state.iceMap.frostPatches[1] = { x: 700, y: 560, rx: 96, ry: 58, strength: 0.9 };
    state.iceMap.wornLanes[0] = { y: 430, halfWidth: 46, strength: 0.95 };
    const put = (team, x, y) => { const s = makeStone(team, x, y); state.stones.push(s); return s; };
    put('ai', HOUSE.x - 34, HOUSE.y - 52);                 // AI shot rock (yellow)
    put('you', HOUSE.x + 58, HOUSE.y + 30);                // your counter (red)
    put('you', HOUSE.x - 118, HOUSE.y + 84);
    put('ai', HOUSE.x - 238, HOUSE.y - 18);                // AI guard
    state.thrown = { you: 2, ai: 2 }; state.turn = 'you'; state.phase = 'aim';
    state.aimAngle = -0.075; state.spin = 0.65; state.power = 41; // worn lane runs hot: draw weight is less here
    // brush trail + sweep heat from the previous swept draw
    for (let i = 0; i <= 26; i++) {
      const t = i / 26, x = 300 + t * 470, y = 470 - Math.sin(t * 2.4) * 66 - t * 30;
      state.brushTrail.push({ x, y, a: 0.16 + t * 0.5 });
      if (i % 2 === 0) state.iceMap.sweepHeat.push({ x, y, heat: 0.75 });
    }
    state.commentary = 'Frost patch grabbed that draw — sweep earlier to straighten it!';
    if (phaseWanted === 'play') {
      const s = deliver(state, 'you', -0.045, 300, 0.7);
      s.x = 545; s.y = 318; s.vx = 196; s.vy = 26; state.thrown.you = 3;
      state.sweeping = true; state.phase = 'sliding';
      state.commentary = 'SWEEP! Brushing melts the frost lane — stone runs straighter, longer.';
    }
    if (phaseWanted === 'end') {
      state.stones = state.stones.slice(0, 2);
      put('you', HOUSE.x - 8, HOUSE.y + 66);
      state.thrown = { you: 4, ai: 4 };
      finishEnd(state);
      state.commentary = 'End 2 complete — counting stones ringed in gold.';
    }
  }
  seedMidEnd(shotMode || 'start');

  // ---------- input ----------
  function canvasPos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height };
  }
  canvas.addEventListener('mousemove', (e) => { mouse = canvasPos(e); });
  canvas.addEventListener('mousedown', () => {
    if (state.phase === 'aim' && state.turn === 'you') { state.charging = true; state.power = 8; state.chargeDir = 1; }
    else state.sweeping = true;
  });
  window.addEventListener('mouseup', () => {
    if (state.charging) { state.charging = false; throwPlayerStone(); }
    state.sweeping = false;
  });
  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === ' ') { state.sweeping = true; e.preventDefault(); }
    if (k === 'a' || k === 'arrowleft') state.spin = Math.max(-1, state.spin - 0.15);
    if (k === 'd' || k === 'arrowright') state.spin = Math.min(1, state.spin + 0.15);
    if (k === 'w' || k === 'arrowup') state.power = Math.min(100, state.power + 2);
    if (k === 's' || k === 'arrowdown') state.power = Math.max(5, state.power - 2);
    if (k === 'enter' && state.phase === 'aim' && state.turn === 'you') throwPlayerStone();
    if (k === 'h') state.help = !state.help;
    if (k === 'r') { Object.assign(state, newMatch(seed)); seedMidEnd('start'); }
    for (const [name, def] of Object.entries(SHOT_TYPES))
      if (k === def.key) { state.shotType = name; state.power = def.power; }
  });
  window.addEventListener('keyup', (e) => { if (e.key === ' ') state.sweeping = false; });

  function throwPlayerStone() {
    deliver(state, 'you', state.aimAngle, powerToSpeed(state.power), state.spin);
    state.commentary = `${SHOT_TYPES[state.shotType].label} away! Hold SPACE / mouse to sweep — sweeping straightens and extends.`;
  }

  // ---------- update ----------
  function update(dt) {
    frame++;
    if (shotMode) return;                                  // frozen, deterministic screenshots
    if (state.phase === 'aim') {
      state.aimAngle = Math.max(-0.42, Math.min(0.42, Math.atan2(mouse.y - HACK.y, Math.max(60, mouse.x - HACK.x))));
      if (state.charging) {
        state.power += state.chargeDir * dt * 62;
        if (state.power > 100) { state.power = 100; state.chargeDir = -1; }
        if (state.power < 5) { state.power = 5; state.chargeDir = 1; }
      }
      if (state.turn === 'ai' && !state.winner) {
        aiTimer += dt;
        if (aiTimer > 1.15) {
          aiTimer = 0;
          const decision = aiSkipDecision(state);
          const d = aiDelivery(state, decision);
          state.commentary = decision.reason + '.';
          state.aiSweep = decision.type === 'draw' || decision.type === 'freeze';
          deliver(state, 'ai', d.angle, d.speed, d.spin);
        }
      }
    }
    if (state.phase === 'sliding') {
      const active = state.activeStone;
      const sweepingNow = active && ((active.team === 'you' && state.sweeping) ||
        (active.team === 'ai' && state.aiSweep && Math.hypot(active.vx, active.vy) < 190));
      for (let sub = 0; sub < 3; sub++) {
        for (const s of state.stones) if (s.moving) stepStone(s, state.iceMap, dt / 3, sweepingNow && s === active);
        collideStones(state.stones);
      }
      if (active && active.moving) {
        state.brushTrail.push({ x: active.x, y: active.y, a: sweepingNow ? 0.85 : 0.3 });
        if (state.brushTrail.length > 240) state.brushTrail.shift();
        if (sweepingNow && frame % 3 === 0) {
          const sp = Math.hypot(active.vx, active.vy) || 1;
          state.iceMap.sweepHeat.push({ x: active.x + active.vx / sp * 34, y: active.y + active.vy / sp * 34, heat: 0.9 });
          if (state.iceMap.sweepHeat.length > 90) state.iceMap.sweepHeat.shift();
        }
        if (active.iceKind === 'frost' && !sweepingNow)
          state.commentary = 'Frost patch! The stone is grabbing and curling hard — SWEEP!';
        if (active.iceKind === 'worn')
          state.commentary = 'Worn lane — slick and straight, it is running long.';
      }
      for (const h of state.iceMap.sweepHeat) h.heat *= Math.pow(0.5, dt / 9);   // heat fades
      state.iceMap.sweepHeat = state.iceMap.sweepHeat.filter((h) => h.heat > 0.06);
      if (!state.stones.some((s) => s.moving)) { state.sweeping = false; advanceAfterSlide(state); }
    }
    if (state.phase === 'endComplete') {
      endTimer += dt;
      if (endTimer > 3.4) {
        endTimer = 0;
        if (state.end >= ENDS && state.score.you !== state.score.ai) {
          state.winner = state.score.you > state.score.ai ? 'you' : 'ai';
          state.phase = 'matchComplete';
          state.commentary = state.winner === 'you' ? 'You win the match! Press R to play again.' : 'AI skip wins the match. Press R for a rematch.';
        } else {
          if (state.end >= ENDS) state.commentary = 'Tied — extra end! Hammer decides it.';
          state.end++; startEnd(state);
          state.commentary = `End ${state.end}: fresh ice map, ${state.hammerTeam === 'you' ? 'you hold' : 'AI holds'} the hammer.`;
        }
      }
    }
  }

  // ---------- rendering ----------
  const TEAM = { you: { name: 'YOU', main: '#d7263d', dark: '#8f1424', light: '#ff7a8a' },
                 ai:  { name: 'AI SKIP', main: '#f4b41a', dark: '#9c6f04', light: '#ffe08a' } };
  function roundRect(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
  function text(str, x, y, size, color, align, weight) {
    ctx.fillStyle = color; ctx.font = `${weight || 700} ${size}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = align || 'left'; ctx.textBaseline = 'middle'; ctx.fillText(str, x, y);
  }
  function drawIce() {
    const g = ctx.createLinearGradient(SHEET.x, SHEET.y, SHEET.x + SHEET.w, SHEET.y + SHEET.h);
    g.addColorStop(0, '#dceefb'); g.addColorStop(0.5, '#eef7ff'); g.addColorStop(1, '#d4e8f8');
    ctx.fillStyle = g; roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 18); ctx.fill();
    ctx.save(); roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 18); ctx.clip();
    // pebble speckle (seeded, stable)
    const rng = mulberry32(seed * 31 + state.end);
    ctx.fillStyle = 'rgba(120,165,205,0.35)';
    for (let i = 0; i < 900; i++) ctx.fillRect(SHEET.x + rng() * SHEET.w, SHEET.y + rng() * SHEET.h, 2, 2);
    // worn lanes
    for (const lane of state.iceMap.wornLanes) {
      const lg = ctx.createLinearGradient(0, lane.y - lane.halfWidth, 0, lane.y + lane.halfWidth);
      lg.addColorStop(0, 'rgba(255,214,140,0)'); lg.addColorStop(0.5, 'rgba(255,205,110,0.5)'); lg.addColorStop(1, 'rgba(255,214,140,0)');
      ctx.fillStyle = lg; ctx.fillRect(SHEET.x, lane.y - lane.halfWidth, SHEET.w, lane.halfWidth * 2);
    }
    // frost patches
    for (const p of state.iceMap.frostPatches) {
      const fg = ctx.createRadialGradient(p.x, p.y, 6, p.x, p.y, p.rx);
      fg.addColorStop(0, 'rgba(105,175,255,0.62)'); fg.addColorStop(0.7, 'rgba(140,200,255,0.34)'); fg.addColorStop(1, 'rgba(160,215,255,0)');
      ctx.fillStyle = fg; ctx.beginPath(); ctx.ellipse(p.x, p.y, p.rx, p.ry, 0.3, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(70,140,220,0.55)'; ctx.setLineDash([5, 5]); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(p.x, p.y, p.rx * 0.82, p.ry * 0.82, 0.3, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    }
    // sweep heat lanes
    for (const h of state.iceMap.sweepHeat) {
      const hg = ctx.createRadialGradient(h.x, h.y, 2, h.x, h.y, 44);
      hg.addColorStop(0, `rgba(255,150,60,${0.34 * h.heat})`); hg.addColorStop(1, 'rgba(255,150,60,0)');
      ctx.fillStyle = hg; ctx.beginPath(); ctx.arc(h.x, h.y, 44, 0, Math.PI * 2); ctx.fill();
    }
    // lines: centre, hog, back, tee
    ctx.strokeStyle = 'rgba(40,90,150,0.5)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(SHEET.x, HOUSE.y); ctx.lineTo(SHEET.x + SHEET.w, HOUSE.y); ctx.stroke();
    ctx.strokeStyle = '#c0392b'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(HOG_X, SHEET.y + 8); ctx.lineTo(HOG_X, SHEET.y + SHEET.h - 8); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(BACK_X, SHEET.y + 8); ctx.lineTo(BACK_X, SHEET.y + SHEET.h - 8); ctx.stroke();
    text('HOG', HOG_X, SHEET.y + 24, 15, '#c0392b', 'center', 900);
    // house rings
    const rings = [[HOUSE.r, '#2b6cb0'], [HOUSE.r * 0.72, '#ffffff'], [HOUSE.r * 0.46, '#d7263d'], [HOUSE.r * 0.2, '#ffffff']];
    for (const [r, c] of rings) { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(HOUSE.x, HOUSE.y, r, 0, Math.PI * 2); ctx.fill(); }
    ctx.strokeStyle = 'rgba(20,60,110,0.65)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(HOUSE.x, HOUSE.y, HOUSE.r, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#123a63'; ctx.beginPath(); ctx.arc(HOUSE.x, HOUSE.y, 7, 0, Math.PI * 2); ctx.fill();
    // hack
    ctx.fillStyle = '#33475b'; roundRect(HACK.x - 26, HACK.y - 8, 34, 16, 4); ctx.fill();
    text('HACK', HACK.x - 8, HACK.y + 30, 13, '#4a6a8a', 'center', 800);
    ctx.restore();
    ctx.strokeStyle = '#7fb2dd'; ctx.lineWidth = 3; roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 18); ctx.stroke();
  }
  function drawBrushTrail() {
    for (let i = 1; i < state.brushTrail.length; i++) {
      const a = state.brushTrail[i - 1], b = state.brushTrail[i];
      ctx.strokeStyle = `rgba(255,120,40,${0.14 + b.a * 0.4})`; ctx.lineWidth = 9; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.strokeStyle = `rgba(255,230,190,${b.a * 0.55})`; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(a.x, a.y - 4); ctx.lineTo(b.x, b.y - 4); ctx.stroke();
    }
  }
  function drawStone(s, highlight) {
    ctx.fillStyle = 'rgba(20,50,90,0.28)';
    ctx.beginPath(); ctx.ellipse(s.x + 4, s.y + 6, STONE_R, STONE_R * 0.82, 0, 0, Math.PI * 2); ctx.fill();
    const g = ctx.createRadialGradient(s.x - 6, s.y - 7, 3, s.x, s.y, STONE_R + 2);
    g.addColorStop(0, '#f4f8fc'); g.addColorStop(0.65, '#c3d2e0'); g.addColorStop(1, '#7e97ad');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#5b748c'; ctx.lineWidth = 2; ctx.stroke();
    const t = TEAM[s.team];
    ctx.fillStyle = t.main; ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R * 0.58, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = t.dark; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(s.x - 9, s.y); ctx.quadraticCurveTo(s.x, s.y - 11, s.x + 9, s.y); ctx.stroke();
    ctx.fillStyle = t.light; ctx.beginPath(); ctx.arc(s.x - 4, s.y - 5, 3.4, 0, Math.PI * 2); ctx.fill();
    if (highlight) {
      ctx.strokeStyle = '#ffb703'; ctx.lineWidth = 4; ctx.setLineDash([7, 5]);
      ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R + 8, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    }
  }
  function drawSweepers(s) {
    if (!s || !s.moving) return;
    const sp = Math.hypot(s.vx, s.vy) || 1, ux = s.vx / sp, uy = s.vy / sp;
    for (const side of [-1, 1]) {
      const bx = s.x + ux * 40 - uy * side * 26, by = s.y + uy * 40 + ux * side * 26;
      ctx.strokeStyle = '#7a4a21'; ctx.lineWidth = 5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(bx - ux * 30, by - uy * 30); ctx.lineTo(bx, by); ctx.stroke();
      ctx.fillStyle = '#ff8c42'; roundRect(bx - 13, by - 6, 26, 12, 5); ctx.fill();
      ctx.fillStyle = TEAM[s.team].main;
      ctx.beginPath(); ctx.arc(bx - ux * 38, by - uy * 38, 10, 0, Math.PI * 2); ctx.fill();
    }
    text('SWEEPING!', s.x, s.y - 52, 19, '#e85d04', 'center', 900);
  }
  function drawAimGuide() {
    if (state.phase !== 'aim' || state.turn !== 'you') return;
    const sim = simulateShot(state.iceMap, state.aimAngle, powerToSpeed(state.power), state.spin, false);
    const swept = simulateShot(state.iceMap, state.aimAngle, powerToSpeed(state.power), state.spin, true);
    ctx.save(); roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 18); ctx.clip();
    ctx.fillStyle = 'rgba(215,38,61,0.85)';
    sim.path.forEach((p, i) => { if (i % 2 === 0) { ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx.fill(); } });
    ctx.fillStyle = 'rgba(255,140,0,0.75)';
    swept.path.forEach((p, i) => { if (i % 2 === 1) { ctx.beginPath(); ctx.arc(p.x, p.y, 3.2, 0, Math.PI * 2); ctx.fill(); } });
    ctx.strokeStyle = '#d7263d'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(sim.rest.x, sim.rest.y, STONE_R, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    text('rest', Math.min(sim.rest.x, 918), sim.rest.y - 30, 14, '#d7263d', 'center', 900);
    text('orange = if swept', Math.min(sim.rest.x, 850), sim.rest.y + 36, 14, '#e85d04', 'center', 800);
    drawStone({ team: 'you', x: HACK.x, y: HACK.y }, false);
  }
  function drawPanel() {
    const px = 962, pw = 282;
    ctx.fillStyle = '#0e2238'; roundRect(px, 86, pw, 624, 16); ctx.fill();
    ctx.strokeStyle = '#2b6cb0'; ctx.lineWidth = 2; roundRect(px, 86, pw, 624, 16); ctx.stroke();
    text(`END ${state.end} / ${ENDS}`, px + pw / 2, 116, 27, '#ffffff', 'center', 900);
    const hammerName = state.hammerTeam === 'you' ? 'YOU' : 'AI SKIP';
    ctx.fillStyle = '#ffb703'; roundRect(px + 36, 136, pw - 72, 34, 9); ctx.fill();
    text(`🔨 HAMMER: ${hammerName}`, px + pw / 2, 154, 19, '#3a2a00', 'center', 900);
    // score
    for (const [i, team] of ['you', 'ai'].entries()) {
      const y = 196 + i * 74, t = TEAM[team];
      ctx.fillStyle = 'rgba(255,255,255,0.08)'; roundRect(px + 18, y - 30, pw - 36, 62, 12); ctx.fill();
      ctx.fillStyle = t.main; ctx.beginPath(); ctx.arc(px + 48, y, 17, 0, Math.PI * 2); ctx.fill();
      text(t.name, px + 76, y - 9, 21, '#ffffff', 'left', 900);
      text(`stones ${'●'.repeat(STONES_PER_END - state.thrown[team])}${'○'.repeat(state.thrown[team])}`, px + 76, y + 15, 14, '#9fc3e8', 'left', 700);
      text(String(state.score[team]), px + pw - 44, y, 46, '#ffffff', 'center', 900);
    }
    // shot chips
    text('SHOT TYPE  (keys 1-4)', px + 18, 356, 15, '#9fc3e8', 'left', 900);
    Object.entries(SHOT_TYPES).forEach(([name, def], i) => {
      const x = px + 18 + (i % 2) * 128, y = 376 + Math.floor(i / 2) * 46;
      ctx.fillStyle = state.shotType === name ? '#d7263d' : 'rgba(255,255,255,0.1)';
      roundRect(x, y, 118, 38, 9); ctx.fill();
      text(`${def.key} ${def.label}`, x + 59, y + 20, 17, '#ffffff', 'center', 900);
    });
    text(SHOT_TYPES[state.shotType].blurb, px + pw / 2, 478, 14.5, '#cfe6ff', 'center', 600);
    // power + spin
    text('POWER', px + 18, 506, 15, '#9fc3e8', 'left', 900);
    ctx.fillStyle = 'rgba(255,255,255,0.14)'; roundRect(px + 18, 520, pw - 36, 20, 8); ctx.fill();
    const pg = ctx.createLinearGradient(px + 18, 0, px + pw - 18, 0);
    pg.addColorStop(0, '#2ec4b6'); pg.addColorStop(0.6, '#ffb703'); pg.addColorStop(1, '#d7263d');
    ctx.fillStyle = pg; roundRect(px + 18, 520, (pw - 36) * state.power / 100, 20, 8); ctx.fill();
    const sweet = SHOT_TYPES[state.shotType].power;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(px + 18 + (pw - 36) * sweet / 100 - 2, 516, 4, 28);
    text(`CURL / SPIN  ${state.spin < -0.1 ? '◀ in-turn' : state.spin > 0.1 ? 'out-turn ▶' : 'straight'}  (A/D)`, px + 18, 562, 15, '#9fc3e8', 'left', 900);
    ctx.fillStyle = 'rgba(255,255,255,0.14)'; roundRect(px + 18, 576, pw - 36, 14, 7); ctx.fill();
    ctx.fillStyle = '#4cc9f0'; ctx.beginPath(); ctx.arc(px + pw / 2 + state.spin * (pw / 2 - 30), 583, 10, 0, Math.PI * 2); ctx.fill();
    // ice legend
    text('LIVING ICE MAP', px + 18, 616, 15, '#9fc3e8', 'left', 900);
    const legend = [['#6ab0ff', 'Frost patch — slow, big curl'], ['#ffcd6e', 'Worn lane — fast, straight'], ['#ff9640', 'Sweep heat — melted lane']];
    legend.forEach(([c, label], i) => {
      ctx.fillStyle = c; roundRect(px + 18, 632 + i * 24, 22, 14, 4); ctx.fill();
      text(label, px + 50, 640 + i * 24, 14.5, '#e6f2ff', 'left', 700);
    });
  }
  function draw() {
    ctx.fillStyle = '#081627'; ctx.fillRect(0, 0, 1280, 800);
    text('PEBBLE & PRESSURE', 36, 34, 34, '#ffffff', 'left', 900);
    text('a curling duel on living ice — frost grabs, worn lanes run, sweeping rewrites the sheet', 38, 64, 17, '#9fc3e8', 'left', 600);
    const turnLabel = state.winner ? 'MATCH COMPLETE'
      : state.phase === 'endComplete' ? `END ${state.end} COMPLETE`
      : state.phase === 'sliding' ? 'STONE SLIDING — SWEEP!'
      : state.turn === 'you' ? 'YOUR SHOT — hold mouse for power, release' : 'AI SKIP IS CALLING THE SHOT…';
    ctx.fillStyle = state.turn === 'you' && state.phase === 'aim' ? '#d7263d' : '#1d4e79';
    roundRect(838, 14, 406, 42, 11); ctx.fill();
    text(turnLabel, 1041, 36, 16.5, '#ffffff', 'center', 900);
    drawIce();
    drawBrushTrail();
    drawAimGuide();
    const counting = state.lastResult ? state.lastResult.counting : [];
    for (const s of state.stones) drawStone(s, counting.includes(s));
    if (state.phase === 'sliding' && (state.sweeping || shotMode === 'play')) drawSweepers(state.activeStone);
    drawPanel();
    // commentary bar
    ctx.fillStyle = 'rgba(10,32,54,0.94)'; roundRect(36, 722, 1208, 58, 13); ctx.fill();
    ctx.strokeStyle = '#2b6cb0'; ctx.lineWidth = 2; roundRect(36, 722, 1208, 58, 13); ctx.stroke();
    text('🎙', 66, 752, 24, '#ffb703', 'center', 900);
    text(state.commentary, 96, 752, 19, '#eaf4ff', 'left', 700);
    text('H help · R restart', 1216, 752, 15, '#9fc3e8', 'right', 700);
    if (state.help) {
      ctx.fillStyle = 'rgba(6,18,32,0.93)'; roundRect(240, 150, 800, 470, 20); ctx.fill();
      ctx.strokeStyle = '#ffb703'; ctx.lineWidth = 3; roundRect(240, 150, 800, 470, 20); ctx.stroke();
      text('HOW TO PLAY', 640, 196, 34, '#ffffff', 'center', 900);
      const lines = [
        'Mouse aims · hold mouse to charge power · release to deliver (or W/S + Enter)',
        'A / D set curl (spin) — stones break late as they slow',
        '1 Draw · 2 Guard · 3 Takeout · 4 Freeze — white tick = sweet-spot power',
        'While your stone slides: HOLD SPACE or mouse to SWEEP.',
        'Sweeping melts a heat lane: less friction AND less curl — straighter, longer.',
        'Frost patches (blue) slow stones and amplify curl. Worn lanes (amber) do the opposite.',
        'The ice map is re-laid every end; sweep heat lingers for later stones.',
        '4 ends × 4 stones. Closest stone scores; count every stone nearer than the rival best.',
        'Hammer (last stone) passes to the team that did not score. Blank end keeps it.',
        'H close help · R restart match',
      ];
      lines.forEach((l, i) => text(l, 640, 248 + i * 36, 19, '#d9ecff', 'center', 600));
    }
    if (state.winner) {
      ctx.fillStyle = 'rgba(6,18,32,0.82)'; roundRect(300, 300, 680, 190, 22); ctx.fill();
      ctx.strokeStyle = '#ffb703'; ctx.lineWidth = 4; roundRect(300, 300, 680, 190, 22); ctx.stroke();
      text(state.winner === 'you' ? '🏆 YOU WIN!' : 'AI SKIP WINS', 640, 366, 52, '#ffffff', 'center', 900);
      text(`Final ${state.score.you} — ${state.score.ai} · press R to play again`, 640, 428, 22, '#cfe6ff', 'center', 700);
    }
  }
  let last = performance.now();
  function loop(now) {
    const dt = Math.min(0.033, (now - last) / 1000); last = now;
    update(dt); draw();
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}
