// End to end, the first version (Sondage Resounder), as it would happen:
//   The Senior Fellow signs in and presses Connect. The Scholar joins from the browser.
//   Side A records by itself and stops by itself at the end of the side. After a
//   pause, the Scholar presses Start Side B; it too stops by itself, and the Sitting
//   is saved. Each side's two-channel master, both cameras' video and the Sitting
//   record are filed on the Fellow's computer under Stephen's names, the Sondage
//   server is told (for the confirming email), and the Scholar's copy is deleted.
//
// Run the stand-in server with every extra feature off and short sides:
//   SONDAGE_FEATURES= SIDE_MINUTES=0.25 node server.mjs &
//   node e2e-sitting.mjs
import { _electron as electron, chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const SP = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(SP, "out");
const DESK = path.resolve(SP, "../desktop");
const archive = path.join(OUT, "sitting-desktop", "vault");
const userData = path.join(OUT, "sitting-userdata");
for (const p of [path.join(OUT, "sitting-desktop"), userData]) fs.rmSync(p, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
// CLOUD=1: this computer is connected to a stand-in Dropbox (served by server.mjs), and
// the archive's cloud copy is checked too.
const CLOUD = !!process.env.CLOUD;
if (CLOUD) {
  fs.rmSync(path.join(OUT, "dropbox"), { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "dropbox.plain"), JSON.stringify({ refreshToken: "standin-refresh", accountId: "dbid:standin", email: "eleanor@example.com", name: "Eleanor Ruiz" }));
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `sitting-${name}.png`) });
const step = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const fail = (m) => { throw new Error(m); };
// Stand-in cameras from make-camera.mjs, if made; otherwise the browser's test pattern.
const camera = (who) => { const f = path.join(OUT, `camera-${who}.y4m`); return fs.existsSync(f) ? { SONDAGE_FAKE_VIDEO: f } : {}; };

// ---------------------------------------------------------------- the Senior Fellow signs in
const app = await electron.launch({
  executablePath: path.join(DESK, "node_modules/electron/dist/electron"),
  args: [DESK, "--no-sandbox"],
  env: { ...process.env, ...camera("fellow"), SONDAGE_USER_DATA: userData, SONDAGE_FAKE_MEDIA: "1", SONDAGE_SERVER_URL: "http://localhost:3999", SONDAGE_ARCHIVE_DIR: archive, SONDAGE_TSA_URL: "", ...(CLOUD ? { SONDAGE_DROPBOX_URL: "http://localhost:3999/dbx" } : {}) },
});
const win = await app.firstWindow();
win.on("pageerror", (e) => console.log("FELLOW PAGEERROR", e.message));
win.on("console", (m) => !/favicon/.test(m.text()) && (m.type() === "error" || process.env.VERBOSE) && console.log("FELLOW", m.type(), m.text()));
win.on("dialog", (d) => d.accept());
await win.setViewportSize({ width: 1280, height: 860 }).catch(() => {});
await win.waitForSelector("#view-signin:not([hidden])");
await win.fill('#signin-form [name="email"]', "eleanor@sondage.test");
await win.fill('#signin-form [name="password"]', "sondage-demo-2026");
await shot(win, "1-signin");
await win.click('#signin-form button[type="submit"]');
// With a Dropbox app configured, a new computer first asks where Sittings are kept.
await win.waitForSelector("#view-storage:not([hidden]), #view-home:not([hidden]) [data-join]", { timeout: 20000 });
if (await win.isVisible("#view-storage")) {
  step("storage setup: " + (await win.textContent("#storage-list")).replace(/\s+/g, " ").trim());
  await shot(win, "1b-storage");
  await win.click("#storage-skip"); // a real setup presses Connect my Dropbox
  step("skipped Dropbox for this test");
}
await win.waitForSelector("#view-home:not([hidden]) [data-join]", { timeout: 20000 });
step("home: " + (await win.textContent("#home-card")).replace(/\s+/g, " ").trim());
const navShown = await win.$$eval("#nav [data-go]", (els) => els.filter((e) => !e.hidden).map((e) => e.textContent.trim()));
step("nav shows: " + navShown.join(", "));
if (navShown.some((t) => /journal|life story|recordings/i.test(t))) fail("switched-off features are still in the menu");
if (!(await win.textContent("#home-card [data-join]")).includes("Connect")) fail("the home screen should offer Connect");
await shot(win, "2-home");

// ---------------------------------------------------------------- the Scholar opens the room
const scholarCam = camera("scholar").SONDAGE_FAKE_VIDEO;
const chrome = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required", ...(scholarCam ? [`--use-file-for-fake-video-capture=${scholarCam}`] : [])] });
const hctx = await chrome.newContext({ viewport: { width: 1360, height: 860 }, permissions: ["microphone", "camera"] });
const hist = await hctx.newPage();
hist.on("pageerror", (e) => console.log("SCHOLAR PAGEERROR", e.message));
hist.on("dialog", (d) => d.accept());
await hist.goto("http://localhost:3999/room");
await hist.waitForFunction(() => document.getElementById("key-status").textContent.startsWith("Your signing key"), null, { timeout: 15000 });
if (await hist.$("#room-checklist")) fail("the room checklist should be switched off");
await hist.check("#headphones");
await hist.waitForFunction(() => !document.getElementById("join").disabled, null, { timeout: 10000 });
await hist.click("#join");
step("Scholar is in the room");

// ---------------------------------------------------------------- one click: Connect
const deckState = () => win.$eval("#deck", (d) => d.dataset.state);
const counter = () => win.$eval("#deck-counter", (d) => d.dataset.text);
await win.click("#home-card [data-join]");
await win.waitForSelector("#view-room:not([hidden])", { state: "attached" });
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "recording", null, { timeout: 30000 });
step("connected, and Side A started recording by itself");
await hist.waitForFunction(() => /Recording · Side A/.test(document.getElementById("rec-state").textContent), null, { timeout: 15000 });
if (!(await hist.isHidden("#h-start"))) fail("the Scholar shouldn't need a Start recording button");
step(`counter on the Fellow's recorder: ${await counter()} (side ${await win.textContent("#cassette-side")}); on the Scholar's page: ${await hist.textContent("#timer")}`);
if (!/^00:1[0-5]$/.test(await counter())) fail(`expected a fifteen-second side, saw ${await counter()}`);
await win.waitForTimeout(4000);
await shot(win, "3-side-a");
await shot(hist, "3-scholar");

// ---------------------------------------------------------------- Side A stops by itself; a pause
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "break", null, { timeout: 40000 });
step(`end of Side A: "${await win.textContent("#room-status")}"`);
await hist.waitForFunction(() => !document.getElementById("h-start").hidden, null, { timeout: 20000 });
const turn = (await hist.textContent("#h-start")).trim();
step(`Scholar's page: "${await hist.textContent("#rec-state")}", button "${turn}"`);
if (turn !== "Start Side B") fail(`the Scholar's button should say Start Side B, not ${turn}`);
if (!(await win.isVisible("#start-rec")) || (await win.textContent("#start-rec")).trim() !== "Record Side B") fail("the Fellow should be offered Record Side B");
await shot(win, "4-pause");
await win.waitForTimeout(3000); // the pause: nothing is recorded

// ---------------------------------------------------------------- the Scholar turns the tape over
await hist.click("#h-start");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "recording", null, { timeout: 20000 });
await win.waitForTimeout(800);
if ((await win.textContent("#cassette-side")) !== "B") fail("the cassette should show Side B");
step(`Side B recording; counter ${await counter()}`);
await hist.waitForFunction(() => /Side B/.test(document.getElementById("rec-state").textContent), null, { timeout: 15000 });
await win.waitForTimeout(3000);
await shot(win, "5-side-b");

// ---------------------------------------------------------------- Side B stops by itself, and it's saved
await win.waitForFunction(() => /Your Sitting is saved|We need a little help/.test(document.getElementById("seal-title").textContent), null, { timeout: 120000 });
const err = await win.$eval("#seal-error", (e) => (e.hidden ? null : e.textContent));
await shot(win, "6-saved");
if (err) fail("delivery failed: " + err);
step("saved: " + (await win.textContent("#seal-lede")));
step("steps: " + (await win.$$eval("#seal-steps li", (lis) => lis.map((l) => `${l.dataset.label} [${l.className}] ${l.querySelector(".say").textContent}`).join(" | "))));

// ---------------------------------------------------------------- the files, by Stephen's names
const dir = path.join(archive, "sondage-archive/2027-ruiz-eleanor/v1/content/03-sittings/sitting-03");
const files = fs.readdirSync(dir).sort();
step("filed: " + path.relative(path.join(OUT, "sitting-desktop"), dir) + "/\n    " + files.map((f) => `${f} (${(fs.statSync(path.join(dir, f)).size / 1e6).toFixed(1)} MB)`).join("\n    "));
const today = new Date();
const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
const base = `2027-ruiz-eleanor_sitting-03`;
const expected = [
  `${base}_master-side-a_${day}.wav`, `${base}_master-side-b_${day}.wav`,
  `${base}_video-senior-fellow-side-a_${day}.webm`, `${base}_video-senior-fellow-side-b_${day}.webm`,
  `${base}_video-scholar-side-a_${day}.webm`, `${base}_video-scholar-side-b_${day}.webm`,
  `${base}_sitting-record_${day}.json`,
];
for (const f of expected) if (!files.includes(f)) fail(`missing ${f}`);
if (files.some((f) => !/^[a-z0-9_.-]+$/.test(f))) fail("names must be lowercase, hyphens and underscores");

const record = JSON.parse(fs.readFileSync(path.join(dir, `${base}_sitting-record_${day}.json`), "utf8"));
for (const [i, side] of record.sides.entries()) {
  const wav = fs.readFileSync(path.join(dir, side.master_file));
  if (crypto.createHash("sha512").update(wav).digest("hex") !== side.sha512) fail(`${side.side}: the record's SHA-512 doesn't match the master`);
  const fmt = wav.readUInt16LE(20), channels = wav.readUInt16LE(22), rate = wav.readUInt32LE(24), bits = wav.readUInt16LE(34);
  const dataBytes = wav.readUInt32LE(54);
  const samples = new Float32Array(wav.buffer.slice(wav.byteOffset + 58, wav.byteOffset + 58 + dataBytes));
  const rms = (ch) => { let s = 0, n = 0; for (let k = ch; k < samples.length; k += 2) { s += samples[k] * samples[k]; n++; } return Math.sqrt(s / n); };
  const seconds = samples.length / 2 / rate;
  step(`${side.side}: ${fmt === 3 ? "float" : fmt}, ${bits}-bit, ${channels} channels, ${rate} Hz, ${seconds.toFixed(1)}s; left (Senior Fellow) RMS ${rms(0).toFixed(4)}, right (Scholar) RMS ${rms(1).toFixed(4)}`);
  if (fmt !== 3 || bits !== 32 || channels !== 2) fail("the master should be 32-bit float, two channels");
  if (!(rms(0) > 0.001 && rms(1) > 0.001)) fail(`both voices should be on ${side.side}`);
  if (Math.abs(seconds - side.duration_seconds) > 0.01) fail("the record's duration doesn't match");
  if (seconds < 13 || seconds > 17) fail(`${side.side} should be about fifteen seconds, was ${seconds}`);
  if (side.side !== `Side ${"AB"[i]}`) fail("sides out of order");
  for (const v of side.video) {
    const buf = fs.readFileSync(path.join(dir, v.file));
    if (crypto.createHash("sha512").update(buf).digest("hex") !== v.sha512) fail(`${v.file}: SHA-512 doesn't match`);
    if (buf.readUInt32BE(0) !== 0x1a45dfa3) fail(`${v.file} isn't a WebM file`);
  }
  step(`  video: ${side.video.map((v) => `${v.who} (${(v.bytes / 1e6).toFixed(1)} MB, ${v.how.split(" (")[0].toLowerCase()})`).join("; ")}`);
}
step("record: " + JSON.stringify({ started_at: record.started_at, ended_at: record.ended_at, duration_seconds: record.duration_seconds, format: record.format, sides: record.sides.map((x) => [x.side, x.started_at, x.ended_at]) }));
// OAIS: the archive is an OCFL object, this Sitting its first version, with its
// preservation record and the guide to reading the archive; every file checks out.
const objectDir = path.join(archive, "sondage-archive/2027-ruiz-eleanor");
const inv = JSON.parse(fs.readFileSync(path.join(objectDir, "inventory.json"), "utf8"));
if (fs.readFileSync(path.join(archive, "sondage-archive/0=ocfl_1.1"), "utf8") !== "ocfl_1.1\n") fail("the archive should be an OCFL storage root");
if (fs.readFileSync(path.join(objectDir, "0=ocfl_object_1.1"), "utf8") !== "ocfl_object_1.1\n") fail("the Season should be an OCFL object");
if (inv.head !== "v1" || inv.digestAlgorithm !== "sha512") fail("expected version v1, SHA-512");
const sidecar = fs.readFileSync(path.join(objectDir, "inventory.json.sha512"), "utf8").split(" ")[0];
if (sidecar !== crypto.createHash("sha512").update(fs.readFileSync(path.join(objectDir, "inventory.json"))).digest("hex")) fail("the inventory's sidecar doesn't match");
let checked = 0;
for (const [digest, paths] of Object.entries(inv.manifest)) for (const p of paths) {
  if (crypto.createHash("sha512").update(fs.readFileSync(path.join(objectDir, p))).digest("hex") !== digest) fail(`${p} doesn't match the inventory`);
  checked++;
}
const premisName = files.find((f) => /_premis_/.test(f));
if (!premisName) fail("the Sitting should have its preservation record");
const premis = fs.readFileSync(path.join(dir, premisName), "utf8");
for (const want of ["<premis:eventType>capture</premis:eventType>", "<premis:eventType>ingestion</premis:eventType>", "fmt/142", "Eleanor Ruiz", "Dr. Samuel Reyes", "version v1"]) if (!premis.includes(want)) fail(`the preservation record should mention ${want}`);
if (!fs.existsSync(path.join(objectDir, "v1/content/00-about-this-archive/about-this-archive.txt"))) fail("the archive should say how to read it");
step(`archive: OCFL object 2027-ruiz-eleanor, ${inv.head}, ${checked} files, all match the inventory; preservation record ${premisName}`);

if (CLOUD) {
  // The cloud copy mirrors the archive exactly, inventory included.
  const cloudObject = path.join(OUT, "dropbox/vault/sondage-archive/2027-ruiz-eleanor");
  for (const [digest, paths] of Object.entries(inv.manifest)) for (const p of paths) {
    const f = path.join(cloudObject, p);
    if (!fs.existsSync(f) || crypto.createHash("sha512").update(fs.readFileSync(f)).digest("hex") !== digest) fail(`the cloud copy of ${p} is missing or different`);
  }
  for (const f of ["inventory.json", "inventory.json.sha512", "0=ocfl_object_1.1", "v1/inventory.json"]) {
    if (!fs.readFileSync(path.join(cloudObject, f)).equals(fs.readFileSync(path.join(objectDir, f)))) fail(`the cloud's ${f} differs`);
  }
  step(`cloud copy: the whole archive mirrored in Dropbox (${checked} files and the inventory)`);
}

// The pause between sides isn't recorded.
const gap = (new Date(record.sides[1].started_at) - new Date(record.sides[0].ended_at)) / 1000;
if (gap < 2) fail(`expected a pause between the sides, saw ${gap}s`);
step(`pause between sides: ${gap.toFixed(1)}s, not recorded`);

// Nothing left behind on the Fellow's side but the filed copy; no video kept.
const staging = path.join(userData, "staging");
const left = fs.existsSync(staging) ? fs.readdirSync(staging) : [];
if (left.length) fail(`staging wasn't cleaned up: ${left}`);

// ---------------------------------------------------------------- the server, and the Scholar's copy
const reported = await (await fetch("http://localhost:3999/test/sittings")).json();
if (reported.sittings.length !== 1) fail(`expected one Sitting reported for the email, got ${reported.sittings.length}`);
step(`server told (for the confirming email): ${reported.sittings[0].started_at} to ${reported.sittings[0].ended_at}`);

await hist.waitForSelector("#done:not([hidden])", { timeout: 20000 });
step("Scholar's page: " + (await hist.textContent("#done h1")) + " " + (await hist.textContent("#done .lede")));
const leftover = await hist.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const names = [];
  for await (const [name] of root.entries()) names.push(name);
  return names;
});
if (leftover.length) fail(`the Scholar's browser still holds: ${leftover}`);
step("the Scholar's browser holds nothing");
await shot(hist, "7-scholar-done");

await win.click("#seal-home");
await win.waitForSelector("#view-home:not([hidden]) .feature");
step("home afterwards: " + (await win.textContent("#home-card")).replace(/\s+/g, " ").trim());
await shot(win, "8-home-after");

await app.close();
await chrome.close();
step("done");
