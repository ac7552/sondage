// Preservation Description Information for one recording (OAIS), written as PREMIS 3.0:
// what each file is (format, size, SHA-512), what happened to it and when (captured,
// transferred, created, fingerprinted, put in the archive, checked), who and what took
// part (the two people, the app, the browser, the microphones), and who holds it.
// https://www.loc.gov/standards/premis/
//
// It sits beside the Sitting's files in the archive, so it travels with them.

import crypto from "node:crypto";

// PRONOM (The National Archives' format registry) identifiers.
export const FORMATS = {
  ".wav": { name: "Broadcast WAVE", version: "1 (PCM, 24-bit, 48 kHz)", pronom: "fmt/2", mime: "audio/x-wav" },
  ".pdf": { name: "Portable Document Format", mime: "application/pdf" },
  ".json": { name: "JSON Data Interchange Format", pronom: "fmt/817", mime: "application/json" },
  ".xml": { name: "Extensible Markup Language", mime: "application/xml" },
  ".txt": { name: "Plain text (UTF-8)", mime: "text/plain" },
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
const uuid = () => crypto.randomUUID();
const el = (name, inner, attrs = "") => `<premis:${name}${attrs}>${inner}</premis:${name}>`;
const ext = (name) => (name.match(/\.[a-z0-9]+$/i) || [""])[0].toLowerCase();

// sitting: { object, label, entity, solo, startedAt, endedAt, sides: [{ side, startedAt, endedAt }] }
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
  const fellow = agent("person", people.fellow || "Speaker", "Speaker");
  const scholar = sitting.solo ? null : agent("person", people.scholar || "Certified Legacy Scholar", `Certified Legacy Scholar${people.certification ? `, certification ${people.certification}` : ""}`);
  const app = agent("software", `${software.app || "Sondage Studio"} ${software.version || ""}`.trim(), [software.os, software.electron && `Electron ${software.electron}`].filter(Boolean).join("; "));
  const browserTrack = tracks.find((t) => t.role === "historian" && t.info?.browser);
  const browser = sitting.solo ? null : agent("software", "The CLS's Sondage Studio", browserTrack?.info?.browser || "not reported");
  const mics = new Map();
  for (const t of tracks.filter((x) => x.kind === "audio")) {
    const label = t.info?.device?.label || "Microphone";
    const key = `${t.role}:${label}`;
    if (!mics.has(key)) mics.set(key, agent("hardware", label, `${t.role === "fellow" ? "The Speaker's" : "The CLS's"} microphone, recorded at ${t.info?.sampleRate || "?"} Hz with no processing switched on`));
  }

  const events = [];
  const event = (type, when, detail, outcome, links, objects) => events.push({ id: uuid(), type, when, detail, outcome, links, objects });
  const all = files.map((f) => f.logical);
  const masters = files.filter((f) => ext(f.name) === ".wav").map((f) => f.logical);
  for (const s of sitting.sides || []) {
    const side = `Side ${String.fromCharCode(64 + Number(s.side))}`;
    const onSide = files.filter((f) => f.side === Number(s.side)).map((f) => f.logical);
    event("capture", s.startedAt, sitting.solo
      ? `${side} recorded: the Speaker's microphone, raw, on their own computer. A Solo addendum, recorded alone; no AI was involved.`
      : `${side} recorded: each person's microphone, raw, on their own computer. A live conversation between two people; no AI was involved.`, "success",
      [[fellow, "interviewee"], ...(scholar ? [[scholar, "interviewer"], [browser, "the CLS's recording software"]] : []), [app, "recording software"], ...[...mics.values()].map((m) => [m, "microphone"])], onSide);
  }
  const scholarTracks = tracks.filter((t) => t.role === "historian" && t.info?.source !== "call");
  if (scholarTracks.length) {
    const pieces = scholarTracks.reduce((n, t) => n + (t.chunks?.length || 0), 0);
    event("transfer", sitting.endedAt, `The CLS's recording travelled to the Speaker's computer during the call, over an encrypted peer-to-peer link, in ${pieces} pieces of about 10 seconds. Each piece was checked against its SHA-256 on arrival and chained to the one before; final chains: ${scholarTracks.map((t) => `${t.id} ${t.link}`).join("; ")}.`, "success", [[app, "receiving software"], [browser, "sending software"]], masters);
  }
  event("creation", filedAt, sitting.solo
    ? "Each side's raw file made from the staged pieces (one channel, the Speaker), 24-bit at 48 kHz, nothing processed; and a working mix, centred and levelled to -1 dBFS."
    : "Each side's raw file made from the staged pieces: the Speaker on channel 1 (left), the CLS on channel 2 (right), 24-bit at 48 kHz, nothing processed; and a working mix, both voices centred and levelled to -1 dBFS.", "success", [[app, "software"]], all.filter((p) => !/premis/.test(p)));
  event("message digest calculation", filedAt, "SHA-512 of every file, recorded here, in the BagIt manifest, in the sitting record and in the archive's inventory.", "success", [[app, "software"]], all);
  event("ingestion", filedAt, `Moved from a BagIt bag in sip/ into the Speaker's archive: OCFL object ${sitting.object}, version ${version}.`, "success", [[app, "software"], [fellow, "owner"]], all);
  event("fixity check", filedAt, "Each file's SHA-512 recomputed from the archive copy after filing; all matched.", "success", [[app, "software"]], all);

  const objId = (logical) => el("objectIdentifier", el("objectIdentifierType", "local") + el("objectIdentifierValue", esc(logical)));
  const entityId = sitting.entity;
  const objects = [
    `<premis:object xsi:type="premis:intellectualEntity">${el("objectIdentifier", el("objectIdentifierType", "Sondage Sitting") + el("objectIdentifierValue", esc(entityId)))}${el("significantProperties", el("significantPropertiesType", "content") + el("significantPropertiesValue", sitting.solo ? "A Solo addendum: the Speaker recording alone, on one cassette of two 22-minute sides" : "A live, unscripted conversation between a Speaker and a Certified Legacy Scholar, on one cassette of two 22-minute sides"))}${el("originalName", esc(sitting.label))}</premis:object>`,
    ...files.map((f) => {
      const fmt = FORMATS[ext(f.name)] || { name: "unknown" };
      const designation = el("formatDesignation", el("formatName", esc(fmt.name)) + (fmt.version ? el("formatVersion", esc(fmt.version)) : ""));
      const registry = fmt.pronom ? el("formatRegistry", el("formatRegistryName", "PRONOM") + el("formatRegistryKey", fmt.pronom)) : "";
      const sig = f.what ? el("significantProperties", el("significantPropertiesType", "description") + el("significantPropertiesValue", esc(f.what))) : "";
      return `<premis:object xsi:type="premis:file">${objId(f.logical)}${sig}${el("objectCharacteristics", el("compositionLevel", "0") + el("fixity", el("messageDigestAlgorithm", "SHA-512") + el("messageDigest", f.sha512 || "") + el("messageDigestOriginator", "Sondage Studio")) + (f.bytes != null ? el("size", String(f.bytes)) : "") + el("format", designation + registry))}${el("originalName", esc(f.name))}${el("relationship", el("relationshipType", "structural") + el("relationshipSubType", "is included in") + el("relatedObjectIdentifier", el("relatedObjectIdentifierType", "Sondage Sitting") + el("relatedObjectIdentifierValue", esc(entityId))))}</premis:object>`;
    }),
  ];
  const evXml = events.map((e) => `<premis:event>${el("eventIdentifier", el("eventIdentifierType", "UUID") + el("eventIdentifierValue", e.id))}${el("eventType", esc(e.type))}${el("eventDateTime", esc(new Date(e.when || filedAt).toISOString()))}${el("eventDetailInformation", el("eventDetail", esc(e.detail)))}${el("eventOutcomeInformation", el("eventOutcome", e.outcome))}${e.links.map(([id, role]) => el("linkingAgentIdentifier", el("linkingAgentIdentifierType", "UUID") + el("linkingAgentIdentifierValue", id) + el("linkingAgentRole", esc(role)))).join("")}${(e.objects || []).map((o) => el("linkingObjectIdentifier", el("linkingObjectIdentifierType", "local") + el("linkingObjectIdentifierValue", esc(o)))).join("")}</premis:event>`);
  const agXml = agents.map((a) => `<premis:agent>${el("agentIdentifier", el("agentIdentifierType", "UUID") + el("agentIdentifierValue", a.id))}${el("agentName", esc(a.name))}${el("agentType", a.type)}${a.note ? el("agentNote", esc(a.note)) : ""}</premis:agent>`);
  const rights = `<premis:rights>${el("rightsStatement", el("rightsStatementIdentifier", el("rightsStatementIdentifierType", "UUID") + el("rightsStatementIdentifierValue", uuid())) + el("rightsBasis", "other") + el("otherRightsInformation", el("otherRightsBasis", "ownership") + el("otherRightsNote", esc(`Held by ${people.fellow || "the Speaker"} in destinations they chose, one of them their Family Liaison's${people.liaison ? ` (${people.liaison})` : ""}, who has full access. Sondage holds no copy; the CLS's computer kept each piece only until it was confirmed.`))) + el("rightsGranted", el("act", "disseminate") + el("restriction", esc(`Only by ${people.fellow || "the Speaker"}, their Family Liaison, or as they direct`))))}</premis:rights>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<premis:premis xmlns:premis="http://www.loc.gov/premis/v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.loc.gov/premis/v3 https://www.loc.gov/standards/premis/premis.xsd" version="3.0">
${[...objects, ...evXml, ...agXml, rights].map((x) => "  " + x).join("\n")}
</premis:premis>
`;
}

// The Sondage manifest: a standing document, filed with every recording, that says
// what Sondage is, what it did, and how to read the archive decades from now without
// Sondage. (Placeholder wording until Stephen supplies Sondage's own.)
export function sondageManifest({ object, solo = false }) {
  return `THE SONDAGE MANIFEST
====================

Sondage records the voices of people who have lived full lives, in conversation with a
Certified Legacy Scholar (CLS), on a cassette of forty-four minutes: two sides of
twenty-two. Nothing is written by a machine. No AI touched this recording. Sondage
holds no copy: the recording lives in the places its Speaker chose, one of them their
Family Liaison's.
${solo ? `
THIS IS A SOLO ADDENDUM
  The Speaker recorded this cassette alone, in their own time, after talking with their
  CLS about what they wanted to say. There is one voice and one channel. The CLS
  issued the cassette and filled in its metadata, but took no part in the recording.
` : ""}
HOW THE ARCHIVE IS LAID OUT (this is ${object})
  aip/                        the archive: OCFL 1.1 (https://ocfl.io)
    {year}-{surname}-{given}_capsule/   Voice Capsules
    {year}-{surname}-{given}_season/    the chapters of a Season
    {year}-{surname}-{given}_solo/      Solo addenda
      inventory.json          every file, its SHA-512, every version
      v1/, v2/, ...           one version for each recording, never changed once written
        content/01-documentation/   the technical manifest (from the CLS) and this file
        content/02-audio/           the recordings
        content/03-records/         the sitting record, metadata and preservation record

FILE NAMES
  {year}-{surname}-{given}_{type}[-{episode}]_sitting-{nn}_{role}[-{side}]_{date}.{ext}
  raw-side-a / raw-side-b   the recording, exactly as made
  mix-side-a / mix-side-b   the working mix
  The year is that of the object's first Sitting; the date is the day the Sitting began.

THE FORMATS
  Recordings: Broadcast WAVE (PRONOM fmt/2), PCM 24-bit integer, 48,000 samples a second.
    raw: ${solo ? "one channel, the Speaker." : "channel 1 (left) the Speaker, channel 2 (right) the CLS."} Recorded on each
    person's own computer with no processing: nothing mixed, levelled or edited.
    mix: both voices in the centre, raised so the loudest moment is at -1 dBFS.
    Both play in most audio software (Audacity, VLC).
  Records: JSON (UTF-8). Preservation record: PREMIS 3.0 XML.

CHECKING NOTHING HAS CHANGED
  Every file's SHA-512 is in inventory.json. On most computers:
    shasum -a 512 FILE        (macOS)      sha512sum FILE        (Linux)
    certutil -hashfile FILE SHA512        (Windows)
`;
}
