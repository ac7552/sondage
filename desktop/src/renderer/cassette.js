// The cassette in the Sitting room's recorder, drawn to look like the real thing.
//
// Modelled in millimetres on a compact cassette (100.4 × 63.8 mm, hubs 42.5 mm apart)
// and lit from the upper left. What makes it read as real:
//  - the tape moves: the left pack empties and the right one fills as the side plays,
//    keeping the tape's length (pack areas add up), so a full side ends with all the
//    tape on the right;
//  - both hubs turn clockwise, at the speed tape really runs (4.76 cm/s), so the
//    emptier reel spins faster than the fuller one, as on a real deck;
//  - textures: paper fibre on the label, matte plastic on the shell, satin sheen on the
//    tape packs, glare on the clear window, and a fine moving film grain over all.
// An original design: the label says Sondage; no maker's names or marks.

const W = 100.4; // mm
const H = 63.8;
const HUB_GAP = 42.5;
const HUB_Y = 28.6;
const HUB_R = 10.8; // where the tape winds on
const PACK_MAX = 22.5; // a full side's pack
const TAPE_SPEED = 47.6; // mm/s
const WIN = { x: W / 2 - 31, y: 19.2, w: 62, h: 18.8, r: 9.4 };

const rand = (seed) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

function noiseCanvas(size, { alpha = 1, seed = 7, mono = true } = {}) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const img = g.createImageData(size, size);
  const r = rand(seed);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.floor(r() * 255);
    img.data[i] = v;
    img.data[i + 1] = mono ? v : Math.floor(r() * 255);
    img.data[i + 2] = mono ? v : Math.floor(r() * 255);
    img.data[i + 3] = Math.floor(alpha * 255);
  }
  g.putImageData(img, 0, 0);
  return c;
}

// A small tile of fine noise, for CSS (the recorder's plastic and metal).
export function grainUrl(size = 160, alpha = 0.32) {
  return noiseCanvas(size, { alpha, seed: 11 }).toDataURL("image/png");
}

function rrect(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

export class Cassette {
  constructor(canvas, { label = "", side = "A" } = {}) {
    this.canvas = canvas;
    this.g = canvas.getContext("2d");
    this.label = label;
    this.side = side;
    this.played = 0;
    this.running = false;
    this.angles = [0.3, 1.7];
    this.grain = [0, 1, 2, 3].map((s) => noiseCanvas(192, { seed: 101 + s }));
    this.grainIndex = 0;
    this.lastGrain = 0;
    this.packTexture = null;
    this.static = null;
    this.raf = null;
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    // The label is lettered in the bundled faces; draw again once they're ready.
    Promise.all([document.fonts.load('600 20px "Caveat"'), document.fonts.load('10px "Michroma"')]).then(() => this.rebuild(), () => {});
  }

  resize() {
    const cssW = this.canvas.clientWidth || 340;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    this.scale = (cssW * dpr) / W;
    this.canvas.width = Math.round(W * this.scale);
    this.canvas.height = Math.round(H * this.scale);
    this.rebuild();
  }

  set({ label, side, played, running }) {
    let changed = false;
    if (label !== undefined && label !== this.label) { this.label = label; changed = true; }
    if (side !== undefined && side !== this.side) { this.side = side; changed = true; }
    if (played !== undefined) this.played = Math.min(1, Math.max(0, played));
    if (running !== undefined && running !== this.running) {
      this.running = running;
      this.last = performance.now();
    }
    if (changed) this.rebuild();
    this.loop();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
  }

  // ------------------------------------------------------------ layers drawn once

  layer() {
    const c = document.createElement("canvas");
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    const g = c.getContext("2d");
    g.scale(this.scale, this.scale);
    return [c, g];
  }

  rebuild() {
    if (!this.scale) return;
    this.packTexture = this.makePackTexture();
    this.back = this.drawBack();
    this.front = this.drawFront();
    this.drawFrame(true);
  }

  // Tape wound on a reel: fine concentric layers, slightly uneven.
  makePackTexture() {
    const r = rand(5);
    const size = PACK_MAX * 2 + 2;
    const pc = document.createElement("canvas");
    const px = Math.ceil(size * this.scale);
    pc.width = pc.height = px;
    const p = pc.getContext("2d");
    p.scale(this.scale, this.scale);
    p.translate(size / 2, size / 2);
    p.fillStyle = "#2b1c13";
    p.beginPath();
    p.arc(0, 0, PACK_MAX, 0, Math.PI * 2);
    p.fill();
    for (let rad = HUB_R; rad < PACK_MAX; rad += 0.07) {
      const v = r();
      p.strokeStyle = v > 0.5 ? `rgba(120,84,58,${(v - 0.5) * 0.35})` : `rgba(8,5,3,${(0.5 - v) * 0.5})`;
      p.lineWidth = 0.05 + r() * 0.06;
      p.beginPath();
      p.arc(0, 0, rad, 0, Math.PI * 2);
      p.stroke();
    }
    return { canvas: pc, size };
  }

  // Shell, the inside seen through the window, screws, the bottom edge.
  drawBack() {
    const [c, g] = this.layer();
    // shell: black matte plastic, lit from above
    rrect(g, 0, 0, W, H, 2.6);
    const shell = g.createLinearGradient(0, 0, 0, H);
    shell.addColorStop(0, "#34312d");
    shell.addColorStop(0.5, "#1f1d1b");
    shell.addColorStop(1, "#141312");
    g.fillStyle = shell;
    g.fill();
    g.save();
    g.clip();
    g.globalAlpha = 0.18;
    g.globalCompositeOperation = "overlay";
    g.fillStyle = g.createPattern(this.grain[0], "repeat");
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillRect(0, 0, c.width, c.height);
    g.restore();
    g.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    // moulded edge: a light lip on top, a dark one below
    rrect(g, 0.35, 0.35, W - 0.7, H - 0.7, 2.3);
    g.strokeStyle = "rgba(255,255,255,0.10)";
    g.lineWidth = 0.5;
    g.stroke();

    // inside of the cassette, through the window
    g.save();
    rrect(g, WIN.x, WIN.y, WIN.w, WIN.h, WIN.r);
    g.clip();
    const inside = g.createLinearGradient(0, WIN.y, 0, WIN.y + WIN.h);
    inside.addColorStop(0, "#0b0a09");
    inside.addColorStop(1, "#1a1715");
    g.fillStyle = inside;
    g.fillRect(WIN.x, WIN.y, WIN.w, WIN.h);
    g.restore();

    // the bottom edge: raised trapezoid with openings for the heads and capstans
    g.beginPath();
    g.moveTo(17, 48.6);
    g.lineTo(W - 17, 48.6);
    g.lineTo(W - 12.5, H);
    g.lineTo(12.5, H);
    g.closePath();
    const lip = g.createLinearGradient(0, 48.6, 0, H);
    lip.addColorStop(0, "#2c2a27");
    lip.addColorStop(1, "#1b1a18");
    g.fillStyle = lip;
    g.fill();
    g.strokeStyle = "rgba(255,255,255,0.08)";
    g.lineWidth = 0.35;
    g.beginPath();
    g.moveTo(17, 48.7);
    g.lineTo(W - 17, 48.7);
    g.stroke();
    // openings along the bottom, with the brown tape running across them
    const openings = [[19.5, 4.5], [31, 3.2], [W / 2 - 5.5, 11], [W - 34.2, 3.2], [W - 24, 4.5]];
    for (const [x, w] of openings) {
      g.fillStyle = "#070606";
      g.fillRect(x, H - 4.4, w, 4.4);
      g.fillStyle = "#3a2518";
      g.fillRect(x, H - 2.6, w, 1.25);
      g.fillStyle = "rgba(160,110,70,0.35)";
      g.fillRect(x, H - 2.6, w, 0.25);
    }
    // the felt pressure pad behind the tape, centre
    g.fillStyle = "#b9a98a";
    g.fillRect(W / 2 - 2.4, H - 4.0, 4.8, 1.3);
    // capstan holes and guide holes
    for (const x of [26.4, W - 26.4]) this.hole(g, x, 56.6, 1.45);
    for (const x of [38.5, W - 38.5]) {
      g.fillStyle = "#070606";
      rrect(g, x - 1.1, 54.6, 2.2, 3.4, 0.5);
      g.fill();
    }
    // screws: four corners and one in the middle of the bottom
    for (const [x, y] of [[4.6, 4.6], [W - 4.6, 4.6], [4.6, 51.5], [W - 4.6, 51.5], [W / 2, 53]]) this.screw(g, x, y);
    // write-protect tabs
    for (const x of [6.5, W - 10.5]) {
      g.fillStyle = "#0d0c0b";
      g.fillRect(x, 0.6, 4, 1.6);
    }
    return c;
  }

  hole(g, x, y, r) {
    const gr = g.createRadialGradient(x, y - r * 0.4, 0, x, y, r);
    gr.addColorStop(0, "#000");
    gr.addColorStop(1, "#151413");
    g.fillStyle = gr;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "rgba(255,255,255,0.12)";
    g.lineWidth = 0.2;
    g.beginPath();
    g.arc(x, y, r, 0.1 * Math.PI, 0.9 * Math.PI);
    g.stroke();
  }

  screw(g, x, y) {
    g.fillStyle = "rgba(0,0,0,0.6)";
    g.beginPath();
    g.arc(x + 0.15, y + 0.25, 1.75, 0, Math.PI * 2);
    g.fill();
    const m = g.createRadialGradient(x - 0.6, y - 0.6, 0.1, x, y, 1.7);
    m.addColorStop(0, "#d8d6d0");
    m.addColorStop(0.45, "#8f8c85");
    m.addColorStop(1, "#3c3a36");
    g.fillStyle = m;
    g.beginPath();
    g.arc(x, y, 1.6, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "#26241f";
    g.lineWidth = 0.38;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(x - 0.85, y - 0.3);
    g.lineTo(x + 0.85, y + 0.3);
    g.moveTo(x - 0.3, y + 0.85);
    g.lineTo(x + 0.3, y - 0.85);
    g.stroke();
  }

  // The label (with its window cut out) and the clear window's plastic and glare.
  drawFront() {
    const [c, g] = this.layer();
    const L = { x: 5.6, y: 4.2, w: W - 11.2, h: 41.4 };
    // shadow of the label's edge on the shell
    g.save();
    g.shadowColor = "rgba(0,0,0,0.5)";
    g.shadowBlur = 0.8 * this.scale;
    g.shadowOffsetY = 0.25 * this.scale;
    g.beginPath();
    g.roundRect(L.x, L.y, L.w, L.h, 1.2);
    g.roundRect(WIN.x - 1.2, WIN.y - 1.2, WIN.w + 2.4, WIN.h + 2.4, WIN.r + 1.2);
    const paper = g.createLinearGradient(L.x, L.y, L.x + L.w, L.y + L.h);
    paper.addColorStop(0, "#f3ead6");
    paper.addColorStop(1, "#e3d7bd");
    g.fillStyle = paper;
    g.fill("evenodd");
    g.restore();

    // everything printed on the label is clipped to it
    g.save();
    g.beginPath();
    g.roundRect(L.x, L.y, L.w, L.h, 1.2);
    g.roundRect(WIN.x - 1.2, WIN.y - 1.2, WIN.w + 2.4, WIN.h + 2.4, WIN.r + 1.2);
    g.clip("evenodd");
    // ruled writing lines
    g.strokeStyle = "rgba(120,96,64,0.28)";
    g.lineWidth = 0.14;
    for (let y = 16.2; y < 39; y += 3.3) {
      g.beginPath();
      g.moveTo(L.x + 1.5, y);
      g.lineTo(L.x + L.w - 1.5, y);
      g.stroke();
    }
    // printed bands at the bottom of the label
    const bands = [["#a8432a", 0, 0.42], ["#cf7f2a", 0.42, 0.72], ["#ddb55e", 0.72, 1]];
    for (const [col, a, b] of bands) {
      g.fillStyle = col;
      g.fillRect(L.x + L.w * a, L.y + L.h - 4.6, L.w * (b - a) + 0.05, 4.6);
    }
    g.fillStyle = "rgba(255,248,232,0.92)";
    g.font = '1.45px "Michroma", sans-serif';
    g.textBaseline = "middle";
    g.textAlign = "center";
    const by = L.y + L.h - 2.3;
    g.fillText("H I G H   B I A S", L.x + L.w * 0.21, by);
    g.fillText("C H R O M E", L.x + L.w * 0.57, by);
    g.fillText("T Y P E   I I", L.x + L.w * 0.86, by);
    // printed header
    g.fillStyle = "#3a322a";
    g.textAlign = "left";
    g.font = '2.1px "Michroma", sans-serif';
    g.fillText("S O N D A G E", L.x + 2.2, L.y + 3.2);
    g.textAlign = "right";
    g.font = '2.4px "Michroma", sans-serif';
    g.fillText("C·46", L.x + L.w - 2.2, L.y + 3.3);
    // side letter, printed white in a dark square
    g.fillStyle = "#2b2520";
    g.fillRect(L.x + 2.2, L.y + 5.8, 6.2, 6.2);
    g.fillStyle = "#f3ead6";
    g.textAlign = "center";
    g.font = '3.8px "Michroma", sans-serif';
    g.fillText(this.side, L.x + 5.3, L.y + 9.05);
    // hand-written in ballpoint, a little crooked
    g.save();
    g.translate(L.x + 10.5, L.y + 11.4);
    g.rotate(-0.018);
    g.fillStyle = "#1f3b8c";
    g.globalAlpha = 0.92;
    g.textAlign = "left";
    g.font = '600 7.2px "Caveat", cursive';
    g.fillText(this.label, 0, 0, L.w - 14);
    g.restore();
    // paper fibre
    g.globalCompositeOperation = "multiply";
    g.globalAlpha = 0.12;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = g.createPattern(this.grain[1], "repeat");
    g.fillRect(0, 0, c.width, c.height);
    g.restore();
    g.setTransform(this.scale, 0, 0, this.scale, 0, 0);

    // the clear window: a tint, a moulded rim, printed footage marks and glare
    g.save();
    rrect(g, WIN.x, WIN.y, WIN.w, WIN.h, WIN.r);
    g.clip();
    g.fillStyle = "rgba(70,60,50,0.10)";
    g.fillRect(WIN.x, WIN.y, WIN.w, WIN.h);
    g.strokeStyle = "rgba(235,230,220,0.28)";
    g.lineWidth = 0.18;
    for (let i = 0; i <= 10; i++) {
      const x = W / 2 - 8 + i * 1.6;
      g.beginPath();
      g.moveTo(x, WIN.y + WIN.h - 2.2);
      g.lineTo(x, WIN.y + WIN.h - (i % 5 === 0 ? 4.2 : 3.2));
      g.stroke();
    }
    const glare = g.createLinearGradient(WIN.x, WIN.y, WIN.x + WIN.w * 0.6, WIN.y + WIN.h);
    glare.addColorStop(0, "rgba(255,255,255,0.20)");
    glare.addColorStop(0.35, "rgba(255,255,255,0.05)");
    glare.addColorStop(0.36, "rgba(255,255,255,0)");
    glare.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = glare;
    g.fillRect(WIN.x, WIN.y, WIN.w, WIN.h);
    g.fillStyle = "rgba(255,255,255,0.07)";
    g.beginPath();
    g.moveTo(WIN.x + WIN.w * 0.62, WIN.y);
    g.lineTo(WIN.x + WIN.w * 0.7, WIN.y);
    g.lineTo(WIN.x + WIN.w * 0.55, WIN.y + WIN.h);
    g.lineTo(WIN.x + WIN.w * 0.47, WIN.y + WIN.h);
    g.fill();
    g.restore();
    // rim: shadow along the top inside edge, light along the bottom
    rrect(g, WIN.x, WIN.y, WIN.w, WIN.h, WIN.r);
    const rim = g.createLinearGradient(0, WIN.y, 0, WIN.y + WIN.h);
    rim.addColorStop(0, "rgba(0,0,0,0.75)");
    rim.addColorStop(0.5, "rgba(0,0,0,0.2)");
    rim.addColorStop(1, "rgba(255,255,255,0.35)");
    g.strokeStyle = rim;
    g.lineWidth = 0.6;
    g.stroke();
    return c;
  }

  // ------------------------------------------------------------ what moves

  // Pack radii for how much of the side has played, keeping the tape's length.
  packs() {
    const full = PACK_MAX * PACK_MAX - HUB_R * HUB_R;
    return [Math.sqrt(HUB_R * HUB_R + full * (1 - this.played)), Math.sqrt(HUB_R * HUB_R + full * this.played)];
  }

  drawPack(g, cx, R) {
    if (R <= HUB_R + 0.05) return;
    const t = this.packTexture;
    g.save();
    g.beginPath();
    g.arc(cx, HUB_Y, R, 0, Math.PI * 2);
    g.clip();
    g.drawImage(t.canvas, cx - t.size / 2, HUB_Y - t.size / 2, t.size, t.size);
    // satin sheen: tape packs catch the light in a soft band (it stays with the light)
    const sheen = g.createLinearGradient(cx - R, HUB_Y - R, cx + R, HUB_Y + R);
    sheen.addColorStop(0, "rgba(255,220,190,0.00)");
    sheen.addColorStop(0.32, "rgba(255,220,190,0.16)");
    sheen.addColorStop(0.42, "rgba(255,220,190,0.02)");
    sheen.addColorStop(0.7, "rgba(0,0,0,0.0)");
    sheen.addColorStop(1, "rgba(0,0,0,0.35)");
    g.fillStyle = sheen;
    g.fillRect(cx - R, HUB_Y - R, R * 2, R * 2);
    g.restore();
    g.strokeStyle = "rgba(0,0,0,0.6)";
    g.lineWidth = 0.25;
    g.beginPath();
    g.arc(cx, HUB_Y, R, 0, Math.PI * 2);
    g.stroke();
  }

  // A white nylon hub: the spool the tape winds on, its leader clamp, and the
  // toothed bore with the deck's dark spindle turning it.
  drawHub(g, cx, angle) {
    g.save();
    g.translate(cx, HUB_Y);
    // spool face (fixed light, so drawn before rotating)
    const face = g.createRadialGradient(-3, -4, 1, 0, 0, HUB_R);
    face.addColorStop(0, "#f7f3ea");
    face.addColorStop(0.7, "#e2dccf");
    face.addColorStop(1, "#bdb5a5");
    g.fillStyle = face;
    g.beginPath();
    g.arc(0, 0, HUB_R, 0, Math.PI * 2);
    g.fill();
    g.rotate(angle);
    // moulded ribs and the leader clamp: these show the hub turning
    g.strokeStyle = "rgba(120,110,95,0.35)";
    g.lineWidth = 0.22;
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      g.beginPath();
      g.moveTo(Math.cos(a) * 5.6, Math.sin(a) * 5.6);
      g.lineTo(Math.cos(a) * 9.6, Math.sin(a) * 9.6);
      g.stroke();
    }
    g.fillStyle = "#cfc7b6";
    g.fillRect(-1.3, -HUB_R + 0.25, 2.6, 2.4);
    g.strokeStyle = "rgba(90,80,65,0.6)";
    g.strokeRect(-1.3, -HUB_R + 0.25, 2.6, 2.4);
    g.beginPath();
    g.arc(0, 0, 5.4, 0, Math.PI * 2);
    g.strokeStyle = "rgba(110,100,85,0.45)";
    g.lineWidth = 0.3;
    g.stroke();
    // the bore
    g.fillStyle = "#0b0a09";
    g.beginPath();
    g.arc(0, 0, 4.3, 0, Math.PI * 2);
    g.fill();
    // six teeth reaching inwards
    g.fillStyle = "#ece6da";
    for (let i = 0; i < 6; i++) {
      g.save();
      g.rotate((i * Math.PI) / 3);
      g.beginPath();
      g.moveTo(-0.55, -4.4);
      g.lineTo(0.55, -4.4);
      g.lineTo(0.35, -3.05);
      g.lineTo(-0.35, -3.05);
      g.fill();
      g.restore();
    }
    // the deck's spindle, dark metal with three keys
    const sp = g.createRadialGradient(-0.8, -0.8, 0.1, 0, 0, 2.6);
    sp.addColorStop(0, "#6b6862");
    sp.addColorStop(1, "#1d1c1a");
    g.fillStyle = sp;
    g.beginPath();
    g.arc(0, 0, 2.4, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#2a2926";
    for (let i = 0; i < 3; i++) {
      g.save();
      g.rotate((i * 2 * Math.PI) / 3 + Math.PI / 6);
      g.fillRect(-0.45, -3.0, 0.9, 1.0);
      g.restore();
    }
    g.fillStyle = "#0e0d0c";
    g.beginPath();
    g.arc(0, 0, 0.7, 0, Math.PI * 2);
    g.fill();
    g.restore();
    // the hub's rim, in the fixed light
    g.strokeStyle = "rgba(60,52,40,0.55)";
    g.lineWidth = 0.3;
    g.beginPath();
    g.arc(cx, HUB_Y, HUB_R, 0, Math.PI * 2);
    g.stroke();
  }

  drawFrame(force = false) {
    const g = this.g;
    const now = performance.now();
    if (this.running) {
      const dt = Math.min(0.1, (now - (this.last || now)) / 1000);
      const [rl, rr] = this.packs();
      // Clockwise, at true tape speed: angular speed is tape speed over pack radius.
      this.angles[0] += (TAPE_SPEED / rl) * dt;
      this.angles[1] += (TAPE_SPEED / rr) * dt;
    }
    this.last = now;
    const s = this.scale;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.drawImage(this.back, 0, 0);
    g.setTransform(s, 0, 0, s, 0, 0);
    // reels, seen through the window
    g.save();
    rrect(g, WIN.x, WIN.y, WIN.w, WIN.h, WIN.r);
    g.clip();
    const [rl, rr] = this.packs();
    const lx = W / 2 - HUB_GAP / 2;
    const rx = W / 2 + HUB_GAP / 2;
    // the tape between the packs, running low across the window towards the heads
    g.strokeStyle = "#3a2619";
    g.lineWidth = 0.35;
    g.beginPath();
    g.moveTo(lx + 2, HUB_Y + rl);
    g.lineTo(W / 2 - 14, WIN.y + WIN.h + 2);
    g.moveTo(rx - 2, HUB_Y + rr);
    g.lineTo(W / 2 + 14, WIN.y + WIN.h + 2);
    g.stroke();
    this.drawPack(g, lx, rl);
    this.drawPack(g, rx, rr);
    this.drawHub(g, lx, this.angles[0]);
    this.drawHub(g, rx, this.angles[1]);
    g.restore();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.front, 0, 0);
    // light falling across the whole cassette, and film grain that moves
    const v = g.createRadialGradient(this.canvas.width * 0.32, this.canvas.height * 0.2, 0, this.canvas.width * 0.5, this.canvas.height * 0.5, this.canvas.width * 0.75);
    v.addColorStop(0, "rgba(255,240,220,0.06)");
    v.addColorStop(0.6, "rgba(0,0,0,0)");
    v.addColorStop(1, "rgba(0,0,0,0.38)");
    g.fillStyle = v;
    g.fillRect(0, 0, this.canvas.width, this.canvas.height);
    if (force || now - this.lastGrain > 70) {
      this.grainIndex = (this.grainIndex + 1) % this.grain.length;
      this.lastGrain = now;
      this.grainOffset = [Math.floor(Math.random() * 192), Math.floor(Math.random() * 192)];
    }
    g.save();
    g.globalAlpha = 0.07;
    g.globalCompositeOperation = "overlay";
    g.translate(-this.grainOffset[0], -this.grainOffset[1]);
    g.fillStyle = g.createPattern(this.grain[this.grainIndex], "repeat");
    g.fillRect(0, 0, this.canvas.width + 192, this.canvas.height + 192);
    g.restore();
  }

  loop() {
    if (this.raf) return;
    const tick = () => {
      this.raf = null;
      if (!this.canvas.isConnected) return;
      this.drawFrame();
      // Keep drawing while the tape runs (and for the grain); otherwise rest.
      if (this.running) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
}

// ---------------------------------------------------------------- the recorder's materials
//
// Small tiles drawn once and used as CSS backgrounds, so the recorder around the
// cassette reads as moulded plastic and brushed aluminium rather than flat colour.
export function deckTextures() {
  const dpr = 2;
  const make = (w, h, draw) => {
    const c = document.createElement("canvas");
    c.width = w * dpr;
    c.height = h * dpr;
    const g = c.getContext("2d");
    g.scale(dpr, dpr);
    draw(g, w, h);
    return c.toDataURL("image/png");
  };
  const r = rand(23);

  // Textured black plastic: a soft stipple (low-frequency bumps) with fine noise on top.
  const plastic = make(120, 120, (g, w, h) => {
    g.fillStyle = "#808080";
    g.fillRect(0, 0, w, h);
    g.imageSmoothingEnabled = true;
    g.globalAlpha = 0.22;
    g.drawImage(noiseCanvas(60, { seed: 31 }), 0, 0, w, h);
    g.globalAlpha = 0.18;
    g.drawImage(noiseCanvas(240, { seed: 37 }), 0, 0, w, h);
  });

  // Brushed aluminium: every line slightly different, with longer streaks.
  const metal = make(360, 80, (g, w, h) => {
    g.fillStyle = "#808080";
    g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 0.5) {
      const v = 128 + (r() - 0.5) * 34;
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(0, y, w, 0.5);
    }
    for (let i = 0; i < 260; i++) {
      const v = r() > 0.5 ? 255 : 0;
      g.fillStyle = `rgba(${v},${v},${v},${0.05 + r() * 0.12})`;
      const len = 20 + r() * 160;
      const x = r() * w;
      const y = r() * h;
      g.fillRect(x, y, len, 0.5);
      if (x + len > w) g.fillRect(x - w, y, len, 0.5); // wraps, so the tile repeats cleanly
    }
  });

  // One speaker slot moulded into the plastic, lit from above: the top wall in shadow,
  // the bottom wall catching the light, a glint on the edge below.
  const grille = make(19, 11, (g) => {
    g.fillStyle = "#211f1d";
    g.fillRect(0, 0, 19, 11);
    g.fillStyle = "rgba(255,255,255,0.05)";
    g.fillRect(0, 0, 19, 0.6);
    const x = 2, y = 2.6, w = 14.5, h = 5;
    g.beginPath();
    g.roundRect(x, y, w, h, 2.4);
    const depth = g.createLinearGradient(0, y, 0, y + h);
    depth.addColorStop(0, "#000");
    depth.addColorStop(0.65, "#060505");
    depth.addColorStop(1, "#2c2926");
    g.fillStyle = depth;
    g.fill();
    g.strokeStyle = "rgba(255,255,255,0.10)";
    g.lineWidth = 0.5;
    g.beginPath();
    g.moveTo(x + 2, y + h + 0.5);
    g.lineTo(x + w - 2, y + h + 0.5);
    g.stroke();
    g.strokeStyle = "rgba(0,0,0,0.55)";
    g.beginPath();
    g.moveTo(x + 2, y - 0.4);
    g.lineTo(x + w - 2, y - 0.4);
    g.stroke();
  });

  return { plastic, metal, grille };
}
