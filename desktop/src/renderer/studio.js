// Sondage Studio: two users, two dashboards (Stephen's response, Dec 2, 2026).
//   Speaker: four steps in order, Plug In, Record It, File Away, Unplug, plus upcoming
//     appointments and a stack of finished tapes, and nothing else.
//   CLS: five tools, each its own screen: Schedule an interview, Buy a cassette, Issue a
//     cassette, Establish metadata, Log on to interview.
// app.js hands this module its helpers once (init); the recorder itself (Record It) and
// filing (File Away) stay in app.js.

let $, $$, esc, S, state, show, joinRoom;
export function init(h) {
  ({ $, $$, esc, S, state, show, joinRoom } = h);
}

export const FRAMES = ["habitus", "formation", "vocation", "avocation", "kinship", "contemplation"];
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const money = (cents) => `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 0 })}`;
const KIND_WORDS = { computer: "this computer", cloud: "a cloud", drive: "a drive" };

export async function load() {
  state.studio = await S.api("GET", "/api/v1/studio");
  return state.studio;
}

// ---------------------------------------------------------------- the steps bar

const STEPS = [["plug", "Plug In"], ["record", "Record It"], ["file", "File Away"], ["unplug", "Unplug"]];
export function steps(current) {
  const bar = $("#studio-steps");
  if (!current) return (bar.hidden = true);
  bar.hidden = false;
  const at = STEPS.findIndex(([k]) => k === current);
  bar.innerHTML = STEPS.map(([k, label], i) => `<li class="${i === at ? "now" : i < at ? "done" : ""}"><span>${i + 1}</span>${label}</li>`).join("");
}

// ---------------------------------------------------------------- the tape stack

// Each filed cassette adds a tape. Only a marker of progress: the tapes are not in Studio.
export function stack(el, { filed, landing = false } = {}) {
  const tapes = (filed || []).slice(-12);
  el.innerHTML = `<div class="stack-tapes">${tapes.map((c, i) => `<div class="stack-tape${landing && i === tapes.length - 1 ? " landing" : ""}" title="${esc(c.label)}"><i></i><span>${esc(c.label)}</span><i></i></div>`).join("") || `<div class="stack-empty">Your first tape will go here.</div>`}</div>
    <p class="stack-count">${filed?.length || 0} tape${filed?.length === 1 ? "" : "s"} filed</p>
    <p class="stack-note">A marker of your progress. Your recordings aren't kept in Studio: they're in your destinations.</p>`;
}

// ---------------------------------------------------------------- Speaker: Plug In

// Stephen: at least three destinations, on at least two kinds of storage, one of them
// the Family Liaison's. Confirmed before every recording.
export async function destinations() {
  const f = await S.folder.status();
  const list = (f.destinations || []).filter((d) => d.path);
  const usable = list.filter((d) => d.reachable && (!d.last || d.last.ok));
  const kinds = new Set(usable.map((d) => d.kind));
  const liaison = list.find((d) => d.liaison);
  const need = Number(state.studio?.sitting?.destinations_required) || 3;
  const problems = [];
  if (usable.length < need) problems.push(`${need - usable.length} more destination${need - usable.length === 1 ? "" : "s"}`);
  if (kinds.size < 2) problems.push("a second kind of storage (a cloud or a drive)");
  if (!liaison) problems.push("one marked as your Family Liaison's");
  return { list, usable, kinds, liaison, need, ok: problems.length === 0, problems, options: f.options || [], confirmedAt: f.confirmedAt };
}

export async function plugIn() {
  steps("plug");
  show("speaker");
  const st = state.studio;
  const d = await destinations();
  const rows = d.list.map((x) => `<li class="${x.reachable ? "done" : "warn"}">
      <span class="mark">${x.reachable ? "✓" : "!"}</span>
      <span>${esc(x.primary ? (x.synced ? `Your ${x.synced.label} folder` : "This computer's archive folder") : x.label || x.path)}
        <span class="sub">${esc(KIND_WORDS[x.kind] || x.kind)} · ${esc(x.path)}${x.reachable ? "" : " · not reachable right now"}</span></span>
      <span class="row-actions">${x.primary ? "" : `<label class="liaison"><input type="radio" name="liaison" data-liaison="${esc(x.path)}" ${x.liaison ? "checked" : ""}> Family Liaison's</label><button class="quiet" data-remove-mirror="${esc(x.path)}">Remove</button>`}</span></li>`).join("");
  const offers = d.options.filter((o) => !d.list.some((x) => x.path.startsWith(o.path)));
  const hand = st.cassettes_in_hand || [];
  $("#speaker-body").innerHTML = `
    <div class="studio-grid">
      <section>
        <h1>Plug In</h1>
        <p class="lede">Your recording goes to every one of these, and each copy is checked. Confirm them before you record.</p>
        <ol class="checklist" id="dest-list">${rows}</ol>
        <div class="buttons stack-buttons">
          ${offers.map((o) => `<button data-add-mirror="${esc(o.path)}">Add my ${esc(o.label)}</button>`).join("")}
          <button data-add-mirror="">Add a drive or folder…</button>
        </div>
        <p class="problem" id="dest-error" hidden></p>
        ${d.ok ? "" : `<p class="dest-gate">Still needed: ${esc(d.problems.join("; "))}.</p>`}
        <button class="primary" id="confirm-dest" ${d.ok ? "" : "disabled"}>All ${d.usable.length} destinations are right</button>
      </section>
      <aside class="studio-side">
        ${cassetteCard(hand)}
        ${appointmentsCard(st.appointments)}
        <div class="stack" id="plug-stack"></div>
      </aside>
    </div>`;
  stack($("#plug-stack"), { filed: st.filed });
  $("#confirm-dest").addEventListener("click", async () => {
    await S.folder.confirm();
    recordIt();
  });
}

function cassetteCard(hand) {
  return hand.length
    ? `<div class="card cassette-card ok"><p class="eyebrow">Cassette in hand</p>${hand.map((c) => `<p class="cassette-name">${esc(c.label)}</p>`).join("")}<p class="small">Issued by your CLS. Each recording uses one.</p></div>`
    : `<div class="card cassette-card"><p class="eyebrow">No cassette yet</p><p>You can record once your CLS issues you a cassette.</p></div>`;
}
function appointmentsCard(list = []) {
  return `<div class="card"><p class="eyebrow">Appointments</p>${list.length ? `<ul class="appts">${list.map((a) => `<li><b>${esc(whenIn(a.scheduled_at, a.time_zone))}</b><span>with ${esc(a.cls.name)}</span></li>`).join("")}</ul>` : `<p class="small">None scheduled. Your CLS will set the date with you.</p>`}</div>`;
}
export function whenIn(iso, zone) {
  try {
    return new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone || undefined, timeZoneName: "short" });
  } catch {
    return new Date(iso).toLocaleString();
  }
}

document.addEventListener("click", async (e) => {
  const add = e.target.closest("[data-add-mirror]");
  const rm = e.target.closest("[data-remove-mirror]");
  const li = e.target.closest("[data-liaison]");
  if (!add && !rm && !li) return;
  try {
    if (add) await S.folder.addMirror(add.dataset.addMirror || undefined);
    else if (rm) await S.folder.removeMirror(rm.dataset.removeMirror);
    else await S.folder.setLiaison(li.dataset.liaison);
    plugIn();
  } catch (ex) {
    const el = $("#dest-error");
    if (el) {
      el.textContent = ex.message;
      el.hidden = false;
    }
  }
});

// ---------------------------------------------------------------- Speaker: Record It (before the recorder)

export async function recordIt() {
  steps("record");
  show("speaker");
  await load().catch(() => {});
  const st = state.studio;
  const d = await destinations();
  const hand = st.cassettes_in_hand || [];
  const forInterview = hand.find((c) => c.kind !== "solo");
  const forSolo = hand.find((c) => c.kind === "solo");
  const appt = (st.appointments || [])[0];
  const confirmed = d.ok && d.confirmedAt && Date.now() - new Date(d.confirmedAt).getTime() < 12 * 3600e3;
  const check = (ok, text, sub = "") => `<li class="${ok ? "done" : ""}"><span class="mark">${ok ? "✓" : "○"}</span><span>${text}${sub ? `<span class="sub">${sub}</span>` : ""}</span></li>`;
  $("#speaker-body").innerHTML = `
    <div class="studio-grid">
      <section>
        <h1>Record It</h1>
        <p class="lede">One cassette: two sides of 22 minutes. You press Record; Pause holds for up to ten minutes; the recorder stops itself at 44 minutes.</p>
        <ol class="checklist">
          ${check(hand.length > 0, "Cassette issued by your CLS", hand.map((c) => esc(c.label)).join(" · "))}
          ${check(confirmed, `All ${d.usable.length} destinations confirmed`, confirmed ? "" : `<button class="quiet" data-step="plug">Confirm them in Plug In</button>`)}
          ${check(false, "Headphones recommended", "The beep a minute before each side ends stays off the recording, and so does your CLS's voice.")}
        </ol>
        <div class="buttons">
          ${forInterview ? `<button class="primary" id="join-interview" ${appt && confirmed ? "" : "disabled"}>Join the interview${appt ? ` (${esc(whenIn(appt.scheduled_at, appt.time_zone))})` : ""}</button>` : ""}
          ${forSolo ? `<button id="start-solo" ${confirmed ? "" : "disabled"}>Record a Solo addendum</button>` : ""}
        </div>
        ${!hand.length ? `<p class="dest-gate">You can't record without a cassette. Your CLS issues one.</p>` : forInterview && !appt ? `<p class="dest-gate">No interview is scheduled yet.</p>` : ""}
      </section>
      <aside class="studio-side">${cassetteCard(hand)}${appointmentsCard(st.appointments)}</aside>
    </div>`;
  $("#join-interview")?.addEventListener("click", () => {
    const iv = (state.me.interviews || []).find((i) => i.id === appt.id) || { id: appt.id, historian: { name: appt.cls.name }, media_type: "audio", title: "Interview" };
    joinRoom(iv, { cassette: forInterview, appointment: appt });
  });
  $("#start-solo")?.addEventListener("click", () => {
    joinRoom({ id: `solo-${forSolo.id}`, title: forSolo.label, historian: null, media_type: "audio" }, { solo: true, cassette: forSolo });
  });
}
document.addEventListener("click", (e) => {
  const s = e.target.closest("[data-step]");
  if (!s) return;
  ({ plug: plugIn, record: recordIt })[s.dataset.step]?.();
});

// ---------------------------------------------------------------- Speaker: Unplug

export async function unplug() {
  steps("unplug");
  show("speaker");
  await load().catch(() => {});
  $("#speaker-body").innerHTML = `
    <div class="unplug">
      <h1>Time to unplug</h1>
      <p class="lede">Your recording is filed in every destination, and each copy passed its check.</p>
      <div class="stack" id="unplug-stack"></div>
      <button class="primary" id="unplug-now">Unplug</button>
    </div>`;
  stack($("#unplug-stack"), { filed: state.studio.filed });
  $("#unplug-now").addEventListener("click", () => {
    $("#unplug-now").disabled = true;
    $("#unplug-now").textContent = "Goodbye";
    S.unplug();
  });
}

// ---------------------------------------------------------------- the CLS's five tools

const TOOLS = [
  ["schedule", "Schedule an interview", "Date, time, time zone"],
  ["buy", "Buy a cassette", "$50 each, 10 for $400"],
  ["issue", "Issue a cassette", "Credit to the Speaker"],
  ["metadata", "Establish metadata", "One form per cassette"],
  ["logon", "Log on to interview", "Open an appointment"],
];

export async function cls(tool = state.clsTool || "schedule") {
  state.clsTool = tool;
  steps(null);
  show("cls");
  const st = await load();
  $("#cls-tools").innerHTML = TOOLS.map(([k, t, sub]) => `<button class="tool${k === tool ? " on" : ""}" data-tool="${k}"><b>${t}</b><span>${sub}</span></button>`).join("")
    + `<p class="bank"><b>${st.cassettes_in_bank}</b> cassette${st.cassettes_in_bank === 1 ? "" : "s"} in the bank</p>`;
  ({ schedule: toolSchedule, buy: toolBuy, issue: toolIssue, metadata: toolMetadata, logon: toolLogon })[tool](st);
}
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-tool]");
  if (t) cls(t.dataset.tool);
});

const speakerOptions = (st, selected) => st.speakers.map((s) => `<option value="${s.id}" ${String(selected) === String(s.id) ? "selected" : ""}>${esc(s.name)}</option>`).join("");
const toolError = (msg) => {
  const el = $("#tool-error");
  el.textContent = msg;
  el.hidden = !msg;
};
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const ZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "America/Toronto", "Europe/London", "Europe/Paris", "Europe/Berlin", "Asia/Tokyo", "Australia/Sydney", "UTC"];

function toolSchedule(st) {
  const zones = [...new Set([localZone(), ...ZONES])];
  const row = (i) => `<div class="slot" data-slot="${i}">
      <label>Date<input type="date" name="date"></label>
      <label>Time<input type="time" name="time" value="10:00"></label>
      <label>Time zone<select name="time_zone">${zones.map((z) => `<option ${z === localZone() ? "selected" : ""}>${esc(z)}</option>`).join("")}</select></label>
    </div>`;
  $("#cls-body").innerHTML = `
    <h1>Schedule an interview</h1>
    <p class="lede">Enter the date you agreed, the time and the time zone. Up to six at a time. The Speaker is emailed now, a day before and an hour before.</p>
    ${st.speakers.length ? `<form id="schedule-form" class="form">
      <label>Speaker<select name="speaker_id">${speakerOptions(st)}</select></label>
      <div id="slots">${row(0)}</div>
      <div class="buttons"><button type="button" class="quiet" id="add-slot">Add another (up to 6)</button><button class="primary" type="submit">Schedule</button></div>
    </form>` : `<p>Add a Speaker first, in Issue a cassette.</p>`}
    <p class="problem" id="tool-error" hidden></p>
    <h2>Coming up</h2>
    <ul class="appts big">${st.appointments.map((a) => `<li><b>${esc(whenIn(a.scheduled_at, a.time_zone))}</b><span>${esc(a.speaker.name)}</span><button class="quiet" data-cancel-appt="${a.id}">Cancel</button></li>`).join("") || "<li>Nothing scheduled.</li>"}</ul>`;
  $("#add-slot")?.addEventListener("click", () => {
    const n = $$("#slots .slot").length;
    if (n < 6) $("#slots").insertAdjacentHTML("beforeend", row(n));
  });
  $("#schedule-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const slots = $$("#slots .slot").map((s) => ({ date: s.querySelector("[name=date]").value, time: s.querySelector("[name=time]").value, time_zone: s.querySelector("[name=time_zone]").value })).filter((s) => s.date && s.time);
    try {
      await S.api("POST", "/api/v1/appointments", { speaker_id: e.target.speaker_id.value, slots });
      cls("schedule");
    } catch (ex) {
      toolError(ex.message);
    }
  });
}
document.addEventListener("click", async (e) => {
  const c = e.target.closest("[data-cancel-appt]");
  if (!c) return;
  await S.api("DELETE", `/api/v1/appointments/${c.dataset.cancelAppt}`).catch(() => {});
  cls("schedule");
});

function toolBuy(st) {
  const total = (n) => Math.floor(n / 10) * st.prices.ten_cents + (n % 10) * st.prices.one_cents;
  $("#cls-body").innerHTML = `
    <h1>Buy a cassette</h1>
    <p class="lede">A cassette is ${money(st.prices.one_cents)}, or ${money(st.prices.ten_cents)} for ten. Payment is on Stripe; your cassettes arrive in the bank here.</p>
    <form id="buy-form" class="form buy">
      <label>How many<input type="number" name="quantity" min="1" max="100" value="10"></label>
      <p class="total">Total <b id="buy-total">${money(total(10))}</b></p>
      <button class="primary" type="submit" ${st.prices.online ? "" : "disabled"}>Pay on Stripe</button>
    </form>
    ${st.prices.online ? "" : `<p class="small">Paying online isn't switched on yet. Sondage can add cassettes for you.</p>`}
    <p class="problem" id="tool-error" hidden></p>
    <p class="small">After paying, come back and press <button class="quiet" data-tool="buy">Refresh</button>.</p>`;
  $("#buy-form [name=quantity]").addEventListener("input", (e) => ($("#buy-total").textContent = money(total(Math.max(0, Math.min(100, Number(e.target.value) || 0))))));
  $("#buy-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await S.cls.checkout(Number(e.target.quantity.value));
    } catch (ex) {
      toolError(ex.message);
    }
  });
}

function toolIssue(st) {
  $("#cls-body").innerHTML = `
    <h1>Issue a cassette</h1>
    <p class="lede">Hands one cassette from your bank to a Speaker you've agreed to work with. For a Solo addendum, issue it after talking with them about what they want to record.</p>
    ${st.speakers.length ? `<form id="issue-form" class="form">
      <label>Speaker<select name="speaker_id">${speakerOptions(st)}</select></label>
      <label>What it's for<select name="kind"><option value="capsule">Voice Capsule</option><option value="season">A chapter of a Season</option><option value="solo">Solo addendum</option></select></label>
      <label id="frame-field" hidden>Which of the Six Frames<select name="episode">${FRAMES.map((f) => `<option value="${f}">${cap(f)}</option>`).join("")}</select></label>
      <button class="primary" type="submit" ${st.cassettes_in_bank > 0 ? "" : "disabled"}>Issue a cassette</button>
      ${st.cassettes_in_bank > 0 ? "" : `<p class="dest-gate">Your bank is empty. <button class="quiet" type="button" data-tool="buy">Buy a cassette</button></p>`}
    </form>` : ""}
    <p class="problem" id="tool-error" hidden></p>
    <h2>Your Speakers</h2>
    <ul class="speakers">${st.speakers.map((s) => `<li><b>${esc(s.name)}</b><span>${s.cassettes_in_hand} in hand · ${s.filed} filed</span><button class="quiet" data-setup-code="${s.id}">New setup code</button></li>`).join("") || "<li>None yet.</li>"}</ul>
    <p class="code-shown" id="code-shown" hidden></p>
    <details class="card" ${st.speakers.length ? "" : "open"}><summary>Add a Speaker</summary>
      <form id="speaker-form" class="form">
        <div class="row"><label>Full name<input name="name" required></label><label>Email<input name="email" type="email" required></label></div>
        <div class="row"><label>Given name (for file names)<input name="given_name" required></label><label>Surname (for file names)<input name="surname" required></label></div>
        <div class="row"><label>Family Liaison<input name="liaison_name"></label><label>Family Liaison's email<input name="liaison_email" type="email"></label></div>
        <button type="submit">Add, and make their setup code</button>
      </form>
    </details>`;
  const form = $("#issue-form");
  form?.kind.addEventListener("change", () => ($("#frame-field").hidden = form.kind.value !== "season"));
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await S.api("POST", "/api/v1/cassettes", { speaker_id: form.speaker_id.value, kind: form.kind.value, episode: form.kind.value === "season" ? form.episode.value : null });
      cls("issue");
    } catch (ex) {
      toolError(ex.message);
    }
  });
  $("#speaker-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const r = await S.api("POST", "/api/v1/speakers", { speaker: Object.fromEntries(["name", "email", "given_name", "surname", "liaison_name", "liaison_email"].map((k) => [k, f[k].value])) });
      await cls("issue");
      showCode(r.speaker.name, r.setup_code);
    } catch (ex) {
      toolError(ex.message);
    }
  });
}
function showCode(name, code) {
  const el = $("#code-shown");
  el.innerHTML = `Setup code for ${esc(name)}: <b class="code-big">${esc(code)}</b><span class="small">They type it when Studio first opens. It works once, for 14 days.</span>`;
  el.hidden = false;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-setup-code]");
  if (!b) return;
  const r = await S.api("POST", `/api/v1/speakers/${b.dataset.setupCode}/setup_code`);
  showCode(state.studio.speakers.find((s) => String(s.id) === b.dataset.setupCode)?.name || "", r.setup_code);
});

async function toolMetadata(st, chosen) {
  const open = st.cassettes.filter((c) => c.status !== "filed");
  const id = chosen || state.metaCassette || open[0]?.id;
  state.metaCassette = id;
  if (!open.length) {
    $("#cls-body").innerHTML = `<h1>Establish metadata</h1><p class="lede">Issue a cassette first. Each one gets its own form.</p>`;
    return;
  }
  const m = await S.api("GET", `/api/v1/cassettes/${id}/metadata`).catch(() => ({ fields: {} }));
  const sp = m.fields?.speaker || {};
  const cl = m.fields?.cls || {};
  $("#cls-body").innerHTML = `
    <h1>Establish metadata</h1>
    <p class="lede">One form for each cassette. Studio adds the date and time of the interview, and the Sondage manifest, by itself.</p>
    <label class="pick">Cassette<select id="meta-cassette">${open.map((c) => `<option value="${c.id}" ${String(c.id) === String(id) ? "selected" : ""}>${esc(c.speaker.name)}: ${esc(c.label)}${c.metadata_complete ? " ✓" : ""}</option>`).join("")}</select></label>
    <form id="meta-form" class="form meta">
      <fieldset><legend>About the Speaker</legend>
        <label>Date of birth<input type="date" name="speaker_birthdate" value="${esc(sp.date_of_birth || "")}"></label>
        <label>Location during the interview<input name="speaker_location" value="${esc(sp.location_during_interview || "")}"></label>
        <label>Biography from the Speaker<textarea name="speaker_biography" rows="6">${esc(sp.biography || "")}</textarea></label>
      </fieldset>
      <fieldset><legend>About the CLS</legend>
        <label>Name<input name="cls_name" value="${esc(cl.name || cl.issued_by || st.cls.name || "")}"></label>
        <label>Certification number<input name="cls_certification_number" value="${esc(cl.certification_number || st.cls.certification_number || "")}"></label>
        <label>Certification expires<input type="date" name="cls_certification_expires_on" value="${esc(cl.certification_expires || st.cls.certification_expires_on || "")}"></label>
        <label>Degrees (MA, PhD, MFA and so on)<input name="cls_degrees" value="${esc(cl.degrees || st.cls.degrees || "")}"></label>
        <label>Technical manifest, PDF<span class="pdf-row"><span id="pdf-name">${esc(m.technical_manifest || "None yet")}</span><button type="button" id="pick-pdf">Upload</button></span></label>
      </fieldset>
      <div class="buttons"><button class="primary" type="submit">Save</button><span class="saved-note" id="meta-saved" hidden>Saved ✓</span></div>
    </form>
    <p class="problem" id="tool-error" hidden></p>`;
  let pdf = null;
  $("#meta-cassette").addEventListener("change", (e) => toolMetadata(st, e.target.value));
  $("#pick-pdf").addEventListener("click", async () => {
    try {
      pdf = await S.cls.pickPdf();
      if (pdf) $("#pdf-name").textContent = `${pdf.name} (ready to save)`;
    } catch (ex) {
      toolError(ex.message);
    }
  });
  $("#meta-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const metadata = Object.fromEntries(["speaker_birthdate", "speaker_location", "speaker_biography", "cls_name", "cls_certification_number", "cls_certification_expires_on", "cls_degrees"].map((k) => [k, f[k].value]));
    try {
      const r = await S.api("PATCH", `/api/v1/cassettes/${id}/metadata`, { metadata, ...(pdf ? { technical_manifest: { name: pdf.name, base64: pdf.base64 } } : {}) });
      pdf = null;
      $("#meta-saved").textContent = r.complete ? "Saved ✓ Complete" : "Saved. Still needed before the interview: every field and the PDF.";
      $("#meta-saved").hidden = false;
      $("#pdf-name").textContent = r.technical_manifest || "None yet";
    } catch (ex) {
      toolError(ex.message);
    }
  });
}

function toolLogon(st) {
  $("#cls-body").innerHTML = `
    <h1>Log on to interview</h1>
    <p class="lede">Pick the appointment, log on, and talk. The Speaker runs the recorder; you do nothing else here.</p>
    <ul class="appts big">${st.appointments.map((a) => `<li><b>${esc(whenIn(a.scheduled_at, a.time_zone))}</b><span>${esc(a.speaker.name)}</span><button class="primary" data-logon="${a.id}">Log on</button></li>`).join("") || "<li>No appointments. Schedule one first.</li>"}</ul>
    <p class="problem" id="tool-error" hidden></p>
    <p class="small">The interview opens in its own window. Headphones are recommended, so the Speaker's voice doesn't reach your microphone.</p>`;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-logon]");
  if (!b) return;
  b.disabled = true;
  try {
    await S.cls.openRoom(Number(b.dataset.logon));
  } catch (ex) {
    toolError(ex.message);
  } finally {
    b.disabled = false;
  }
});

// ---------------------------------------------------------------- the beep

// One beep in the headphones, one minute before each side ends. It plays to the
// computer's output only; it's never added to the recording. (Without headphones the
// microphone can hear it, so it's quiet.)
let beepCtx = null;
export function beep(freq = 660, ms = 450, gain = 0.06) {
  try {
    beepCtx ||= new AudioContext();
    const o = beepCtx.createOscillator();
    const g = beepCtx.createGain();
    o.frequency.value = freq;
    o.connect(g).connect(beepCtx.destination);
    const t = beepCtx.currentTime;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
    o.start(t);
    o.stop(t + ms / 1000 + 0.02);
  } catch {}
}
export function beepFor(room, left) {
  room.beeped ||= new Set();
  if (left <= 60 && left > 59 && !room.beeped.has(room.side)) {
    room.beeped.add(room.side);
    room.beepedAt = Date.now();
    beep();
  }
}

// The level meter: bars that move with the microphone, so the Speaker can see it hears them.
export function levelMeter(stream, el) {
  const bars = 24;
  el.innerHTML = Array.from({ length: bars }, () => "<i></i>").join("");
  try {
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    const hist = new Array(bars).fill(0);
    let raf = 0;
    const tick = () => {
      an.getFloatTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      hist.push(Math.min(1, Math.sqrt(peak) * 1.4));
      hist.shift();
      el.querySelectorAll("i").forEach((b, i) => (b.style.height = `${Math.max(6, hist[i] * 100)}%`));
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      ctx.close().catch(() => {});
    };
  } catch {
    el.hidden = true;
    return () => {};
  }
}
