// Stand-in cameras for the end-to-end tests and screenshots, instead of Chrome's
// green test pattern: a person in a room, softly out of focus, as on a video call
// with the background blurred. No footage involved: each frame is computed here.
//
//   node make-camera.mjs            writes out/camera-fellow.y4m and out/camera-scholar.y4m
//
// Chrome and Electron play them through --use-file-for-fake-video-capture.
import fs from "node:fs";
import path from "node:path";

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), "out");
const W = 640, H = 360, FPS = 24, FRAMES = 72;

const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const SCENES = {
  // A living room in the evening: warm wall, a lamp, a window, a cardigan.
  fellow: {
    wallTop: [196, 170, 138], wallBottom: [120, 96, 74],
    lights: [{ x: 0.12, y: 0.32, r: 0.16, c: [255, 214, 150], a: 0.85 }, { x: 0.86, y: 0.22, r: 0.2, c: [214, 222, 226], a: 0.45 }],
    shelves: null,
    skin: [222, 176, 146], hair: [214, 210, 204], top: [118, 70, 66], collar: [236, 228, 214],
    cx: 0.5, headY: 0.4, headR: 0.17,
  },
  // A study: cooler light, books behind, a jacket.
  scholar: {
    wallTop: [170, 172, 168], wallBottom: [96, 98, 96],
    lights: [{ x: 0.82, y: 0.28, r: 0.18, c: [250, 236, 210], a: 0.6 }],
    shelves: [[120, 72, 54], [62, 86, 110], [150, 128, 80], [92, 60, 70], [70, 100, 80]],
    skin: [176, 128, 98], hair: [44, 36, 32], top: [52, 60, 76], collar: [220, 226, 232],
    cx: 0.47, headY: 0.39, headR: 0.165,
  },
};

function blur(rgb, r) {
  const tmp = new Float32Array(rgb.length);
  const pass = (src, dst, horizontal) => {
    const len = horizontal ? W : H, lines = horizontal ? H : W;
    for (let l = 0; l < lines; l++) {
      for (let ch = 0; ch < 3; ch++) {
        const at = (k) => (horizontal ? (l * W + Math.min(len - 1, Math.max(0, k))) : (Math.min(len - 1, Math.max(0, k)) * W + l)) * 3 + ch;
        let sum = 0;
        for (let k = -r; k <= r; k++) sum += src[at(k)];
        for (let k = 0; k < len; k++) {
          dst[at(k)] = sum / (2 * r + 1);
          sum += src[at(k + r + 1)] - src[at(k - r)];
        }
      }
    }
  };
  pass(rgb, tmp, true);
  pass(tmp, rgb, false);
}

function frame(scene, f) {
  const s = SCENES[scene];
  const t = (f / FRAMES) * Math.PI * 2;
  // A person sits still but not frozen: a slow sway and a breath.
  const cx = s.cx + Math.sin(t) * 0.006;
  const breathe = Math.sin(t * 2) * 0.004;
  const hy = s.headY + breathe;
  const rgb = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W, v = y / H, aspect = W / H;
      let c = mix(s.wallTop, s.wallBottom, v);
      if (s.shelves) {
        // Out-of-focus book spines on shelves.
        const row = Math.floor(v * 4);
        const col = Math.floor(u * 22 + row * 3.3);
        const book = s.shelves[(col * 7 + row * 3) % s.shelves.length];
        const inShelf = smooth(0.05, 0.25, (v * 4) % 1) * (1 - smooth(0.75, 0.95, (v * 4) % 1));
        c = mix(c, book, 0.35 * inShelf * (u < 0.3 || u > 0.68 ? 1 : 0.4));
      }
      for (const L of s.lights) {
        const d = Math.hypot((u - L.x) * aspect, v - L.y);
        c = mix(c, L.c, L.a * (1 - smooth(0, L.r, d)));
      }
      // A person, entirely out of focus (no features drawn: those look uncanny).
      const dx = (u - cx) * aspect;
      // shoulders: a wide soft ellipse rising from the bottom of the frame
      const sh = Math.hypot(dx / 0.66, (v - (hy + 0.72)) / 0.46);
      c = mix(c, s.top, 1 - smooth(0.92, 1.06, sh));
      // neck
      const neck = (1 - smooth(0.07, 0.12, Math.abs(dx))) * smooth(hy + 0.1, hy + 0.18, v) * (1 - smooth(hy + 0.28, hy + 0.36, v));
      c = mix(c, [s.skin[0] * 0.85, s.skin[1] * 0.85, s.skin[2] * 0.85], neck * 0.9);
      c = mix(c, s.collar, (1 - smooth(0.06, 0.16, Math.abs(dx))) * smooth(hy + 0.28, hy + 0.31, v) * (1 - smooth(hy + 0.34, hy + 0.42, v)) * 0.55);
      // head: an oval lit from the window side
      const hd = Math.hypot(dx / 0.78, (v - hy) / 1.0);
      const head = 1 - smooth(s.headR * 0.86, s.headR * 1.12, hd);
      const light = 0.9 + 0.35 * (0.0 - dx * 2.2) - 0.18 * Math.max(0, (v - hy) * 4);
      c = mix(c, [s.skin[0] * light, s.skin[1] * light, s.skin[2] * light], head);
      // hair: the top and sides of the head
      const hair = (1 - smooth(s.headR * 0.95, s.headR * 1.22, Math.hypot(dx / 0.86, (v - hy + 0.03) / 0.98))) * (1 - smooth(-0.07, 0.03, (v - hy) + s.headR * 0.35 - Math.abs(dx) * 0.9));
      c = mix(c, s.hair, hair * 0.92);
      // vignette and a touch of noise, as a webcam has
      const vig = 1 - 0.28 * Math.pow(Math.hypot((u - 0.5) * 1.2, v - 0.5), 2) * 2;
      const i = (y * W + x) * 3;
      rgb[i] = c[0] * vig; rgb[i + 1] = c[1] * vig; rgb[i + 2] = c[2] * vig;
    }
  }
  // The lens is focused past the person: blur everything (three box passes ≈ a
  // gaussian), then add the sensor noise back on top.
  blur(rgb, 7);
  blur(rgb, 7);
  blur(rgb, 6);
  for (let i = 0; i < rgb.length; i += 3) {
    const n = (Math.random() - 0.5) * 7;
    rgb[i] += n; rgb[i + 1] += n; rgb[i + 2] += n;
  }
  // RGB → YUV 4:2:0 (BT.601, limited range)
  const Y = Buffer.alloc(W * H), U = Buffer.alloc((W / 2) * (H / 2)), V = Buffer.alloc((W / 2) * (H / 2));
  const clamp = (x) => Math.max(0, Math.min(255, Math.round(x)));
  for (let i = 0; i < W * H; i++) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    Y[i] = clamp(16 + 0.257 * r + 0.504 * g + 0.098 * b);
  }
  for (let y = 0; y < H / 2; y++) {
    for (let x = 0; x < W / 2; x++) {
      let r = 0, g = 0, b = 0;
      for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const i = ((y * 2 + oy) * W + x * 2 + ox) * 3;
        r += rgb[i] / 4; g += rgb[i + 1] / 4; b += rgb[i + 2] / 4;
      }
      U[y * (W / 2) + x] = clamp(128 - 0.148 * r - 0.291 * g + 0.439 * b);
      V[y * (W / 2) + x] = clamp(128 + 0.439 * r - 0.368 * g - 0.071 * b);
    }
  }
  return Buffer.concat([Buffer.from("FRAME\n"), Y, U, V]);
}

fs.mkdirSync(OUT, { recursive: true });
for (const scene of Object.keys(SCENES)) {
  const file = path.join(OUT, `camera-${scene}.y4m`);
  const fd = fs.openSync(file, "w");
  fs.writeSync(fd, `YUV4MPEG2 W${W} H${H} F${FPS}:1 Ip A1:1 C420jpeg\n`);
  for (let f = 0; f < FRAMES; f++) fs.writeSync(fd, frame(scene, f));
  fs.closeSync(fd);
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
}
