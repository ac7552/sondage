// The cassette in the recorder, as a real object: modelled in millimetres on a compact
// cassette and lit like a photograph (three.js, WebGL).
//
// A hollow shell of two halves, a clear window in each, the tape packs and white
// toothed hubs inside on the deck's dark spindles, a paper label on each face (Side A
// on the front, Side B on the back), five screws and the raised edge with the head
// and capstan openings. Lit by a soft key light with real shadows and a room's
// reflections, so the window glints and the plastic has depth.
//
// It behaves like a tape: the tape moves from one reel to the other as a side plays
// (keeping its length), both hubs turn clockwise at the speed tape really runs, the
// emptier reel faster; and turning to Side B turns the cassette over, so the reel
// that filled up during Side A is now the full one on the left.
//
// Same use as cassette.js: new Cassette3D(canvas, { label }), .set({ side, played,
// running, label }). If WebGL isn't available, the caller uses the 2D drawing instead.

import * as THREE from "./vendor/three/three.module.js";
import { RoomEnvironment } from "./vendor/three/RoomEnvironment.js";

const W = 100.4, H = 63.8, T = 12; // mm
const HUB_GAP = 42.5;
const HUB_Y = H / 2 - 28.6; // hub centres, from the cassette's centre
const HUB_R = 10.8;
const PACK_MAX = 22.5;
const TAPE_SPEED = 47.6; // mm/s
const WIN = { w: 62, h: 18.8, r: 9.4, y: HUB_Y };
const LABEL = { w: W - 11.2, h: 41.4, y: H / 2 - (4.2 + 41.4 / 2) };
const PLATE = 1.2; // each half's face
const PX = 14; // texture pixels per mm

export const CASSETTE = { W: 100.4, H: 63.8, T: 12 };
export const rand = (seed) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

export function roundedRect(shape, x, y, w, h, r) {
  shape.moveTo(x + r, y);
  shape.lineTo(x + w - r, y);
  shape.quadraticCurveTo(x + w, y, x + w, y + r);
  shape.lineTo(x + w, y + h - r);
  shape.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  shape.lineTo(x + r, y + h);
  shape.quadraticCurveTo(x, y + h, x, y + h - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);
  return shape;
}
export const rr = (x, y, w, h, r) => roundedRect(new THREE.Shape(), x, y, w, h, r);
export const rrPath = (x, y, w, h, r) => roundedRect(new THREE.Path(), x, y, w, h, r);

export function canvasTexture(wmm, hmm, draw, { srgb = true } = {}) {
  const c = document.createElement("canvas");
  c.width = Math.round(wmm * PX);
  c.height = Math.round(hmm * PX);
  const g = c.getContext("2d");
  g.scale(PX, PX);
  draw(g, wmm, hmm);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function noise(g, w, h, { alpha = 0.06, size = 0.08, seed = 3, dark = true } = {}) {
  const r = rand(seed);
  const n = Math.floor((w * h) / (size * size) / 9);
  for (let i = 0; i < n; i++) {
    const v = r();
    g.fillStyle = dark ? `rgba(60,45,25,${v * alpha})` : `rgba(255,255,255,${v * alpha})`;
    g.fillRect(r() * w, r() * h, size * (0.5 + r()), size * (0.5 + r()));
  }
}

// The paper label, with the window cut out (transparent there).
function labelTexture(side, text) {
  return canvasTexture(LABEL.w, LABEL.h, (g, w, h) => {
    // paper, a little aged towards the edges
    const paper = g.createRadialGradient(w * 0.4, h * 0.35, 2, w / 2, h / 2, w * 0.7);
    paper.addColorStop(0, "#f2e9d4");
    paper.addColorStop(1, "#e2d4b6");
    g.fillStyle = paper;
    g.fillRect(0, 0, w, h);
    noise(g, w, h, { alpha: 0.12, size: 0.12, seed: side === "A" ? 7 : 9 });
    // ruled writing lines
    g.strokeStyle = "rgba(118,96,66,0.30)";
    g.lineWidth = 0.13;
    for (let y = 12; y < h - 6; y += 3.3) {
      g.beginPath();
      g.moveTo(1.5, y);
      g.lineTo(w - 1.5, y);
      g.stroke();
    }
    // printed colour bands at the bottom, slightly off-register as real printing is
    const bands = [["#a6412a", 0, 0.42], ["#cc7d2c", 0.42, 0.72], ["#d9b35f", 0.72, 1]];
    for (const [col, a, b] of bands) {
      g.fillStyle = col;
      g.fillRect(w * a, h - 4.6, w * (b - a) + 0.05, 4.6);
    }
    g.fillStyle = "rgba(255,248,232,0.92)";
    g.font = '1.4px "Michroma", sans-serif';
    g.textBaseline = "middle";
    g.textAlign = "center";
    g.fillText("H I G H   B I A S", w * 0.21, h - 2.25);
    g.fillText("C H R O M E", w * 0.57, h - 2.25);
    g.fillText("T Y P E   I I", w * 0.86, h - 2.25);
    g.fillStyle = "#3a322a";
    g.textAlign = "left";
    g.font = '2.0px "Michroma", sans-serif';
    g.fillText("S O N D A G E", 2.2, 3.2);
    g.textAlign = "right";
    g.font = '2.3px "Michroma", sans-serif';
    g.fillText("C·46", w - 2.2, 3.3);
    g.fillStyle = "#2b2520";
    g.fillRect(2.2, 5.8, 6.2, 6.2);
    g.fillStyle = "#f2e9d4";
    g.textAlign = "center";
    g.font = '3.8px "Michroma", sans-serif';
    g.fillText(side, 5.3, 9.05);
    // hand-written in blue ballpoint, a little crooked, ink a little uneven
    g.save();
    g.translate(10.5, 11.2);
    g.rotate(-0.02);
    g.fillStyle = "#213d8f";
    g.globalAlpha = 0.9;
    g.textAlign = "left";
    g.font = '600 7.2px "Caveat", cursive';
    g.fillText(text, 0, 0, w - 14);
    g.restore();
    // the window, cut out
    g.globalCompositeOperation = "destination-out";
    g.beginPath();
    const wx = w / 2 - (WIN.w + 2.4) / 2;
    const wy = h / 2 - (WIN.y - LABEL.y) - (WIN.h + 2.4) / 2;
    g.roundRect(wx, wy, WIN.w + 2.4, WIN.h + 2.4, WIN.r + 1.2);
    g.fill();
  });
}

// The face of a white nylon hub: ribs, the leader clamp, the toothed bore and the
// deck's dark spindle in it.
function hubTexture() {
  const d = HUB_R * 2;
  return canvasTexture(d, d, (g) => {
    g.translate(HUB_R, HUB_R);
    const face = g.createRadialGradient(-3, -3, 1, 0, 0, HUB_R);
    face.addColorStop(0, "#fbf8f1");
    face.addColorStop(0.75, "#e6e0d3");
    face.addColorStop(1, "#c9c1b0");
    g.fillStyle = face;
    g.beginPath();
    g.arc(0, 0, HUB_R, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "rgba(120,110,95,0.4)";
    g.lineWidth = 0.22;
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      g.beginPath();
      g.moveTo(Math.cos(a) * 5.8, Math.sin(a) * 5.8);
      g.lineTo(Math.cos(a) * 9.8, Math.sin(a) * 9.8);
      g.stroke();
    }
    g.beginPath();
    g.arc(0, 0, 5.5, 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = "#d2cab8";
    g.fillRect(-1.3, -HUB_R + 0.3, 2.6, 2.4);
    g.strokeStyle = "rgba(90,80,65,0.6)";
    g.strokeRect(-1.3, -HUB_R + 0.3, 2.6, 2.4);
    g.fillStyle = "#0a0908";
    g.beginPath();
    g.arc(0, 0, 4.3, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#efe9de";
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
    const sp = g.createRadialGradient(-0.8, -0.8, 0.1, 0, 0, 2.6);
    sp.addColorStop(0, "#7a7770");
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
  });
}

// Tape wound on a reel: fine uneven layers. (Mapped onto a disc of the full size.)
function packTexture() {
  return canvasTexture(PACK_MAX * 2, PACK_MAX * 2, (g) => {
    const r = rand(5);
    g.translate(PACK_MAX, PACK_MAX);
    g.fillStyle = "#2c1d13";
    g.fillRect(-PACK_MAX, -PACK_MAX, PACK_MAX * 2, PACK_MAX * 2);
    for (let rad = 2; rad < PACK_MAX; rad += 0.06) {
      const v = r();
      g.strokeStyle = v > 0.5 ? `rgba(130,92,62,${(v - 0.5) * 0.4})` : `rgba(6,4,2,${(0.5 - v) * 0.55})`;
      g.lineWidth = 0.04 + r() * 0.05;
      g.beginPath();
      g.arc(0, 0, rad, 0, Math.PI * 2);
      g.stroke();
    }
  });
}

// Footage marks printed on the clear window.
function windowMarks() {
  return canvasTexture(WIN.w, WIN.h, (g, w, h) => {
    g.strokeStyle = "rgba(240,236,226,0.55)";
    g.lineWidth = 0.18;
    for (let i = 0; i <= 10; i++) {
      const x = w / 2 - 8 + i * 1.6;
      g.beginPath();
      g.moveTo(x, h - 2.2);
      g.lineTo(x, h - (i % 5 === 0 ? 4.2 : 3.2));
      g.stroke();
    }
  });
}

// Fine moulding texture for the plastic: a bump map.
export function moulding() {
  return canvasTexture(20, 20, (g) => {
    g.fillStyle = "#808080";
    g.fillRect(0, 0, 20, 20);
    noise(g, 20, 20, { alpha: 0.5, size: 0.1, seed: 13, dark: true });
    noise(g, 20, 20, { alpha: 0.4, size: 0.1, seed: 17, dark: false });
  }, { srgb: false });
}

export class Cassette3D {
  static supported() {
    try {
      const c = document.createElement("canvas");
      return !!(c.getContext("webgl2") || c.getContext("webgl"));
    } catch {
      return false;
    }
  }

  // setting: "deck" (in the recorder's compartment, the default) or "desk" (on its own,
  // for a scene that places it: see save-scene.js).
  constructor(canvas, { label = "", side = "A", setting = "deck" } = {}) {
    this.setting = setting;
    this.canvas = canvas;
    this.label = label;
    this.side = side;
    this.played = 0;
    this.running = false;
    this.angle = [0.4, 1.9]; // the two hubs, in the cassette's own frame
    this.turn = side === "B" ? 1 : 0; // 0: Side A faces up; 1: turned over
    this.turnFrom = this.turn;
    this.turnStart = 0;

    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" }));
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.95;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;

    const scene = (this.scene = new THREE.Scene());
    const pmrem = new THREE.PMREMGenerator(r);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.32;

    // Looking down at the cassette from a little above and to the left, as you would
    // into a recorder on the table: its edge and thickness show.
    this.camera = new THREE.PerspectiveCamera(21, 1.8, 50, 1000);
    this.camera.position.set(-9, 56, 162);
    this.camera.lookAt(0, 0.5, 0);

    // light: a soft key from the upper left, a dim fill
    const key = (this.key = new THREE.DirectionalLight(0xfff1de, 3.1));
    key.position.set(-90, 120, 160);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, { left: -80, right: 80, top: 60, bottom: -60, near: 50, far: 400 });
    key.shadow.radius = 6;
    key.shadow.bias = -0.0004;
    scene.add(key);
    scene.add(new THREE.HemisphereLight(0xfff4e6, 0x2a2018, 0.22));

    // the compartment the cassette lies in
    if (setting === "deck") {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(400, 300), new THREE.MeshStandardMaterial({ color: 0x0d0c0b, roughness: 0.9 }));
      wall.position.z = -T / 2 - 3;
      wall.receiveShadow = true;
      scene.add(wall);
    }

    this.bump = moulding();
    this.bump.wrapS = this.bump.wrapT = THREE.RepeatWrapping;
    this.bump.repeat.set(0.12, 0.12);
    this.group = new THREE.Group();
    // The holder is what a scene moves around; the group inside it is turned over for Side B.
    this.holder = new THREE.Group();
    this.holder.add(this.group);
    scene.add(this.holder);
    this.build();
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    // Labels are lettered in the bundled faces: draw them again once those are ready.
    Promise.all([document.fonts.load('600 20px "Caveat"'), document.fonts.load('10px "Michroma"')]).then(() => this.relabel(), () => {});
    this.render();
  }

  build() {
    const g = this.group;
    const shellMat = new THREE.MeshPhysicalMaterial({ color: 0x0e0d0c, roughness: 0.42, clearcoat: 0.55, clearcoatRoughness: 0.32, bumpMap: this.bump, bumpScale: 0.05 });
    const outline = () => rr(-W / 2, -H / 2, W, H, 2.6);

    // each half's face, with its window
    const faceShape = outline();
    faceShape.holes.push(rrPath(-WIN.w / 2, WIN.y - WIN.h / 2, WIN.w, WIN.h, WIN.r));
    const faceGeo = new THREE.ExtrudeGeometry(faceShape, { depth: PLATE, bevelEnabled: true, bevelThickness: 0.35, bevelSize: 0.35, bevelSegments: 2, curveSegments: 28 });
    for (const z of [T / 2 - PLATE, -T / 2]) {
      const m = new THREE.Mesh(faceGeo, shellMat);
      m.position.z = z;
      m.castShadow = m.receiveShadow = true;
      g.add(m);
    }
    // the walls between them
    const ring = outline();
    ring.holes.push(rrPath(-W / 2 + 1.4, -H / 2 + 1.4, W - 2.8, H - 2.8, 1.4));
    const walls = new THREE.Mesh(new THREE.ExtrudeGeometry(ring, { depth: T - 2 * PLATE, bevelEnabled: false, curveSegments: 28 }), shellMat);
    walls.position.z = -T / 2 + PLATE;
    walls.castShadow = true;
    g.add(walls);
    // the dark inside, between the reels
    const inside = new THREE.Mesh(new THREE.PlaneGeometry(W - 3, H - 3), new THREE.MeshStandardMaterial({ color: 0x0c0b0a, roughness: 0.9 }));
    inside.position.z = -0.1;
    inside.material.side = THREE.DoubleSide;
    g.add(inside);

    // the raised edge along the bottom, with the openings for heads and capstans
    const lip = new THREE.Shape();
    const top = H / 2 - 48.6, bottom = -H / 2;
    lip.moveTo(-(W / 2 - 17), top);
    lip.lineTo(W / 2 - 17, top);
    lip.lineTo(W / 2 - 12.5, bottom);
    lip.lineTo(-(W / 2 - 12.5), bottom);
    lip.closePath();
    const hy = H / 2 - 56.6;
    for (const x of [-(W / 2 - 26.4), W / 2 - 26.4]) lip.holes.push(new THREE.Path().absarc(x, hy, 1.45, 0, Math.PI * 2, true));
    for (const x of [-(W / 2 - 38.5), W / 2 - 38.5]) lip.holes.push(rrPath(x - 1.1, hy - 1.7, 2.2, 3.4, 0.4));
    const lipGeo = new THREE.ExtrudeGeometry(lip, { depth: 0.8, bevelEnabled: true, bevelThickness: 0.25, bevelSize: 0.25, bevelSegments: 2, curveSegments: 16 });
    for (const [z, flip] of [[T / 2, false], [-T / 2, true]]) {
      const m = new THREE.Mesh(lipGeo, shellMat);
      m.position.z = z;
      if (flip) m.rotation.y = Math.PI, m.position.z = -T / 2;
      m.castShadow = m.receiveShadow = true;
      g.add(m);
    }
    // the tape across the bottom openings, and the felt pad
    const tape = new THREE.Mesh(new THREE.BoxGeometry(W - 26, 1.3, 3.8), new THREE.MeshStandardMaterial({ color: 0x3a2518, roughness: 0.4 }));
    tape.position.set(0, -H / 2 + 1.9, 0);
    g.add(tape);

    // screws on the front half; their holes show on the back
    const screwMat = new THREE.MeshStandardMaterial({ color: 0xb9b5ac, metalness: 1, roughness: 0.32 });
    const slotMat = new THREE.MeshStandardMaterial({ color: 0x1a1917, roughness: 0.8 });
    const screw = new THREE.CylinderGeometry(1.6, 1.6, 0.5, 32);
    const slot = new THREE.BoxGeometry(2.0, 0.42, 0.3);
    const FACE = T / 2 + 0.35; // the faces' outer surface (their bevel stands 0.35 mm proud)
    const LIP = T / 2 + 1.05; // the raised edge's surface
    for (const [x, y, onLip] of [[-45.6, 27.3], [45.6, 27.3], [-45.6, -19.6], [45.6, -19.6], [0, -21.1, true]]) {
      const z = (onLip ? LIP : FACE) + 0.2;
      const s = new THREE.Mesh(screw, screwMat);
      s.rotation.x = Math.PI / 2;
      s.position.set(x, y, z);
      s.castShadow = true;
      g.add(s);
      for (const a of [0.3, 0.3 + Math.PI / 2]) {
        const sl = new THREE.Mesh(slot, slotMat);
        sl.position.set(x, y, z + 0.18);
        sl.rotation.z = a;
        g.add(sl);
      }
      const hole = new THREE.Mesh(new THREE.CircleGeometry(1.5, 24), slotMat);
      hole.position.set(x, y, -((onLip ? LIP : FACE) + 0.01));
      hole.rotation.y = Math.PI;
      g.add(hole);
    }

    // labels, front (A) and back (B)
    this.labelMats = {};
    for (const [sideName, z, rot] of [["A", T / 2 + 0.38, 0], ["B", -T / 2 - 0.38, Math.PI]]) {
      const mat = new THREE.MeshStandardMaterial({ map: labelTexture(sideName, this.label), transparent: true, alphaTest: 0.5, roughness: 0.88, bumpMap: this.bump, bumpScale: 0.02 });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(LABEL.w, LABEL.h), mat);
      m.position.set(0, LABEL.y, z);
      m.rotation.y = rot;
      m.receiveShadow = true;
      g.add(m);
      this.labelMats[sideName] = mat;
    }

    // clear windows, with footage marks
    const glass = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.2, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 2.6, depthWrite: false });
    const winGeo = new THREE.ShapeGeometry(rr(-WIN.w / 2, -WIN.h / 2, WIN.w, WIN.h, WIN.r), 24);
    const marks = new THREE.MeshBasicMaterial({ map: windowMarks(), transparent: true, depthWrite: false });
    for (const [z, rot] of [[T / 2 - 0.4, 0], [-T / 2 + 0.4, Math.PI]]) {
      const w = new THREE.Mesh(winGeo, glass);
      w.position.set(0, WIN.y, z);
      w.rotation.y = rot;
      w.renderOrder = 2;
      g.add(w);
      const mk = new THREE.Mesh(new THREE.PlaneGeometry(WIN.w, WIN.h), marks);
      mk.position.set(0, WIN.y, z + (rot ? -0.02 : 0.02));
      mk.rotation.y = rot;
      mk.renderOrder = 3;
      g.add(mk);
    }

    // inside: the tape packs and the hubs
    const packMat = new THREE.MeshPhysicalMaterial({ map: packTexture(), roughness: 0.32, clearcoat: 0.3, clearcoatRoughness: 0.3, sheen: 0.4, sheenColor: 0x8a5a3a });
    const packSide = new THREE.MeshStandardMaterial({ color: 0x2b1b12, roughness: 0.5 });
    const packGeo = new THREE.CylinderGeometry(1, 1, 3.8, 96);
    const hubMat = new THREE.MeshStandardMaterial({ map: hubTexture(), roughness: 0.45 });
    const hubSide = new THREE.MeshStandardMaterial({ color: 0xe3ddd0, roughness: 0.5 });
    const hubGeo = new THREE.CylinderGeometry(HUB_R, HUB_R, 7.6, 64);
    this.packs = [];
    this.hubs = [];
    for (const x of [-HUB_GAP / 2, HUB_GAP / 2]) {
      const p = new THREE.Mesh(packGeo, [packSide, packMat, packMat]);
      p.rotation.x = Math.PI / 2;
      p.position.set(x, HUB_Y, 0);
      p.castShadow = p.receiveShadow = true;
      g.add(p);
      this.packs.push(p);
      const h = new THREE.Mesh(hubGeo, [hubSide, hubMat, hubMat]);
      h.rotation.x = Math.PI / 2;
      h.position.set(x, HUB_Y, 0);
      h.receiveShadow = true;
      g.add(h);
      this.hubs.push(h);
    }
    this.place();
  }

  relabel() {
    for (const s of ["A", "B"]) {
      this.labelMats[s].map.dispose();
      this.labelMats[s].map = labelTexture(s, this.label);
      this.labelMats[s].needsUpdate = true;
    }
    this.render();
  }

  resize() {
    const w = this.canvas.clientWidth || 380, h = this.canvas.clientHeight || 210;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  // Pack sizes and hub angles for the current side and how far it has played.
  // The cassette's own left reel feeds Side A; turned over, its right reel feeds Side B.
  place() {
    const full = PACK_MAX * PACK_MAX - HUB_R * HUB_R;
    const feeding = Math.sqrt(HUB_R * HUB_R + full * (1 - this.played));
    const taking = Math.sqrt(HUB_R * HUB_R + full * this.played);
    const [left, right] = this.side === "B" ? [taking, feeding] : [feeding, taking];
    this.packs[0].scale.set(left, 1, left);
    this.packs[1].scale.set(right, 1, right);
    this.radii = [left, right];
  }

  set({ label, side, played, running }) {
    if (label !== undefined && label !== this.label) {
      this.label = label;
      this.relabel();
    }
    if (played !== undefined) this.played = Math.min(1, Math.max(0, played));
    if (side !== undefined && side !== this.side) {
      this.side = side;
      // Turn the cassette over, as a hand would.
      this.turnFrom = this.turnNow();
      this.turnTo = side === "B" ? 1 : 0;
      this.turnStart = performance.now();
    }
    if (running !== undefined) this.running = running;
    this.place();
    this.loop();
  }

  turnNow() {
    if (this.turnTo === undefined) return this.turn;
    const t = Math.min(1, (performance.now() - this.turnStart) / 1100);
    const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    return this.turnFrom + (this.turnTo - this.turnFrom) * e;
  }

  render() {
    const now = performance.now();
    if (this.running) {
      const dt = Math.min(0.1, (now - (this.last || now)) / 1000);
      // Seen from the front, both reels turn clockwise; the cassette's own frame is
      // the other way round once it's turned over.
      const dir = this.side === "B" ? 1 : -1;
      this.angle[0] += dir * (TAPE_SPEED / this.radii[0]) * dt;
      this.angle[1] += dir * (TAPE_SPEED / this.radii[1]) * dt;
    }
    this.last = now;
    for (let i = 0; i < 2; i++) {
      this.hubs[i].rotation.y = this.angle[i];
      this.packs[i].rotation.y = this.angle[i];
    }
    const turn = this.turnNow();
    this.group.rotation.y = turn * Math.PI;
    // lifted a little while it turns, then set back down
    this.group.position.z = Math.sin(turn * Math.PI) * 18;
    this.group.rotation.x = -0.02;
    this.renderer.render(this.scene, this.camera);
    this.turning = this.turnTo !== undefined && Math.abs(turn - this.turnTo) > 1e-4;
    if (!this.turning && this.turnTo !== undefined) {
      this.turn = this.turnTo;
      this.turnTo = undefined;
    }
  }

  loop() {
    if (this.raf) return;
    // About 30 frames a second is smooth for turning reels and easy on older computers.
    const tick = (now) => {
      this.raf = null;
      if (!this.canvas.isConnected) return;
      if (this.turning || !this.lastFrame || now - this.lastFrame > 30) {
        this.lastFrame = now;
        this.render();
      }
      if (this.running || this.turning) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.renderer.dispose();
  }
}
