// Background Machine — a script-seeded pixel colony, in the spirit of Groq's blog art.
// The whole idea: same script, same organism, every time. Different script, never the same twice.

const CELL = 35; // Groq uses a 35px grid. It reads as deliberate, not lo-fi.

// Two-tone palettes, background + ink.
const PALETTES = [
  ["#F3E5EC", "#53003F"], // dusty pink / plum
  ["#E3F2E9", "#0E3B1F"], // mint / forest
  ["#FDEBD2", "#7A3803"], // sand / rust
  ["#E7ECF6", "#1B2A5B"], // fog / navy
  ["#F8E3E0", "#6B1020"], // blush / oxblood
  ["#EDEDE6", "#1F1F1C"], // bone / ink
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

// ---- the colony ----------------------------------------------------------
class Colony {
  constructor(canvas, script) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.setScript(script);
  }
  setScript(script) {
    this.script = script;
    this.seed = hashScript(script.trim() || "empty");
    this.reset();
  }
  reset() {
    this.rand = mulberry32(this.seed);
    const [bg, ink] = PALETTES[this.seed % PALETTES.length];
    this.bg = bg; this.ink = ink;
    this.resize();
    this.cells = new Map();       // "x,y" -> birth tick
    this.frontier = [];           // cells that can still grow
    this.dots = new Map();        // "x,y" -> dot style 1|2
    this.tick = 0;
    this.lifetime = 40 + Math.floor(this.rand() * 60); // ticks a cell lives, per organism
    // 3 to 6 mother cells, biased to the edges like Groq's clusters.
    const n = 3 + Math.floor(this.rand() * 4);
    for (let i = 0; i < n; i++) this.spawnEdgeSeed();
    this.draw();
  }
  resize() {
    const w = this.canvas.clientWidth || 800, h = this.canvas.clientHeight || 450;
    this.canvas.width = w * devicePixelRatio; this.canvas.height = h * devicePixelRatio;
    this.ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    this.cols = Math.ceil(w / CELL); this.rows = Math.ceil(h / CELL);
  }
  spawnEdgeSeed() {
    const side = Math.floor(this.rand() * 4);
    const x = side < 2 ? Math.floor(this.rand() * this.cols) : (side === 2 ? 0 : this.cols - 1);
    const y = side === 0 ? 0 : side === 1 ? this.rows - 1 : Math.floor(this.rand() * this.rows);
    this.addCell(x, y);
  }
  addCell(x, y) {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    const k = x + "," + y;
    if (this.cells.has(k)) return;
    this.cells.set(k, this.tick);
    this.frontier.push([x, y]);
    if (this.rand() < 0.18) this.dots.set(k, this.rand() < 0.5 ? 1 : 2);
  }
  // Groq's homepage never fills the frame: everything that grows also dies.
  // Old cells decay, so the colony wanders instead of accumulating.
  decay() {
    const maxCells = Math.floor(this.cols * this.rows * 0.14);
    for (const [k, born] of this.cells) {
      const age = this.tick - born;
      const doomed = age > this.lifetime && this.rand() < 0.25;
      const crowded = this.cells.size > maxCells && this.rand() < 0.1;
      if (doomed || crowded) { this.cells.delete(k); this.dots.delete(k); }
    }
  }
  grow(steps = 1) {
    this.tick++;
    for (let s = 0; s < steps; s++) {
      if (!this.frontier.length) this.spawnEdgeSeed();
      const i = Math.floor(this.rand() * this.frontier.length);
      const [x, y] = this.frontier[i];
      const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
      const [dx, dy] = dirs[Math.floor(this.rand() * 4)];
      this.addCell(x + dx, y + dy);
      // Retire exhausted frontier cells so growth stays on the edge of the shape.
      if (this.rand() < 0.3) this.frontier.splice(i, 1);
    }
    this.decay();
    this.draw();
  }
  // The ambient heartbeat: even with no script playing, the organism breathes.
  // A lone cell blinks in, another dies. Sparse, slow, alive.
  ambient() {
    this.tick++;
    if (this.rand() < 0.5) this.spawnEdgeSeed();
    if (this.rand() < 0.35) this.addCell(Math.floor(this.rand() * this.cols), Math.floor(this.rand() * this.rows));
    this.grow(1);
  }
  burst() {           // a *keyword* landed: a new colony erupts
    this.spawnEdgeSeed();
    this.grow(14);
  }
  draw() {
    const { ctx } = this;
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
    ctx.fillStyle = this.ink;
    for (const k of this.cells.keys()) {
      const [x, y] = k.split(",").map(Number);
      ctx.fillRect(x * CELL, y * CELL, CELL + 1, CELL + 1);
    }
    for (const [k, style] of this.dots) {
      const [x, y] = k.split(",").map(Number);
      const cx = x * CELL + CELL / 2, cy = y * CELL + CELL / 2;
      ctx.fillStyle = this.bg;
      if (style === 1) { ctx.beginPath(); ctx.arc(cx, cy, 3.5, 0, 7); ctx.fill(); }
      else { ctx.fillRect(cx - 4, cy - 4, 8, 8); ctx.fillStyle = this.ink; ctx.fillRect(cx - 2, cy - 2, 4, 4); }
      ctx.fillStyle = this.ink;
    }
  }
}

// ---- the player ----------------------------------------------------------
const canvas = document.getElementById("stage");
const scriptBox = document.getElementById("script");
const wpmInput = document.getElementById("wpm");
const status = document.getElementById("status");
let colony = new Colony(canvas, scriptBox.value);
let playing = false, timer = null;

function words() {
  // [{word, burst}] — *marked* words erupt.
  return scriptBox.value.split(/\s+/).filter(Boolean).map(w => ({
    word: w, burst: /^\*.+\*[.,!?]*$/.test(w) || /\*\w+/.test(w)
  }));
}
function updateStatus(extra = "") {
  status.textContent = `seed ${colony.seed.toString(16)} · ${words().length} words ${extra}`;
}
function play() {
  stop();
  colony.reset();
  const list = words();
  const perWord = 60000 / Number(wpmInput.value);
  let i = 0;
  playing = true;
  document.getElementById("play").textContent = "Pause";
  timer = setInterval(() => {
    if (i >= list.length) { stop(); updateStatus("· done"); return; }
    list[i].burst ? colony.burst() : colony.grow(2);
    i++;
    updateStatus(`· word ${i}`);
  }, perWord);
}
function stop() {
  playing = false;
  document.getElementById("play").textContent = "Play";
  if (timer) clearInterval(timer), timer = null;
}

document.getElementById("play").onclick = () => (playing ? stop() : play());
document.getElementById("restart").onclick = () => { stop(); colony.setScript(scriptBox.value); updateStatus(); };
document.getElementById("full").onclick = () => canvas.requestFullscreen();
scriptBox.addEventListener("input", () => { stop(); colony.setScript(scriptBox.value); updateStatus(); });
wpmInput.addEventListener("input", () => (document.getElementById("wpmv").textContent = wpmInput.value));
document.querySelectorAll("#aspects button").forEach(b => b.onclick = () => {
  document.querySelectorAll("#aspects button").forEach(x => x.classList.remove("on"));
  b.classList.add("on");
  canvas.style.aspectRatio = b.dataset.ar;
  requestAnimationFrame(() => { colony.resize(); colony.reset(); updateStatus(); });
});
addEventListener("resize", () => { colony.resize(); colony.draw(); });
// The idle heartbeat runs always, so the backdrop is never frozen.
setInterval(() => { if (!playing) colony.ambient(); }, 450);
updateStatus();
