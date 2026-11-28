// What the Senior Fellow sees while a Sitting is saved: the cassette is ejected from
// the recorder, put in its clear case, the case's card is written by hand, and the
// case goes on top of the stack of earlier Sittings, spine out.
//
// Each motion stands for a real step and waits for it (go(stage)):
//   "stop"   the recording has stopped    → the door opens and the cassette rises out
//   "case"   it is saved on this computer → into the case; the lid closes
//   "label"  the Sitting record is written → the card is written: Sitting, name, date
//   "shelf"  the cloud copy is there      → the case goes onto the stack
// If a step is still waiting, the picture waits with it.
//
// Uses the 3D cassette (cassette3d.js) on a desk, lit the same way; draws nothing
// behind the objects, so they sit on the page with their own soft shadows.

import * as THREE from "./vendor/three/three.module.js";
import { Cassette3D, CASSETTE, rr, rrPath, canvasTexture, noise } from "./cassette3d.js";

const { W, H, T } = CASSETTE;
const CASE = { w: 110, d: 70, h: 8.5 }; // a Norelco case (110 × 70 × 17 mm), each half
const STAGES = ["start", "stop", "case", "label", "shelf"];
const DUR = { stop: 1700, case: 2300, label: 2200, shelf: 2100 };
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (t) => Math.min(1, Math.max(0, t));
const phase = (t, a, b) => ease(clamp01((t - a) / (b - a)));

// The case's card: a ruled paper insert, written in the same blue ballpoint, line by
// line as `written` goes from 0 to 1.
function cardTexture(lines, written) {
  return canvasTexture(100, 62, (g, w, h) => {
    const paper = g.createLinearGradient(0, 0, w, h);
    paper.addColorStop(0, "#f4ecd9");
    paper.addColorStop(1, "#e6d9bd");
    g.fillStyle = paper;
    g.fillRect(0, 0, w, h);
    noise(g, w, h, { alpha: 0.12, size: 0.12, seed: 21 });
    g.fillStyle = "#a6412a";
    g.fillRect(0, 0, w, 7);
    g.fillStyle = "#fff8e8";
    g.font = '2.3px "Michroma", sans-serif';
    g.textBaseline = "middle";
    g.fillText("S O N D A G E", 4, 3.6);
    g.textAlign = "right";
    g.fillText("C·46", w - 4, 3.6);
    g.textAlign = "left";
    g.strokeStyle = "rgba(118,96,66,0.32)";
    g.lineWidth = 0.15;
    for (let y = 19; y < h - 3; y += 8) {
      g.beginPath();
      g.moveTo(4, y);
      g.lineTo(w - 4, y);
      g.stroke();
    }
    // written a line at a time, left to right, as a pen would
    g.fillStyle = "#1a3384";
    g.font = '700 10px "Caveat", cursive';
    const per = 1 / lines.length;
    lines.forEach((text, i) => {
      const done = clamp01((written - i * per) / per);
      if (done <= 0) return;
      const y = 17.5 + i * 8;
      const full = g.measureText(text).width;
      g.save();
      g.beginPath();
      g.rect(5, y - 9, 6 + full * done, 12);
      g.clip();
      g.fillText(text, 6, y, w - 12);
      g.restore();
    });
  });
}

// The card's spine, seen when cases are stacked: SITTING 03 · ELEANOR · 28 NOV 2026.
function spineTexture(text, colour = "#a6412a") {
  return canvasTexture(CASE.w - 6, 11, (g, w, h) => {
    g.fillStyle = "#efe6d0";
    g.fillRect(0, 0, w, h);
    noise(g, w, h, { alpha: 0.12, size: 0.1, seed: text.length });
    g.fillStyle = colour;
    g.fillRect(0, 0, 9, h);
    g.fillStyle = "#213d8f";
    g.font = '600 7.6px "Caveat", cursive';
    g.textBaseline = "middle";
    g.fillText(text, 13, h / 2 + 0.6, w - 16);
  });
}

export class SaveScene {
  static supported() {
    return Cassette3D.supported();
  }

  // label: what's written on the cassette; card: lines for the case's card;
  // spine: the case's spine; earlier: spines of the Sittings already on the stack.
  constructor(canvas, { label, side = "B", card, spine, earlier = [] }) {
    this.canvas = canvas;
    this.cassette = new Cassette3D(canvas, { label, side, setting: "desk" });
    this.cassette.set({ played: 1, running: false }); // the side has played to the end
    this.three = this.cassette;
    const scene = this.cassette.scene;
    this.reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    // A wider view, looking down onto a table: recorder on the left, case in the
    // middle, the stack of Sittings on the right.
    const cam = this.cassette.camera;
    cam.fov = 19;
    cam.near = 20;
    cam.far = 2000;
    cam.position.set(-6, 270, 540);
    cam.lookAt(-4, 0, -34);
    cam.updateProjectionMatrix();
    const key = this.cassette.key;
    key.position.set(-160, 420, 260);
    Object.assign(key.shadow.camera, { left: -260, right: 260, top: 200, bottom: -200, near: 100, far: 1200 });
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.updateProjectionMatrix();
    scene.environmentIntensity = 0.45;

    // the table: only the shadows show, on the page itself
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(1400, 900), new THREE.ShadowMaterial({ opacity: 0.22 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    this.plastic = new THREE.MeshPhysicalMaterial({ color: 0x151413, roughness: 0.48, clearcoat: 0.4, clearcoatRoughness: 0.4 });
    this.clear = new THREE.MeshPhysicalMaterial({ color: 0xf4f6f8, roughness: 0.06, transparent: true, opacity: 0.22, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 2.2, depthWrite: false, side: THREE.DoubleSide });

    this.buildRecorder(scene);
    this.cardLines = card;
    this.buildCase(scene, spine);
    this.buildStack(scene, earlier);

    // the cassette starts lying in the recorder's well, face up
    this.cassette.holder.rotation.x = -Math.PI / 2;
    this.place(0);
    this.stage = 0; // index into STAGES that has been reached
    this.target = 0;
    this.t0 = 0;
    this.frame();
    Promise.all([document.fonts.load('600 20px "Caveat"'), document.fonts.load('10px "Michroma"')]).then(() => {
      this.setCard(this.written || 0);
      this.frame();
    }, () => {});
  }

  // The top of a portable recorder: moulded plastic with a well for the cassette,
  // under a smoked door hinged at the back.
  buildRecorder(scene) {
    const R = (this.rec = new THREE.Group());
    R.position.set(-175, 0, 0);
    scene.add(R);
    const top = rr(-75, -55, 150, 110, 8);
    top.holes.push(rrPath(-(W + 6) / 2, -(H + 6) / 2, W + 6, H + 6, 3));
    const body = new THREE.Mesh(new THREE.ExtrudeGeometry(top, { depth: 22, bevelEnabled: true, bevelThickness: 1.5, bevelSize: 1.5, bevelSegments: 3, curveSegments: 16 }), this.plastic);
    body.rotation.x = -Math.PI / 2;
    body.castShadow = body.receiveShadow = true;
    R.add(body);
    const well = new THREE.Mesh(new THREE.PlaneGeometry(W + 6, H + 6), new THREE.MeshStandardMaterial({ color: 0x0b0a09, roughness: 0.9 }));
    well.rotation.x = -Math.PI / 2;
    well.position.y = 6;
    well.receiveShadow = true;
    R.add(well);
    // the brushed metal strip along the front, with its four keys
    const metal = new THREE.MeshStandardMaterial({ color: 0xc9c8c2, metalness: 0.9, roughness: 0.38 });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(140, 1, 16), metal);
    strip.position.set(0, 23.4, 45);
    strip.receiveShadow = true;
    R.add(strip);
    const keyMat = new THREE.MeshStandardMaterial({ color: 0xeeede8, roughness: 0.35 });
    for (let i = 0; i < 4; i++) {
      const k = new THREE.Mesh(new THREE.BoxGeometry(22, 5, 11), keyMat);
      k.position.set(-39 + i * 26, 25.5, 47);
      k.castShadow = true;
      R.add(k);
    }
    const dot = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 0.4, 24), new THREE.MeshStandardMaterial({ color: 0xc3241a, roughness: 0.4 }));
    dot.position.set(-39, 28.1, 47);
    R.add(dot);
    // the door, hinged along the back edge of the well
    this.door = new THREE.Group();
    this.door.position.set(0, 22.4, -(H + 6) / 2);
    R.add(this.door);
    const smoke = new THREE.MeshPhysicalMaterial({ color: 0x3a2a1c, roughness: 0.08, transparent: true, opacity: 0.45, clearcoat: 1, envMapIntensity: 2, depthWrite: false, side: THREE.DoubleSide });
    const pane = new THREE.Mesh(new THREE.BoxGeometry(W + 8, 1.6, H + 8), smoke);
    pane.position.set(0, 0, (H + 6) / 2);
    this.door.add(pane);
  }

  // A clear plastic case, open, waiting; its card in the lid.
  buildCase(scene, spine) {
    const C = (this.case = new THREE.Group());
    C.position.set(5, 0, 30);
    scene.add(C);
    const half = () => {
      const g = new THREE.Group();
      const s = rr(-CASE.w / 2, -CASE.d / 2, CASE.w, CASE.d, 2.5);
      const box = new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: CASE.h, bevelEnabled: false, curveSegments: 12 }), this.clear);
      box.rotation.x = -Math.PI / 2;
      box.renderOrder = 4;
      g.add(box);
      return g;
    };
    this.base = half();
    C.add(this.base);
    // the black holder inside the base that grips the cassette
    const tray = new THREE.Mesh(new THREE.BoxGeometry(CASE.w - 8, 1.2, CASE.d - 8), new THREE.MeshStandardMaterial({ color: 0x121110, roughness: 0.6 }));
    tray.position.y = 0.8;
    tray.receiveShadow = true;
    C.add(tray);
    // the lid, hinged along the back (the spine side)
    this.lid = new THREE.Group();
    this.lid.position.set(0, CASE.h, -CASE.d / 2);
    C.add(this.lid);
    const lidBox = half();
    lidBox.position.set(0, 0, CASE.d / 2);
    this.lid.add(lidBox);
    this.cardMat = new THREE.MeshStandardMaterial({ map: cardTexture(this.cardLines, 0), roughness: 0.85 });
    const card = new THREE.Mesh(new THREE.PlaneGeometry(100, 62), this.cardMat);
    card.rotation.x = -Math.PI / 2;
    card.position.set(0, CASE.h - 0.5, CASE.d / 2);
    card.receiveShadow = true;
    this.lid.add(card);
    // the card's spine, seen along the front edge once the lid is shut
    const sp = new THREE.Mesh(new THREE.PlaneGeometry(CASE.w - 6, 11), new THREE.MeshStandardMaterial({ map: spineTexture(spine), roughness: 0.85 }));
    sp.position.set(0, CASE.h / 2 + 0.3, CASE.d + 0.2);
    sp.visible = false;
    this.lid.add(sp);
    this.spine = sp;
  }

  // Earlier Sittings, stacked, spines towards us.
  buildStack(scene, earlier) {
    const earlierNames = this.cardLines[1] || "";
    const S = (this.stack = new THREE.Group());
    S.position.set(185, 0, -10);
    scene.add(S);
    const colours = ["#a6412a", "#cc7d2c", "#d9b35f", "#6a7f5a"];
    earlier.forEach((text, i) => {
      const g = new THREE.Group();
      g.position.y = i * (CASE.h * 2 + 0.6);
      g.rotation.y = (i % 2 ? 1 : -1) * 0.025; // not perfectly squared up
      const box = new THREE.Mesh(new THREE.BoxGeometry(CASE.w, CASE.h * 2, CASE.d), this.clear);
      box.position.y = CASE.h;
      box.renderOrder = 4;
      g.add(box);
      const inner = new THREE.Mesh(new THREE.BoxGeometry(W, T, H), new THREE.MeshStandardMaterial({ color: 0x141312, roughness: 0.5 }));
      inner.position.y = CASE.h;
      inner.castShadow = true;
      g.add(inner);
      const sp = new THREE.Mesh(new THREE.PlaneGeometry(CASE.w - 6, 11), new THREE.MeshStandardMaterial({ map: spineTexture(text, colours[i % colours.length]), roughness: 0.85 }));
      sp.position.set(0, CASE.h, CASE.d / 2 + 0.2);
      g.add(sp);
      const top = new THREE.Mesh(new THREE.PlaneGeometry(100, 62), new THREE.MeshStandardMaterial({ map: cardTexture([text.split(" · ")[0], earlierNames, ""], 1), roughness: 0.85 }));
      top.rotation.x = -Math.PI / 2;
      top.position.y = CASE.h * 2 - 0.5;
      g.add(top);
      S.add(g);
    });
    this.stackTop = earlier.length * (CASE.h * 2 + 0.6);
  }

  setCard(written) {
    this.written = written;
    this.cardMat.map.dispose();
    this.cardMat.map = cardTexture(this.cardLines, written);
    this.cardMat.needsUpdate = true;
  }

  // Where everything is, for how far the stages have got: s goes 0 → 4, one per stage.
  place(s) {
    const h = this.cassette.holder;
    const lid = this.lid;
    const recPos = new THREE.Vector3(-175, 6 + T / 2, 0);
    const inCase = new THREE.Vector3(this.case.position.x, CASE.h - 0.4, this.case.position.z);
    // stop: the door swings up and back, the cassette rises out of the well
    const st = clamp01(s - 0);
    this.door.rotation.x = -1.95 * phase(st, 0, 0.55);
    const rise = phase(st, 0.35, 1);
    h.position.copy(recPos).add(new THREE.Vector3(0, 46 * rise, 10 * rise));
    h.rotation.set(-Math.PI / 2 + 0.35 * rise, 0, 0);
    // case: over to the case and down into it; then the lid comes down
    const cs = clamp01(s - 1);
    if (cs > 0) {
      const m = phase(cs, 0, 0.6);
      const up = recPos.clone().add(new THREE.Vector3(0, 46, 10));
      h.position.set(lerp(up.x, inCase.x, m), lerp(up.y, inCase.y, phase(cs, 0.3, 0.68)) + Math.sin(m * Math.PI) * 26, lerp(up.z, inCase.z, m));
      h.rotation.set(-Math.PI / 2 + 0.35 * (1 - phase(cs, 0.35, 0.68)), 0, 0.12 * Math.sin(m * Math.PI));
    }
    lid.rotation.x = -1.92 * (1 - phase(cs, 0.66, 1));
    this.spine.visible = cs >= 0.97;
    // the recorder's door shuts again behind it
    if (cs > 0) this.door.rotation.x = -1.95 * (1 - phase(cs, 0.45, 0.85));
    // label: the card is written (see frame)
    // shelf: the closed case lifts, turns round so its spine faces us, and goes on the stack
    const sh = clamp01(s - 3);
    if (sh > 0) {
      const m = phase(sh, 0, 1);
      const from = new THREE.Vector3(5, 0, 30);
      const to = new THREE.Vector3(this.stack.position.x, this.stackTop, this.stack.position.z);
      this.case.position.set(lerp(from.x, to.x, m), lerp(from.y, to.y, m) + Math.sin(m * Math.PI) * 40, lerp(from.z, to.z, m));
      // set down a little off square, as a hand would
      this.case.rotation.y = 0.03 * m;
      h.position.set(this.case.position.x, this.case.position.y + CASE.h - 0.4, this.case.position.z);
      h.rotation.set(-Math.PI / 2, 0, 0.03 * m);
    }
  }

  // Move on to `name` (and every stage before it), as soon as each finishes playing.
  go(name) {
    const i = STAGES.indexOf(name);
    if (i > this.target) this.target = i;
    this.frame();
  }

  frame() {
    if (this.raf) return;
    const tick = (now) => {
      this.raf = null;
      if (!this.canvas.isConnected) return;
      // play the next stage, if one is due
      if (this.playing === undefined && this.stage < this.target) {
        this.playing = this.stage + 1;
        this.t0 = now;
      }
      let s = this.stage;
      if (this.playing !== undefined) {
        const name = STAGES[this.playing];
        const t = this.reduced ? 1 : clamp01((now - this.t0) / DUR[name]);
        s = this.playing - 1 + t;
        if (name === "label") this.setCard(t);
        if (t >= 1) {
          this.stage = this.playing;
          this.playing = undefined;
        }
      }
      this.place(s);
      this.cassette.renderer.render(this.cassette.scene, this.cassette.camera);
      if (this.playing !== undefined || this.stage < this.target) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.cassette.destroy();
  }
}
