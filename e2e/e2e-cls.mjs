// End to end: Sondage Studio, the CLS's five tools.
//   The CLS signs in and gets their dashboard: Schedule an interview (two at once, in a
//   time zone), Buy a cassette (Stripe opens in the browser), Issue a cassette (after
//   adding a Speaker and getting their setup code), Establish metadata (the form and
//   the technical manifest PDF), Log on to interview (the room opens in its own window).
//
//   SONDAGE_FEATURES= CASSETTES=2 node server.mjs &
//   node e2e-cls.mjs
import { _electron as electron } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const SP = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(SP, "out");
const DESK = path.resolve(SP, "../desktop");
const userData = path.join(OUT, "cls-userdata");
fs.rmSync(userData, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const pdf = path.join(OUT, "technical-manifest.pdf");
fs.writeFileSync(pdf, "%PDF-1.4\n% Sondage technical manifest, made for the test\n");
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `cls-${name}.png`) });
const step = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const fail = (m) => { throw new Error(m); };
const server = (p) => fetch(`http://localhost:3999${p}`).then((r) => r.json());

const app = await electron.launch({
  executablePath: path.join(DESK, "node_modules/electron/dist/electron"),
  args: [DESK, "--no-sandbox"],
  env: { ...process.env, SONDAGE_USER_DATA: userData, SONDAGE_SERVER_URL: "http://localhost:3999", SONDAGE_TSA_URL: "" },
});
// Stand-ins for the computer's own windows: the PDF picker, and the browser Stripe opens in.
await app.evaluate(({ dialog, shell }, file) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  shell.openExternal = async (url) => { globalThis.openedExternally = url; };
}, pdf);
const win = await app.firstWindow();
win.on("pageerror", (e) => console.log("CLS PAGEERROR", e.message));
win.on("console", (m) => m.type() === "error" && console.log("CLS", m.text()));
await win.setViewportSize({ width: 1280, height: 900 }).catch(() => {});
await win.waitForSelector("#view-signin:not([hidden])");
await win.click("#signin-helpers summary");
await win.fill('#signin-form [name="email"]', "historian@sondage.test");
await win.fill('#signin-form [name="password"]', "sondage-demo-2026");
await win.click('#signin-form button[type="submit"]');
await win.waitForSelector("#view-cls:not([hidden]) .tool", { timeout: 20000 });
const tools = await win.$$eval("#cls-tools .tool b", (b) => b.map((x) => x.textContent));
step(`CLS dashboard: ${tools.join(" · ")}; ${(await win.textContent("#cls-tools .bank")).trim()}`);
if (tools.length !== 5) fail("five tools");
if (await win.isVisible("#studio-steps")) fail("the CLS doesn't see the Speaker's steps");

// ---------------------------------------------------------------- Schedule an interview
const day = new Date(Date.now() + 5 * 86400e3).toISOString().slice(0, 10);
const day2 = new Date(Date.now() + 12 * 86400e3).toISOString().slice(0, 10);
await win.fill('#slots [data-slot="0"] [name=date]', day);
await win.selectOption('#slots [data-slot="0"] [name=time_zone]', "America/New_York");
await win.click("#add-slot");
await win.fill('#slots [data-slot="1"] [name=date]', day2);
await win.fill('#slots [data-slot="1"] [name=time]', "14:30");
await win.selectOption('#slots [data-slot="1"] [name=time_zone]', "Europe/London");
await shot(win, "1-schedule");
await win.click('#schedule-form button[type="submit"]');
await win.waitForFunction(() => document.querySelectorAll(".appts.big li [data-cancel-appt]").length >= 2, null, { timeout: 10000 });
let st = await server("/test/studio");
step(`scheduled: ${st.appointments.map((a) => `${a.scheduled_at} (${a.time_zone})`).join(", ")}; emails: ${st.emails.map((e) => e.subject).join("; ")}`);
if (st.appointments.length !== 2 || st.emails.length !== 2) fail("two interviews, and the Speaker emailed about each");
step("coming up: " + (await win.$$eval(".appts.big li b", (b) => b.map((x) => x.textContent).join(" | "))));

// ---------------------------------------------------------------- Buy a cassette
await win.click('[data-tool="buy"]');
await win.waitForSelector("#buy-form");
await win.fill("#buy-form [name=quantity]", "11");
step(`buy: 11 cassettes = ${await win.textContent("#buy-total")}`);
if ((await win.textContent("#buy-total")) !== "$450") fail("ten for $400 and one for $50");
await shot(win, "2-buy");
await win.click('#buy-form button[type="submit"]');
await win.waitForTimeout(500);
const opened = await app.evaluate(() => globalThis.openedExternally);
step(`Stripe opened in the browser: ${opened}`);
if (!/quantity=11/.test(opened || "")) fail("Stripe should open for 11 cassettes");

// ---------------------------------------------------------------- Issue a cassette (and add a Speaker)
await win.click('[data-tool="issue"]');
await win.waitForSelector("#speaker-form", { state: "attached" });
await win.click("#view-cls details summary");
await win.fill("#speaker-form [name=name]", "Walter Brandt");
await win.fill("#speaker-form [name=email]", "walter@example.com");
await win.fill("#speaker-form [name=given_name]", "Walter");
await win.fill("#speaker-form [name=surname]", "Brandt");
await win.fill("#speaker-form [name=liaison_name]", "Greta Brandt");
await win.click('#speaker-form button[type="submit"]');
await win.waitForSelector("#code-shown:not([hidden])");
step("new Speaker: " + (await win.textContent("#code-shown")).replace(/\s+/g, " ").trim());
await win.selectOption("#issue-form [name=speaker_id]", "1");
await win.selectOption("#issue-form [name=kind]", "season");
await win.selectOption("#issue-form [name=episode]", "kinship");
await shot(win, "3-issue");
await win.click('#issue-form button[type="submit"]');
await win.waitForFunction(() => /1 cassette in the bank/.test(document.querySelector("#cls-tools .bank").textContent), null, { timeout: 10000 });
st = await server("/test/studio");
step(`issued: ${st.cassettes.map((c) => `${c.label} (${c.status})`).join(", ")}; bank ${st.bank}`);

// ---------------------------------------------------------------- Establish metadata
await win.click('[data-tool="metadata"]');
await win.waitForSelector("#meta-form");
await win.fill("#meta-form [name=speaker_birthdate]", "1941-03-02");
await win.fill("#meta-form [name=speaker_location]", "Boston, Massachusetts");
await win.fill("#meta-form [name=speaker_biography]", "Taught school for forty years; raised three children; still plays the cello.");
step(`the CLS's own details are filled in: ${await win.inputValue("#meta-form [name=cls_name]")}, ${await win.inputValue("#meta-form [name=cls_certification_number]")}, ${await win.inputValue("#meta-form [name=cls_degrees]")}`);
await win.click("#pick-pdf");
await win.waitForFunction(() => /ready to save/.test(document.getElementById("pdf-name").textContent));
await shot(win, "4-metadata");
await win.click('#meta-form button[type="submit"]');
await win.waitForSelector("#meta-saved:not([hidden])");
step(`metadata: ${await win.textContent("#meta-saved")}`);
st = await server("/test/studio");
const c = st.cassettes.find((x) => x.label.includes("Kinship"));
if (!c.hasPdf || c.metadata.speaker_location !== "Boston, Massachusetts") fail("the form and the PDF should reach Sondage");

// ---------------------------------------------------------------- Log on to interview
await win.click('[data-tool="logon"]');
await win.waitForSelector("[data-logon]");
await shot(win, "5-log-on");
const roomWin = app.waitForEvent("window");
await win.click("[data-logon]");
const room = await roomWin;
await room.waitForLoadState();
step(`Log on opened its own window: ${room.url()}, "${await room.title()}"`);
if (!/\/room$/.test(room.url())) fail("the interview room should open");
await app.close();
step("done");
