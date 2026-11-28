// End to end: a vinyl record of a Sitting (the premium tier).
//   Sondage has taken an order. The Senior Fellow presses "Send it to Northside
//   Pressing": the app makes a press-ready copy (both voices centred, 24-bit), puts it
//   in their Dropbox, shares that one folder, and tells Sondage. The producer has the
//   files; the app takes the link down.
//
// Needs the Sitting filed by e2e-sitting.mjs (out/sitting-desktop/vault). Then:
//   SONDAGE_FEATURES=producer_orders ORDER=vinyl MEETING_STATUS=sealed DROPBOX_APP_KEY=test-app-key node server.mjs &
//   node e2e-order.mjs
import { _electron as electron } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const SP = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(SP, "out");
const DESK = path.resolve(SP, "../desktop");
const archive = path.join(OUT, "sitting-desktop", "vault");
const sittingDir = path.join(archive, "sondage-archive/2027-ruiz-eleanor/v1/content/03-sittings/sitting-03");
const userData = path.join(OUT, "order-userdata");
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `order-${name}.png`) });
const step = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const fail = (m) => { throw new Error(m); };
const server = (p, opts) => fetch(`http://localhost:3999${p}`, opts).then((r) => r.json());

if (!fs.existsSync(sittingDir)) fail("Run e2e-sitting.mjs first: it files the Sitting this test orders a record of.");
fs.rmSync(userData, { recursive: true, force: true });
fs.rmSync(path.join(sittingDir, "for-producer-order-1042"), { recursive: true, force: true });
fs.rmSync(path.join(OUT, "dropbox"), { recursive: true, force: true });
// This computer is already connected to the Senior Fellow's Dropbox (the stand-in).
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "dropbox.plain"), JSON.stringify({ refreshToken: "standin-refresh", accountId: "dbid:standin", email: "eleanor@example.com", name: "Eleanor Ruiz" }));

const app = await electron.launch({
  executablePath: path.join(DESK, "node_modules/electron/dist/electron"),
  args: [DESK, "--no-sandbox"],
  env: { ...process.env, SONDAGE_USER_DATA: userData, SONDAGE_SERVER_URL: "http://localhost:3999", SONDAGE_ARCHIVE_DIR: archive, SONDAGE_TSA_URL: "", SONDAGE_DROPBOX_URL: "http://localhost:3999/dbx" },
});
const win = await app.firstWindow();
win.on("pageerror", (e) => console.log("PAGEERROR", e.message));
win.on("console", (m) => m.type() === "error" && console.log("APP", m.text()));
win.on("dialog", (d) => d.accept());
await win.setViewportSize({ width: 1280, height: 860 }).catch(() => {});
await win.waitForSelector("#view-signin:not([hidden])");
await win.fill('#signin-form [name="email"]', "eleanor@sondage.test");
await win.fill('#signin-form [name="password"]', "sondage-demo-2026");
await win.click('#signin-form button[type="submit"]');

// ---------------------------------------------------------------- the order, on the home screen
await win.waitForSelector("#view-home:not([hidden]) [data-order-send]", { timeout: 20000 });
step("home: " + (await win.textContent("#home-card .order-card")).replace(/\s+/g, " ").trim());
await shot(win, "1-home");
await win.click("[data-order-send]");
await win.waitForFunction(() => /^Sent to|We need a little help|The copy is ready/.test(document.getElementById("seal-title").textContent), null, { timeout: 120000 });
await shot(win, "2-sent");
const err = await win.$eval("#seal-error", (e) => (e.hidden ? null : e.textContent));
if (err) fail("sending failed: " + err);
step("sent: " + (await win.textContent("#seal-title")) + " " + (await win.textContent("#seal-lede")));
step("steps: " + (await win.$$eval("#seal-steps li", (lis) => lis.map((l) => `${l.dataset.label} [${l.className}] ${l.querySelector(".say").textContent}`).join(" | "))));

// ---------------------------------------------------------------- what the producer gets
const { order, dropbox } = await server("/test/order");
step(`Sondage was told: ${order.files.length} files, link ${order.share_url}`);
if (order.status !== "files_sent" || !/^https:\/\/www\.dropbox\.com\/scl\/fo\//.test(order.share_url || "")) fail("Sondage should have the link");
if (dropbox.links.length !== 1) fail("exactly one folder should be shared");
const [sharedPath, link] = dropbox.links[0];
step(`shared in Dropbox: ${sharedPath} (${link.settings.access}, ${link.settings.audience})`);
if (!sharedPath.endsWith("/sitting-03/for-producer-order-1042") || link.settings.access !== "viewer") fail("only the order's folder should be shared, view only");
const remoteDir = path.join(OUT, "dropbox", sharedPath);
const shared = fs.readdirSync(remoteDir).sort();
step("in the shared folder: " + shared.join(", "));
if (shared.some((f) => /_master-/.test(f))) fail("the masters must never be shared");
const press = shared.filter((f) => /_press-side-[ab]_/.test(f));
if (press.length !== 2) fail("expected one press file per side");

const record = JSON.parse(fs.readFileSync(path.join(sittingDir, fs.readdirSync(sittingDir).find((f) => /sitting-record/.test(f))), "utf8"));
for (const [i, name] of press.entries()) {
  const buf = fs.readFileSync(path.join(remoteDir, name));
  const listed = order.files.find((f) => f.name === name);
  if (crypto.createHash("sha512").update(buf).digest("hex") !== listed.sha512) fail(`${name}: SHA-512 doesn't match what Sondage was told`);
  const fmt = buf.readUInt16LE(20), ch = buf.readUInt16LE(22), rate = buf.readUInt32LE(24), bits = buf.readUInt16LE(34), bytes = buf.readUInt32LE(40);
  const frames = bytes / 6;
  let peak = 0, differ = 0;
  for (let k = 0; k < frames; k++) {
    const l = buf.readIntLE(44 + k * 6, 3), r = buf.readIntLE(47 + k * 6, 3);
    if (l !== r) differ++;
    peak = Math.max(peak, Math.abs(l));
  }
  const peakDb = 20 * Math.log10(peak / 8388607);
  step(`${name}: ${fmt === 1 ? "PCM" : fmt} ${bits}-bit, ${ch} channels, ${rate} Hz, ${(frames / rate).toFixed(1)}s, peak ${peakDb.toFixed(2)} dBFS, channels identical: ${differ === 0}`);
  if (fmt !== 1 || bits !== 24 || ch !== 2) fail("press files should be 24-bit stereo PCM");
  if (differ) fail("both voices should be centred (identical channels)");
  if (Math.abs(peakDb + 1) > 0.1) fail("the loudest moment should be at -1 dBFS");
  if (Math.abs(frames / rate - record.sides[i].duration_seconds) > 0.01) fail("a press file should be exactly as long as its side");
}
const sheet = JSON.parse(fs.readFileSync(path.join(remoteDir, shared.find((f) => /_order-1042_/.test(f))), "utf8"));
step(`order sheet: ${sheet.format}, ${sheet.copies} copies; "${sheet.how_to_use}"`);
// The masters on this computer are untouched.
for (const s of record.sides) {
  const sha = crypto.createHash("sha512").update(fs.readFileSync(path.join(sittingDir, s.master_file))).digest("hex");
  if (sha !== s.sha512) fail("a master changed");
}
step("the masters on this computer are unchanged, and weren't shared");

// ---------------------------------------------------------------- the producer has it; the link comes down
await server("/test/order/received", { method: "POST" });
await win.click("#seal-home");
for (let i = 0; i < 40; i++) {
  const s = await server("/test/order");
  if (s.order.link_removed_at && s.dropbox.links.length === 0) {
    step(`link taken down (${s.dropbox.revoked.length} removed in Dropbox); Sondage told at ${s.order.link_removed_at}`);
    break;
  }
  if (i === 39) fail("the app should take the link down once the producer has the files");
  await win.waitForTimeout(500);
}
await win.click("#brand-home").catch(() => {});
await win.waitForTimeout(1500);
step("home afterwards: " + (await win.textContent("#home-card .order-card")).replace(/\s+/g, " ").trim());
await shot(win, "3-home-after");
await app.close();
step("done");
