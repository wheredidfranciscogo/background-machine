// Background Machine — a script-seeded pixel colony, in the spirit of Groq's blog art.
// Same script, same organism, every time. Different script, never the same twice.
//
// Two clocks run in here, and keeping them apart is the whole trick.
// The simulation is discrete and deterministic: one step per word, driven by a
// seeded PRNG, identical on every replay. The renderer is continuous: it runs on
// requestAnimationFrame and eases every cell in and out on its own timeline. So
// what a screen recorder captures is motion, not a slideshow.

const GRID_LONG = 44;   // cells along the long edge, whatever the output size is
const IN_MS = 420;      // a cell's arrival
const OUT_MS = 700;     // and its departure
const AMBIENT_MS = 520; // heartbeat between idle steps
const FRONTIER_MAX = 600;
const DENSITY = 0.18;   // share of the grid the colony settles at, so it never fills
const PER_WORD = 4;     // cells a plain word puts down
const PER_HOT = 6;      // ...and a word inside a *marked* span
const BURST = 18;       // ...and the word that opens one
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// Motif radii as a fraction of the cell. A cell that carries a motif picks one of
// these and one of three treatments: a full disc, a disc with an ink disc inside
// it (a ring), or the two nested again (a bullseye). Nesting needs room, so the
// smaller radii only ever get the simpler treatments.
const MOTIF_R = [0.11, 0.16, 0.22, 0.30];

// Not every cell fills its slot. Most do — that's what lets neighbours merge into
// solid shapes — but a minority sit smaller inside theirs, which breaks up the
// blobs and gives the grid something to read against. Only full cells carry a
// motif; a ring inside a 0.44 square is a smudge.
const CELL_SIZE = [1, 0.66, 0.42];
const SOLID = 1, RING = 2, BULLSEYE = 3;
const MOTIF_MIN_R = { [SOLID]: 0, [RING]: 1, [BULLSEYE]: 2 };
const disc = (ctx, x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); };

// Two-tone palettes, ground + ink. The grounds are tinted mid-tones, not the
// near-whites this used to run on: the frame carries colour on its own before a
// single cell lands, which matters when the whole point is a video bed. The last
// two invert — dark ground, pale ink — for scripts that want to sit under text.
const PALETTES = [
  ["#D9C3AE", "#3A2318"], // clay / espresso
  ["#B7C8B2", "#1C3126"], // sage / pine
  ["#D3AEB6", "#45102E"], // dusty rose / plum
  ["#AEC0D4", "#16233F"], // slate blue / navy
  ["#E0BE84", "#5A1A1C"], // ochre / oxblood
  ["#C7C4B8", "#23231F"], // warm stone / ink
  ["#1B2A3F", "#A8C4E0"], // midnight / pale blue
  ["#2E1425", "#D6A3B5"], // deep plum / blush
];

// ---- deterministic randomness -------------------------------------------
function hashScript(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A cell lands with a touch of overshoot, so it reads as alive rather than switched on.
const easeOutBack = p => { const c = 1.1, q = p - 1; return 1 + (c + 1) * q * q * q + c * q * q; };

// ---- the colony ----------------------------------------------------------
// State lives in flat typed arrays indexed by y * cols + x. The renderer walks
// the whole grid every frame, so there is no room for string keys or Map lookups.
const EMPTY = 0, ALIVE = 1, FADING = 2;

class Colony {
  constructor(canvas, script) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.cols = this.rows = 0;
    this.scratch = [];
    this.gridLong = GRID_LONG;
    this.override = null;   // colours the user picked, if any
    this.setScript(script);
  }

  setScript(script) {
    this.script = script;
    this.seed = hashScript(script.trim() || "empty");
    this.reset();
  }

  // Measure the canvas and, if the grid shape actually changed, reallocate.
  // Going fullscreen only changes the pixel size, not the number of cells, so the
  // organism survives the transition intact — it just gets drawn bigger.
  measure() {
    const w = this.canvas.clientWidth || 800, h = this.canvas.clientHeight || 450;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw; this.canvas.height = bh;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = w; this.h = h;
    // Aim for square cells of this size, then let the grid tile the frame exactly.
    // Rounding to whole cells leaves cellW and cellH a hair apart, which is
    // invisible — and far better than a grid that overshoots and clips its own
    // bottom row into slivers.
    const target = Math.max(w, h) / this.gridLong;
    const cols = Math.max(1, Math.round(w / target));
    const rows = Math.max(1, Math.round(h / target));
    this.cellW = w / cols; this.cellH = h / rows;
    this.cell = Math.min(this.cellW, this.cellH); // motifs stay circular
    // A finer grain means more slots to fill, so a word has to put down
    // proportionally more cells — otherwise the slider just slows the colony down
    // instead of changing the texture.
    this.rate = (cols * rows) / (GRID_LONG * GRID_LONG * 9 / 16);
    if (cols === this.cols && rows === this.rows) return false;
    this.cols = cols; this.rows = rows;
    const n = cols * rows;
    this.state = new Uint8Array(n);
    this.motif = new Uint8Array(n);   // 0 none, else SOLID | RING | BULLSEYE
    this.motifR = new Uint8Array(n);  // index into MOTIF_R
    this.sizeK = new Uint8Array(n);   // index into CELL_SIZE
    this.bornAt = new Float64Array(n);
    this.bornTick = new Int32Array(n);
    this.fadeAt = new Float64Array(n);
    this.frontier = [];
    this.alive = 0;
    return true;
  }

  reset(now = performance.now()) {
    this.rand = mulberry32(this.seed);
    const [bg, ink] = this.override || PALETTES[this.seed % PALETTES.length];
    this.bg = bg; this.ink = ink;
    this.measure();
    this.state.fill(EMPTY); this.motif.fill(0);
    this.frontier.length = 0;
    this.alive = 0;
    this.tick = 0;
    this.lifetime = 40 + Math.floor(this.rand() * 60); // ticks a cell lives, per organism
    // 5 to 9 mother clusters, scattered like Groq's. They arrive staggered rather
    // than all on the same frame.
    const n = 5 + Math.floor(this.rand() * 5);
    for (let i = 0; i < n; i++) this.seedCluster(now + i * 130);
  }

  // A cluster lands anywhere in the frame, inset from the very border so it has
  // room to grow in every direction. (Seeding exactly on the edge, as this used
  // to, left the colony as dust along the boundary with a dead middle.)
  // Colour changes land on the next frame; the organism keeps growing through them.
  setColors(bg, ink) { this.override = [bg, ink]; this.bg = bg; this.ink = ink; }
  clearColors() {
    this.override = null;
    [this.bg, this.ink] = PALETTES[this.seed % PALETTES.length];
  }

  seedCluster(at) {
    const x = 1 + Math.floor(this.rand() * Math.max(1, this.cols - 2));
    const y = 1 + Math.floor(this.rand() * Math.max(1, this.rows - 2));
    this.add(x, y, at);
    this.add(x + (this.rand() < 0.5 ? 1 : -1), y, at + 60);
    this.add(x, y + (this.rand() < 0.5 ? 1 : -1), at + 120);
  }

  add(x, y, at) {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return false;
    const i = y * this.cols + x;
    if (this.state[i] === ALIVE) return false;
    // A cell caught mid-fade grows back from where it is instead of snapping to zero.
    if (this.state[i] === FADING) at -= IN_MS * 0.5;
    this.state[i] = ALIVE;
    this.bornAt[i] = at;
    this.bornTick[i] = this.tick;
    const k = this.rand();
    this.sizeK[i] = k < 0.72 ? 0 : k < 0.92 ? 1 : 2;
    if (this.sizeK[i] === 0 && this.rand() < 0.18) {
      const style = SOLID + Math.floor(this.rand() * 3);
      const min = MOTIF_MIN_R[style];
      this.motif[i] = style;
      this.motifR[i] = min + Math.floor(this.rand() * (MOTIF_R.length - min));
    } else this.motif[i] = 0;
    this.alive++;
    this.frontier.push(i);
    if (this.frontier.length > FRONTIER_MAX) this.frontier.splice(0, this.frontier.length - FRONTIER_MAX);
    return true;
  }

  kill(i, now) {
    this.state[i] = FADING;
    this.fadeAt[i] = now;
    this.alive--;
  }

  // Groq's homepage never fills the frame: everything that grows also dies.
  // Old cells decay, so the colony wanders instead of accumulating.
  decay(now) {
    const crowded = this.alive > this.cols * this.rows * DENSITY;
    for (let i = 0; i < this.state.length; i++) {
      if (this.state[i] !== ALIVE) continue;
      const age = this.tick - this.bornTick[i];
      if ((age > this.lifetime && this.rand() < 0.25) || (crowded && this.rand() < 0.1)) this.kill(i, now);
    }
  }

  // `spread` is the word's duration: the cells born this step are dealt out across
  // it instead of landing together, which turns a step into a gesture.
  grow(steps, now, spread = 0) {
    this.tick++;
    // Now and then the colony throws a new cluster somewhere else in the frame,
    // so over a long script it migrates instead of grinding away in one corner.
    if (this.rand() < 0.09) this.seedCluster(now);
    for (let s = 0; s < steps; s++) {
      const at = now + (steps > 1 ? (s / steps) * spread : 0);
      // Drop frontier cells that have since died off.
      while (this.frontier.length && this.state[this.frontier[this.frontier.length - 1]] !== ALIVE) this.frontier.pop();
      if (!this.frontier.length) { this.seedCluster(at); continue; }
      const fi = Math.floor(this.rand() * this.frontier.length);
      const i = this.frontier[fi];
      if (this.state[i] !== ALIVE) { this.frontier.splice(fi, 1); continue; }
      const [dx, dy] = DIRS[Math.floor(this.rand() * 4)];
      this.add((i % this.cols) + dx, ((i / this.cols) | 0) + dy, at);
      // Retire exhausted frontier cells so growth stays on the edge of the shape.
      if (this.rand() < 0.3) this.frontier.splice(fi, 1);
    }
    this.decay(now);
  }

  // The ambient heartbeat: even with no script playing, the organism breathes.
  // A lone cell blinks in, another dies. Sparse, slow, alive.
  ambient(now, spread) {
    if (this.rand() < 0.3) this.seedCluster(now);
    this.grow(Math.max(1, Math.round(this.rate)), now, spread);
  }

  burst(steps, now, spread) { // a *keyword* landed: a new colony erupts
    this.seedCluster(now);
    this.grow(Math.max(1, steps), now, spread);
  }

  // Pure function of state and time. Returns true while anything is still moving,
  // so the loop can stop repainting a settled frame.
  render(now) {
    const ctx = this.ctx, cellW = this.cellW, cellH = this.cellH;
    const unitW = cellW + 0.75, unitH = cellH + 0.75; // overlap, so neighbours merge seamlessly
    const dots = this.scratch;
    dots.length = 0;
    let busy = false;

    ctx.globalAlpha = 1;
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.fillStyle = this.ink;

    for (let i = 0; i < this.state.length; i++) {
      const s = this.state[i];
      if (s === EMPTY) continue;
      let scale, alpha; // `scale` is animation progress only — size class is separate
      if (s === ALIVE) {
        const p = (now - this.bornAt[i]) / IN_MS;
        if (p < 0) { busy = true; continue; }        // dealt out, not yet due
        if (p < 1) { busy = true; scale = 0.3 + 0.7 * easeOutBack(p); alpha = Math.min(1, p * 2.4); }
        else { scale = 1; alpha = 1; }
      } else {
        const p = (now - this.fadeAt[i]) / OUT_MS;
        if (p >= 1) { this.state[i] = EMPTY; this.motif[i] = 0; continue; }
        busy = true;
        scale = 1 - 0.5 * p * p;                      // holds its shape, then lets go
        alpha = 1 - p * p;
      }
      const k = CELL_SIZE[this.sizeK[i]];
      const sw = unitW * scale * k, sh = unitH * scale * k;
      const px = (i % this.cols) * cellW + (unitW - sw) / 2;
      const py = ((i / this.cols) | 0) * cellH + (unitH - sh) / 2;
      ctx.globalAlpha = alpha;
      ctx.fillRect(px, py, sw, sh);
      // Motifs fade up only once their cell has nearly landed. Gated on animation
      // progress, not final size, so a small cell's motif still arrives on cue.
      if (this.motif[i] && scale > 0.72)
        dots.push(this.motif[i], px + sw / 2, py + sh / 2,
                  alpha * Math.min(1, (scale - 0.72) / 0.2),
                  MOTIF_R[this.motifR[i]] * this.cell * scale * k);
    }

    // Second pass, so the blocks above go down as one uninterrupted run of fills.
    for (let d = 0; d < dots.length; d += 5) {
      const style = dots[d], cx = dots[d + 1], cy = dots[d + 2], a = dots[d + 3], r = dots[d + 4];
      ctx.globalAlpha = a;
      ctx.fillStyle = this.bg;
      disc(ctx, cx, cy, r);
      if (style === RING) { ctx.fillStyle = this.ink; disc(ctx, cx, cy, r * 0.45); }
      if (style === BULLSEYE) {
        ctx.fillStyle = this.ink; disc(ctx, cx, cy, r * 0.62);
        ctx.fillStyle = this.bg; disc(ctx, cx, cy, r * 0.28);
      }
    }
    ctx.globalAlpha = 1;
    return busy;
  }
}

// ---- reading the script --------------------------------------------------
// Asterisks open and close a hot span. The first word of a span erupts; the rest
// of the span keeps burning, so *a marked phrase* sustains instead of firing once.
function parseScript(text) {
  const out = [];
  let hot = false, lead = false, cur = "", curHot = false, curLead = false;
  const flush = () => { if (cur) out.push({ word: cur, hot: curHot, lead: curLead }); cur = ""; };
  for (const ch of text) {
    if (ch === "*") { flush(); if (!hot) { hot = true; lead = true; } else hot = false; continue; }
    if (/\s/.test(ch)) { flush(); continue; }
    if (!cur) { curHot = hot; curLead = hot && lead; if (hot) lead = false; }
    cur += ch;
  }
  flush();
  return out;
}

// ---- the player ----------------------------------------------------------
const $ = id => document.getElementById(id);
const canvas = $("stage"), stagewrap = $("stagewrap"), scriptBox = $("script");
const wpmInput = $("wpm"), statusEl = $("status"), playBtn = $("play"), barEl = $("bar");
const bgPick = $("bgpick"), inkPick = $("inkpick"), grain = $("grain");

const colony = new Colony(canvas, scriptBox.value);
let script = parseScript(scriptBox.value);
let playing = false, head = 0, acc = 0, ambientAcc = 0, last = performance.now();

const perWord = () => 60000 / Number(wpmInput.value);

function setStatus(extra = "") {
  statusEl.textContent = `seed ${colony.seed.toString(16)} · ${script.length} words ${extra}`;
}
function setProgress(p) { barEl.style.transform = `scaleX(${p})`; }
// One chip per palette, built from PALETTES so the row can never drift from the
// colours the script actually draws from.
const presetRow = $("presets");
PALETTES.forEach(([bg, ink], i) => {
  const chip = document.createElement("button");
  chip.className = "preset";
  chip.style.background = bg;
  chip.title = `${bg} on ${ink}`;
  const square = document.createElement("i");
  square.style.background = ink;
  chip.append(square);
  chip.onclick = () => { colony.setColors(bg, ink); syncSwatches(); };
  presetRow.append(chip);
});

// The pickers and chips follow the colony whenever the script picks the colours;
// they lead once the user has chosen their own.
function syncSwatches() {
  bgPick.value = colony.bg; inkPick.value = colony.ink;
  [...presetRow.children].forEach((chip, i) =>
    chip.classList.toggle("on", PALETTES[i][0] === colony.bg && PALETTES[i][1] === colony.ink));
}

// Grain changes the number of cells across the frame, so the grid is rebuilt and
// the colony starts over — unlike a colour change, there is no way around that.
function regrid() {
  colony.gridLong = Number(grain.value);
  $("grainv").textContent = grain.value;
  if (colony.measure()) { head = 0; colony.reset(performance.now()); setProgress(0); }
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(now - last, 250); // a backgrounded tab must not fast-forward the script
  last = now;

  if (playing) {
    const step = perWord();
    acc += dt;
    let guard = 0;
    while (acc >= step && head < script.length && guard++ < 8) {
      const w = script[head++];
      const n = w.hot ? PER_HOT : PER_WORD;
      if (w.lead) colony.burst(Math.round(BURST * colony.rate), now, step * 0.8);
      else colony.grow(Math.max(1, Math.round(n * colony.rate)), now, step * 0.7);
      acc -= step;
    }
    if (guard) {                                // only touch the DOM when a word landed
      setProgress(head / Math.max(1, script.length));
      if (head >= script.length) { pause(); setStatus("· done"); }
      else setStatus(`· word ${head}`);
    }
  } else {
    ambientAcc += dt;
    if (ambientAcc >= AMBIENT_MS) { ambientAcc = 0; colony.ambient(now, AMBIENT_MS * 0.8); }
  }
  colony.render(now);
}

function play() {
  if (head >= script.length) restart();       // finished: Play means play it again
  playing = true; acc = 0;
  playBtn.textContent = "Pause";
}
function pause() {
  playing = false;
  playBtn.textContent = "Play";
}
function restart() {
  head = 0; acc = 0;
  colony.reset(performance.now());
  setProgress(0);
  setStatus();
}
function reseed() {
  pause();
  script = parseScript(scriptBox.value);
  colony.setScript(scriptBox.value);
  head = 0; acc = 0;
  setProgress(0);
  setStatus();
  syncSwatches();   // a new script means new colours, unless the user picked their own
}

playBtn.onclick = () => (playing ? pause() : play());
$("restart").onclick = () => { restart(); play(); };
$("full").onclick = () => (document.fullscreenElement ? document.exitFullscreen() : stagewrap.requestFullscreen());

let typing = null;
scriptBox.addEventListener("input", () => {
  pause();
  clearTimeout(typing);
  typing = setTimeout(reseed, 250); // don't rebuild the organism on every keystroke
});
wpmInput.addEventListener("input", () => ($("wpmv").textContent = wpmInput.value));
const pick = () => { colony.setColors(bgPick.value, inkPick.value); syncSwatches(); };
bgPick.addEventListener("input", pick);
inkPick.addEventListener("input", pick);
$("auto").onclick = () => { colony.clearColors(); syncSwatches(); };
grain.addEventListener("input", regrid);

document.querySelectorAll("#aspects button").forEach(b => b.onclick = () => {
  document.querySelectorAll("#aspects button").forEach(x => x.classList.remove("on"));
  b.classList.add("on");
  canvas.style.aspectRatio = b.dataset.ar;
});

// The grid only rebuilds when its shape changes, so resizing the window or going
// fullscreen rescales the same organism instead of killing it.
new ResizeObserver(() => { if (colony.measure()) { head = 0; colony.reset(performance.now()); setProgress(0); } })
  .observe(canvas);

addEventListener("keydown", e => {
  if (e.target.tagName === "TEXTAREA" || e.target.tagName === "INPUT") return;
  if (e.code === "Space") { e.preventDefault(); playing ? pause() : play(); }
  else if (e.key === "r") { restart(); play(); }
  else if (e.key === "f") $("full").click();
});

setStatus();
syncSwatches();
requestAnimationFrame(frame);
