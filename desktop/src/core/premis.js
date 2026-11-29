// Preservation Description Information for a Sitting (OAIS), written as PREMIS 3.0:
// what each file is (format, size, SHA-512), what happened to it and when (captured,
// transferred, created, fingerprinted, put in the archive, checked), who and what took
// part (the two people, the app, the browser, the microphones), and who holds it.
// https://www.loc.gov/standards/premis/
//
// It sits beside the Sitting's files in the archive, so it travels with them.

import crypto from "node:crypto";

// PRONOM (The National Archives' format registry) identifiers.
export const FORMATS = {
  ".wav": { name: "Waveform Audio (WAVEFORMATEX)", version: "IEEE float, 32-bit, 2 channels", pronom: "fmt/142", mime: "audio/x-wav" },
  ".webm": { name: "WebM", pronom: "fmt/573", mime: "video/webm" },
  ".json": { name: "JSON Data Interchange Format", pronom: "fmt/817", mime: "application/json" },
  ".xml": { name: "Extensible Markup Language", mime: "application/xml" },
  ".txt": { name: "Plain text (UTF-8)", mime: "text/plain" },
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
const uuid = () => crypto.randomUUID();
const el = (name, inner, attrs = "") => `<premis:${name}${attrs}>${inner}</premis:${name}>`;
const ext = (name) => (name.match(/\.[a-z0-9]+$/i) || [""])[0].toLowerCase();

// sitting: { seasonKey, sitting, startedAt, endedAt, sides: [{ side, startedAt, endedAt }] }
// files: [{ logical, name, sha512, bytes, what, channels? }]
// people: { fellow, scholar }; software: { app, version, os, electron, browser }
// tracks: staged tracks ({ id, role, kind, info, chunks, link }) for transfer and devices
// filedAt: when it was put in the archive; version: the archive version (e.g. "v3")
export function premisXml({ sitting, files, people, software, tracks = [], filedAt, version }) {
  const agents = [];
  const agent = (type, name, note) => {
    const id = uuid();
    agents.push({ id, type, name, note });
    return id;
  };
  const fellow = agent("person", people.fellow || "Senior Fellow", "Senior Fellow");
  const scholar = agent("person", people.scholar || "Certified Legacy Scholar", "Certified Legacy Scholar");
  const app = agent("software", `${software.app || "Sondage desktop app"} ${software.version || ""}`.trim(), [software.os, software.electron && `Electron ${software.electron}`].filter(Boolean).join("; "));
  const browserTrack = tracks.find((t) => t.role === "historian" && t.info?.browser);
  const browser = agent("software", "The Scholar's web browser", browserTrack?.info?.browser || "not reported");
  const mics = new Map();
  for (const t of tracks.filter((x) => x.kind === "audio")) {
    const label = t.info?.device?.label || "Microphone";
    const key = `${t.role}:${label}`;
    if (!mics.has(key)) mics.set(key, agent("hardware", label, `${t.role === "fellow" ? "The Senior Fellow's" : "The Scholar's"} microphone, recorded at ${t.info?.sampleRate || "?"} Hz with no processing switched on`));
  }

  const events = [];
  const event = (type, when, detail, outcome, links, objects) => events.push({ id: uuid(), type, when, detail, outcome, links, objects });
  const all = files.map((f) => f.logical);
  const masters = files.filter((f) => ext(f.name) === ".wav").map((f) => f.logical);
  for (const s of sitting.sides || []) {
    const side = `Side ${String.fromCharCode(64 + Number(s.side))}`;
    const onSide = files.filter((f) => f.side === Number(s.side)).map((f) => f.logical);
    event("capture", s.startedAt, `${side} recorded: each person's microphone raw (32-bit float) on their own computer, both cameras compressed. A live conversation between two people; no AI was involved.`, "success",
      [[fellow, "interviewee"], [scholar, "interviewer"], [app, "recording software"], [browser, "the Scholar's recording software"], ...[...mics.values()].map((m) => [m, "microphone"])], onSide);
  }
  const scholarTracks = tracks.filter((t) => t.role === "historian" && t.info?.source !== "call");
  if (scholarTracks.length) {
    const pieces = scholarTracks.reduce((n, t) => n + (t.chunks?.length || 0), 0);
    event("transfer", sitting.endedAt, `The Scholar's recording travelled to the Senior Fellow's computer during the call, over an encrypted peer-to-peer link, in ${pieces} pieces of about 10 seconds. Each piece was checked against its SHA-256 on arrival and chained to the one before; final chains: ${scholarTracks.map((t) => `${t.id} ${t.link}`).join("; ")}.`, "success", [[app, "receiving software"], [browser, "sending software"]], masters);
  }
  event("creation", filedAt, "Each side's master made from the staged pieces: the Senior Fellow on channel 1 (left), the Scholar on channel 2 (right), samples unaltered. Each camera's pieces joined into one WebM file per side.", "success", [[app, "software"]], all.filter((p) => !/premis/.test(p)));
  event("message digest calculation", filedAt, "SHA-512 of every file, recorded here, in the Sitting record and in the archive's inventory.", "success", [[app, "software"]], all);
  event("ingestion", filedAt, `Filed in the Senior Fellow's archive (OCFL object ${sitting.seasonKey}, version ${version}).`, "success", [[app, "software"], [fellow, "owner"]], all);
  event("fixity check", filedAt, "Each file's SHA-512 recomputed from the archive copy after filing; all matched.", "success", [[app, "software"]], all);

  const objId = (logical) => el("objectIdentifier", el("objectIdentifierType", "local") + el("objectIdentifierValue", esc(logical)));
  const entityId = `${sitting.seasonKey}/sitting-${String(sitting.sitting).padStart(2, "0")}`;
  const objects = [
    `<premis:object xsi:type="premis:intellectualEntity">${el("objectIdentifier", el("objectIdentifierType", "Sondage Sitting") + el("objectIdentifierValue", esc(entityId)))}${el("significantProperties", el("significantPropertiesType", "content") + el("significantPropertiesValue", "A live, unscripted conversation between a Senior Fellow and a Certified Legacy Scholar, in sides of up to 22 minutes"))}${el("originalName", esc(`Sitting ${String(sitting.sitting).padStart(2, "0")}`))}</premis:object>`,
    ...files.map((f) => {
      const fmt = FORMATS[ext(f.name)] || { name: "unknown" };
      const designation = el("formatDesignation", el("formatName", esc(fmt.name)) + (fmt.version ? el("formatVersion", esc(fmt.version)) : ""));
      const registry = fmt.pronom ? el("formatRegistry", el("formatRegistryName", "PRONOM") + el("formatRegistryKey", fmt.pronom)) : "";
      const sig = f.what ? el("significantProperties", el("significantPropertiesType", "description") + el("significantPropertiesValue", esc(f.what))) : "";
      return `<premis:object xsi:type="premis:file">${objId(f.logical)}${sig}${el("objectCharacteristics", el("compositionLevel", "0") + el("fixity", el("messageDigestAlgorithm", "SHA-512") + el("messageDigest", f.sha512 || "") + el("messageDigestOriginator", "Sondage desktop app")) + (f.bytes != null ? el("size", String(f.bytes)) : "") + el("format", designation + registry))}${el("originalName", esc(f.name))}${el("relationship", el("relationshipType", "structural") + el("relationshipSubType", "is included in") + el("relatedObjectIdentifier", el("relatedObjectIdentifierType", "Sondage Sitting") + el("relatedObjectIdentifierValue", esc(entityId))))}</premis:object>`;
    }),
  ];
  const evXml = events.map((e) => `<premis:event>${el("eventIdentifier", el("eventIdentifierType", "UUID") + el("eventIdentifierValue", e.id))}${el("eventType", esc(e.type))}${el("eventDateTime", esc(new Date(e.when || filedAt).toISOString()))}${el("eventDetailInformation", el("eventDetail", esc(e.detail)))}${el("eventOutcomeInformation", el("eventOutcome", e.outcome))}${e.links.map(([id, role]) => el("linkingAgentIdentifier", el("linkingAgentIdentifierType", "UUID") + el("linkingAgentIdentifierValue", id) + el("linkingAgentRole", esc(role)))).join("")}${(e.objects || []).map((o) => el("linkingObjectIdentifier", el("linkingObjectIdentifierType", "local") + el("linkingObjectIdentifierValue", esc(o)))).join("")}</premis:event>`);
  const agXml = agents.map((a) => `<premis:agent>${el("agentIdentifier", el("agentIdentifierType", "UUID") + el("agentIdentifierValue", a.id))}${el("agentName", esc(a.name))}${el("agentType", a.type)}${a.note ? el("agentNote", esc(a.note)) : ""}</premis:agent>`);
  const rights = `<premis:rights>${el("rightsStatement", el("rightsStatementIdentifier", el("rightsStatementIdentifierType", "UUID") + el("rightsStatementIdentifierValue", uuid())) + el("rightsBasis", "other") + el("otherRightsInformation", el("otherRightsBasis", "ownership") + el("otherRightsNote", esc(`Held by ${people.fellow || "the Senior Fellow"} alone, in their own archive. Sondage keeps no copy. The Scholar's copy was deleted once this was filed.`))) + el("rightsGranted", el("act", "disseminate") + el("restriction", esc(`Only by ${people.fellow || "the Senior Fellow"}, or as they direct`))))}</premis:rights>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<premis:premis xmlns:premis="http://www.loc.gov/premis/v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.loc.gov/premis/v3 https://www.loc.gov/standards/premis/premis.xsd" version="3.0">
${[...objects, ...evXml, ...agXml, rights].map((x) => "  " + x).join("\n")}
</premis:premis>
`;
}

// Representation Information (OAIS): how to read what's in the archive, decades from
// now, without Sondage. Filed once, at the start of each Senior Fellow's archive.
export function aboutText({ seasonKey }) {
  return `ABOUT THIS ARCHIVE
==================

This folder is the personal archive of one Senior Fellow of Sondage (Season ${seasonKey}).
It holds recordings of Sittings: live conversations between the Senior Fellow and a
Certified Legacy Scholar. It is kept by the Senior Fellow alone; Sondage keeps no copy.

It is laid out as an OCFL object (Oxford Common File Layout 1.1, https://ocfl.io), the way
many libraries keep digital collections, so it can be read and checked without any
Sondage software.

HOW IT IS LAID OUT
  inventory.json            every file, its SHA-512 fingerprint, and every version
  v1/, v2/, ...             one version for each Sitting, in the order they were filed;
                            a version is never changed once written
  .../content/03-sittings/sitting-NN/   the files of Sitting NN

FILE NAMES
  {season}_sitting-NN_{what}_{YYYY-MM-DD}.{ext}, all lowercase. A Sitting is made like a
  cassette: Side A, a pause, Side B, each up to 22 minutes.

  master-side-a / -b    the recording of each side (the master)
  video-senior-fellow-side-a / -b, video-scholar-side-a / -b   each person's camera
  sitting-record        the Sitting's facts: times, durations, SHA-512 of every file
  premis                its preservation record (PREMIS 3.0): what each file is, what
                        happened to it and when, who and what took part, who holds it

THE FORMATS
  Masters: WAV (RIFF WAVE), 32-bit IEEE floating point, 2 channels, at the rate the
    Senior Fellow's microphone recorded (usually 48,000 or 44,100 samples a second).
    Channel 1 (left): the Senior Fellow. Channel 2 (right): the Scholar.
    Each voice was recorded raw on its own computer, with no processing; nothing has
    been mixed, levelled or edited. PRONOM fmt/142.
    Plays in most audio software (e.g. Audacity, VLC). Because the two voices are on
    separate channels, listening on headphones puts one voice in each ear; use your
    software's "mono" setting to hear both in the middle.
  Videos: WebM (VP8 or VP9 video), compressed. The Senior Fellow's camera was recorded
    on their computer; the Scholar's as it arrived over the call. The WAV masters are
    the record of what was said; the videos are for seeing it. PRONOM fmt/573.
  Sitting records: JSON (UTF-8). PRONOM fmt/817.
  Preservation records: XML (UTF-8), PREMIS 3.0 (https://www.loc.gov/standards/premis/).

CHECKING NOTHING HAS CHANGED
  Every file's SHA-512 is listed in inventory.json (and again in the Sitting record and
  its preservation record). On most computers:
    shasum -a 512 FILE        (macOS)      sha512sum FILE        (Linux)
    certutil -hashfile FILE SHA512        (Windows)
  The Sondage app also re-checks every file regularly and says so in Help.
`;
}
