// End to end: Sondage Studio, the Speaker's four steps (Stephen's response, Dec 2, 2026).
//   The Speaker signs in with a setup code. Plug In: three destinations on two kinds of
//   storage (this computer and two cloud folders), one of them the Family Liaison's,
//   confirmed. Record It: a cassette is in hand (issued by the CLS), so they Join the
//   interview; the CLS joins from the browser. The Speaker presses Record, Pause; the
//   pause runs out and recording carries on by itself. Side A stops by itself; the pause
//   between sides runs out and Side B starts by itself. Stop asks first ("Keep
//   recording"). Side B stops at the end of the cassette. File Away: raw and mix for
//   each side (Broadcast WAVE, 24-bit, 48 kHz), the CLS's metadata and technical
//   manifest, the records, a BagIt bag, then a new OCFL version in aip/, copied to each
//   destination and checked; only then "Saved". Unplug closes Studio. Opened again, the
//   Speaker records a Solo addendum and presses Stop early.
//
//   SONDAGE_FEATURES= SIDE_MINUTES=0.25 PAUSE_LIMIT=6 STUDIO_CASSETTE=season,solo node server.mjs &
//   node e2e-sitting.mjs
import { _electron as electron, chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const SP = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(SP, "out");
const DESK = path.resolve(SP, "../desktop");
const home = path.join(OUT, "sitting-home");
const archive = path.join(OUT, "sitting-desktop", "vault");
const drive = path.join(home, "Google Drive", "My Drive", "vault");
const dropbox = path.join(home, "Dropbox", "vault");
const userData = path.join(OUT, "sitting-userdata");
for (const p of [path.join(OUT, "sitting-desktop"), userData, home]) fs.rmSync(p, { recursive: true, force: true });
for (const p of [archive, drive, dropbox]) fs.mkdirSync(p, { recursive: true });
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `sitting-${name}.png`) });
const step = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const fail = (m) => { throw new Error(m); };
const server = (p, opts) => fetch(`http://localhost:3999${p}`, opts).then((r) => r.json());
const sha512 = (f) => crypto.createHash("sha512").update(fs.readFileSync(f)).digest("hex");
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

async function launch() {
  const app = await electron.launch({
    executablePath: path.join(DESK, "node_modules/electron/dist/electron"),
    args: [DESK, "--no-sandbox"],
    env: { ...process.env, SONDAGE_USER_DATA: userData, SONDAGE_HOME: home, SONDAGE_FAKE_MEDIA: "1", SONDAGE_SERVER_URL: "http://localhost:3999", SONDAGE_ARCHIVE_DIR: archive, SONDAGE_MIRRORS: [drive, dropbox].join(":"), SONDAGE_TSA_URL: "" },
  });
  const win = await app.firstWindow();
  win.on("pageerror", (e) => console.log("SPEAKER PAGEERROR", e.message));
  win.on("console", (m) => (m.type() === "error" || process.env.VERBOSE) && !/favicon/.test(m.text()) && console.log("SPEAKER", m.type(), m.text()));
  await win.setViewportSize({ width: 1280, height: 900 }).catch(() => {});
  return { app, win };
}
const deckState = (win) => win.$eval("#deck", (d) => d.dataset.state);
const counter = (win) => win.$eval("#deck-counter", (d) => d.dataset.text);
const stepNow = (win) => win.$eval("#studio-steps li.now", (l) => l.textContent.replace(/^\d/, "").trim());

// ---------------------------------------------------------------- sign in, Plug In
let { app, win } = await launch();
await win.waitForSelector("#view-signin:not([hidden])");
await win.fill('#pair-form [name="code"]', "abcd-2345");
await win.click('#pair-form button[type="submit"]');
await win.waitForSelector("#view-speaker:not([hidden]) #dest-list li", { timeout: 20000 });
step(`steps: ${await win.$$eval("#studio-steps li", (l) => l.map((x) => x.textContent.replace(/^\d/, "").trim()).join(" → "))}; now: ${await stepNow(win)}`);
if ((await stepNow(win)) !== "Plug In") fail("Studio opens at Plug In");
if (!(await win.isHidden("#nav"))) fail("the Speaker sees four steps and nothing else");
step("destinations: " + (await win.$$eval("#dest-list li", (lis) => lis.map((l) => l.textContent.replace(/\s+/g, " ").trim()).join(" | "))));
if ((await win.$$("#dest-list li")).length !== 3) fail("three destinations");
if (!(await win.isDisabled("#confirm-dest"))) fail("can't confirm until one is the Family Liaison's");
step("still needed: " + (await win.textContent(".dest-gate")));
step("cassette: " + (await win.textContent(".cassette-card")).replace(/\s+/g, " ").trim());
step("stack: " + (await win.textContent("#plug-stack")).replace(/\s+/g, " ").trim());
await win.check(`[data-liaison="${drive}"]`);
await win.waitForFunction(() => !document.getElementById("confirm-dest")?.disabled, null, { timeout: 10000 });
await shot(win, "1-plug-in");
await win.click("#confirm-dest");

// ---------------------------------------------------------------- Record It
await win.waitForSelector("#join-interview:not([disabled])", { timeout: 15000 });
if ((await stepNow(win)) !== "Record It") fail("then Record It");
step("ready: " + (await win.$$eval("#speaker-body .checklist li", (l) => l.map((x) => `${x.className === "done" ? "✓" : "○"} ${x.textContent.replace(/\s+/g, " ").trim()}`).join(" | "))));
await shot(win, "2-record-it");

const chrome = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
const hctx = await chrome.newContext({ viewport: { width: 1360, height: 860 }, permissions: ["microphone"] });
const hist = await hctx.newPage();
hist.on("pageerror", (e) => console.log("CLS PAGEERROR", e.message));
await hist.goto("http://localhost:3999/room");
await hist.waitForFunction(() => document.getElementById("key-status").textContent.startsWith("Your signing key"), null, { timeout: 15000 });
await hist.check("#headphones");
await hist.waitForFunction(() => !document.getElementById("join").disabled, null, { timeout: 10000 });
await hist.click("#join");
step("the CLS is in the room");

await win.click("#join-interview");
await win.waitForFunction(() => !document.getElementById("key-rec").disabled, null, { timeout: 30000 });
if ((await deckState(win)) !== "idle") fail("nothing records until Record");
const bars = await win.$$eval("#level-meter i", (b) => b.length);
await win.waitForTimeout(1500);
const moving = await win.$$eval("#level-meter i", (b) => b.filter((x) => parseFloat(x.style.height) > 8).length);
step(`level meter: ${bars} bars, ${moving} showing sound`);
if (!bars) fail("a level meter");
await win.click("#key-rec");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "recording", null, { timeout: 15000 });
if (!(await win.isVisible("#end-rec")) || (await win.textContent("#end-rec")).trim() !== "Stop") fail("Stop is there while recording");
if (await win.isVisible("#leave-room")) fail("no Leave while recording");
step(`Record: Side A, ${await counter(win)} left`);
await win.waitForTimeout(3000);
await shot(win, "3-side-a");

// Pause, and let it run out: recording carries on by itself.
await win.click("#pause-rec");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "paused", null, { timeout: 10000 });
const pausedAt = await counter(win);
step(`paused at ${pausedAt}: "${await win.textContent("#pause-left")}"`);
await shot(win, "4-paused");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "recording", null, { timeout: 15000 });
step(`the pause ran out; recording again from ${await counter(win)}`);
// Side A stops by itself; the pause between sides runs out; Side B starts by itself.
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "break", null, { timeout: 30000 });
step(`end of Side A: "${await win.textContent("#room-status")}" / "${await win.textContent("#pause-left")}"`);
await shot(win, "5-between-sides");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "recording" && document.getElementById("cassette-side").textContent === "B", null, { timeout: 20000 });
step("Side B started by itself");
// Stop asks first.
await win.click("#end-rec");
await win.waitForSelector("#stop-confirm:not([hidden])");
step(`Stop asks: "${(await win.textContent("#stop-confirm")).replace(/\s+/g, " ").trim()}"`);
await shot(win, "6-stop-asks");
await win.click("#stop-no");
if ((await deckState(win)) !== "recording") fail("Keep recording keeps recording");

// ---------------------------------------------------------------- File Away
await win.waitForFunction(() => document.body.dataset.view === "seal", null, { timeout: 40000 });
if ((await stepNow(win)) !== "File Away") fail("the recorder stopping hands the Speaker to File Away");
await win.waitForFunction(() => /^Saved\.|We need a little help|Not every copy/.test(document.getElementById("seal-title").textContent), null, { timeout: 180000 });
await win.waitForTimeout(1300);
await shot(win, "7-filed");
const err = await win.$eval("#seal-error", (e) => (e.hidden ? null : e.textContent));
if (err) fail("filing failed: " + err);
step("File Away: " + (await win.textContent("#seal-title")) + " " + (await win.textContent("#seal-lede")));
step("steps: " + (await win.$$eval("#seal-steps li", (lis) => lis.map((l) => `${l.dataset.label} [${l.className}]`).join(" | "))));
if ((await win.$$("#seal-steps li.done")).length !== 6) fail("every step, and every destination, done");
step("stack: " + (await win.textContent("#seal-stack")).replace(/\s+/g, " ").trim());

// ---------------------------------------------------------------- what's in the archive
const objectDir = path.join(archive, "sondage-archive/aip", `${now.getFullYear()}-ruiz-eleanor_season`);
const base = `${now.getFullYear()}-ruiz-eleanor_season-formation_sitting-01`;
const content = path.join(objectDir, "v1/content");
const list = (d) => fs.readdirSync(d, { recursive: true }).filter((f) => fs.statSync(path.join(d, f)).isFile()).sort();
const files = list(content);
step("filed in " + path.relative(OUT, content) + "/\n    " + files.map((f) => `${f} (${(fs.statSync(path.join(content, f)).size / 1e3).toFixed(0)} kB)`).join("\n    "));
const want = [`02-audio/${base}_raw-side-a_${today}.wav`, `02-audio/${base}_raw-side-b_${today}.wav`, `02-audio/${base}_mix-side-a_${today}.wav`, `02-audio/${base}_mix-side-b_${today}.wav`,
  `03-records/${base}_sitting-record_${today}.json`, `03-records/${base}_premis_${today}.xml`, `03-records/${base}_metadata_${today}.json`, `03-records/${base}_audio-report_${today}.json`,
  `01-documentation/${base}_technical-manifest_${today}.pdf`, `01-documentation/${base}_sondage-manifest_${today}.txt`];
for (const f of want) if (!files.includes(f)) fail(`missing ${f}`);
for (const f of files) if (!/^[a-z0-9_.\-/]+$/.test(f)) fail(`not lowercase letters, digits, hyphens and underscores: ${f}`);
const record = JSON.parse(fs.readFileSync(path.join(content, want[4]), "utf8"));
step(`record: ${record.type} · ${record.episode}, Sitting ${record.sitting}, ${record.duration_seconds}s, ended: ${record.ended.what_happened}; pauses: ${record.pauses.map((p) => `${p.side} (${p.how})`).join("; ")}`);
if (record.ended.reason !== "completed" || record.pauses.length < 2) fail("the record should show how it ended and both pauses");
for (const side of record.sides) {
  for (const which of ["raw", "mix"]) {
    const f = path.join(content, side[which].file);
    const buf = fs.readFileSync(f);
    if (sha512(f) !== side[which].sha512) fail(`${side[which].file}: SHA-512 differs from the record`);
    const fmt = buf.readUInt16LE(buf.indexOf("fmt ") + 8), ch = buf.readUInt16LE(buf.indexOf("fmt ") + 10), rate = buf.readUInt32LE(buf.indexOf("fmt ") + 12), bits = buf.readUInt16LE(buf.indexOf("fmt ") + 22);
    step(`${side.side} ${which}: ${buf.toString("ascii", 12, 16)} chunk, PCM ${bits}-bit, ${ch} ch, ${rate} Hz; bext says "${buf.toString("ascii", 20, 120).replace(/\0.*$/s, "")}"`);
    if (buf.toString("ascii", 12, 16) !== "bext" || fmt !== 1 || bits !== 24 || rate !== 48000 || ch !== 2) fail("Broadcast WAVE, 24-bit, 48 kHz, two channels");
  }
  if (side.duration_seconds < 13 || side.duration_seconds > 17) fail(`${side.side} should be about 15 s of recording (pauses aren't on it), was ${side.duration_seconds}`);
}
const meta = JSON.parse(fs.readFileSync(path.join(content, want[6]), "utf8"));
step(`metadata: born ${meta.speaker.date_of_birth}, in ${meta.speaker.location_during_interview}; CLS ${meta.cls.name} ${meta.cls.certification_number} ${meta.cls.degrees}; conducted ${meta.conducted.started_at}`);
if (!fs.readFileSync(path.join(content, want[8])).subarray(0, 5).equals(Buffer.from("%PDF-"))) fail("the technical manifest PDF");
const inv = JSON.parse(fs.readFileSync(path.join(objectDir, "inventory.json"), "utf8"));
for (const [d, ps] of Object.entries(inv.manifest)) for (const p of ps) if (sha512(path.join(objectDir, p)) !== d) fail(`${p} doesn't match the inventory`);
for (const m of [drive, dropbox]) {
  const copy = path.join(m, "sondage-archive/aip", path.basename(objectDir));
  if (!fs.readFileSync(path.join(copy, "inventory.json")).equals(fs.readFileSync(path.join(objectDir, "inventory.json")))) fail(`${m}: inventory differs`);
  for (const [d, ps] of Object.entries(inv.manifest)) for (const p of ps) if (sha512(path.join(copy, p)) !== d) fail(`${m}: ${p} differs`);
  if (fs.existsSync(path.join(m, "sondage-archive/sip"))) fail("sip/ is never copied");
}
if (fs.existsSync(path.join(archive, "sondage-archive/sip")) && list(path.join(archive, "sondage-archive/sip")).length) fail("staging should be cleared once every destination passed");
step(`archive: OCFL ${path.basename(objectDir)} ${inv.head}, ${Object.keys(inv.manifest).length} files; identical in both cloud folders; staging cleared`);
const st = await server("/test/studio");
const used = st.cassettes.find((c) => c.kind === "season");
step(`Sondage: ${used.label} ${used.status}; emails: ${st.emails.map((e) => `${e.subject} → ${e.to}${e.cc ? ` (cc ${e.cc})` : ""}`).join("; ")}`);
if (used.status !== "filed" || !st.emails.some((e) => e.subject === "Your recording is filed" && e.cc)) fail("Sondage should be told, and email the Speaker and the Family Liaison");
await chrome.close();

// ---------------------------------------------------------------- Unplug
await win.click("#seal-home");
await win.waitForSelector("#unplug-now");
if ((await stepNow(win)) !== "Unplug") fail("then Unplug");
await shot(win, "8-unplug");
const closed = new Promise((r) => app.process().once("exit", r));
await win.click("#unplug-now");
await Promise.race([closed, new Promise((_, rej) => setTimeout(() => rej(new Error("Unplug should close Studio")), 10000))]);
step("Unplug closed Studio");

// ---------------------------------------------------------------- a Solo addendum, stopped early
({ app, win } = await launch());
await win.waitForSelector("#view-speaker:not([hidden]) #confirm-dest:not([disabled])", { timeout: 20000 });
step("opened again: " + (await win.textContent("#plug-stack")).replace(/\s+/g, " ").trim());
await win.click("#confirm-dest");
await win.waitForSelector("#start-solo:not([disabled])", { timeout: 15000 });
await win.click("#start-solo");
await win.waitForFunction(() => !document.getElementById("key-rec").disabled, null, { timeout: 15000 });
await win.click("#key-rec");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "recording", null, { timeout: 10000 });
await win.waitForTimeout(3000);
await shot(win, "9-solo");
await win.click("#end-rec");
await win.click("#stop-yes");
await win.waitForFunction(() => /^Saved\.|We need a little help|Not every copy/.test(document.getElementById("seal-title").textContent), null, { timeout: 120000 });
const err2 = await win.$eval("#seal-error", (e) => (e.hidden ? null : e.textContent));
if (err2) fail("filing the Solo addendum failed: " + err2);
const soloDir = path.join(archive, "sondage-archive/aip", `${now.getFullYear()}-ruiz-eleanor_solo/v1/content`);
const soloFiles = list(soloDir);
const soloRec = JSON.parse(fs.readFileSync(path.join(soloDir, soloFiles.find((f) => /sitting-record/.test(f))), "utf8"));
const soloRaw = fs.readFileSync(path.join(soloDir, soloRec.sides[0].raw.file));
const soloManifest = fs.readFileSync(path.join(soloDir, soloFiles.find((f) => /sondage-manifest/.test(f))), "utf8");
step(`Solo addendum: ${soloRec.type}, ${soloRaw.readUInt16LE(soloRaw.indexOf("fmt ") + 10)} channel, ${soloRec.duration_seconds}s; ${soloRec.ended.what_happened}; manifest explains it: ${/THIS IS A SOLO ADDENDUM/.test(soloManifest)}`);
if (soloRaw.readUInt16LE(soloRaw.indexOf("fmt ") + 10) !== 1 || soloRec.ended.reason !== "stopped_early" || !/SOLO ADDENDUM/.test(soloManifest)) fail("one channel, stopped early, explained in its manifest");
await shot(win, "10-solo-filed");
await app.close();
step("done");
