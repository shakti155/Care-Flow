// CareFlow server: one file, no dependencies, Node 18+.
// Run: node server.mjs   (reads settings from environment or a .env file)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dir = path.dirname(fileURLToPath(import.meta.url));

/* ---------- settings (.env + environment) ---------- */
try {
  for (const line of fs.readFileSync(path.join(__dir, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {}
const env = (k, d = "") => (process.env[k] ?? d).trim().replace(/^["']+|["']+$/g, "").trim(); // ignores stray quotes/spaces pasted into Render

const PORT = Number(env("PORT", "3001"));
const WEBHOOK_SECRET = env("OMNIDIMENSION_WEBHOOK_SECRET");
const DATA_DIR = path.join(__dir, "data");
const WORK_START = env("WORK_START", "09:00");
const WORK_END = env("WORK_END", "18:00");
const SLOT_MIN = Number(env("SLOT_MINUTES", "30"));
const AI_TIMEOUT_MS = Number(env("AI_TIMEOUT_MS", "15000"));
const COOLDOWN_MS = Number(env("AI_COOLDOWN_SECONDS", "180")) * 1000;
const SMS_ROUTE = env("FAST2SMS_ROUTE", "q");

const DOCTORS = env("DOCTORS")
  ? JSON.parse(env("DOCTORS"))
  : [
      { name: "Dr. Priya", specialty: "General" },
      { name: "Dr. Arjun Rao", specialty: "Cardiology" },
      { name: "Dr. Meera Nair", specialty: "Pediatrics" },
      { name: "Dr. Kavya Shah", specialty: "Dermatology" },
    ];

const SPECIALTY_WORDS = {
  Cardiology: ["heart", "cardio", "cardiac", "chest", "bp", "blood pressure", "palpitation"],
  Pediatrics: ["child", "kid", "baby", "pediatric", "paediatric", "infant"],
  Dermatology: ["derma", "skin", "rash", "acne", "pimple", "eczema", "itch", "hair fall", "hair loss", "psoriasis", "fungal"],
};

/* ---------- time helpers (clinic runs on India time) ---------- */
const pad = (n) => String(n).padStart(2, "0");
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
function nowIST() {
  const d = new Date(Date.now() + 5.5 * 3600e3);
  return { date: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes(), dow: d.getUTCDay() };
}
function addDays(date, n) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const TIMES = [];
for (let m = toMin(WORK_START); m + SLOT_MIN <= toMin(WORK_END); m += SLOT_MIN) TIMES.push(fromMin(m));

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export function parseDate(input) {
  if (!input) return null;
  const s = String(input).trim().toLowerCase();
  const now = nowIST();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (s === "today") return now.date;
  if (s === "tomorrow") return addDays(now.date, 1);
  if (s === "day after tomorrow") return addDays(now.date, 2);
  const wd = s.match(/^(?:next |this |on )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/);
  if (wd) {
    let diff = (WEEKDAYS.indexOf(wd[1]) - now.dow + 7) % 7;
    if (diff === 0 && s.startsWith("next")) diff = 7;
    return addDays(now.date, diff);
  }
  let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?$/);
  if (m) {
    let y = m[3] ? Number(m[3]) : Number(now.date.slice(0, 4));
    if (y < 100) y += 2000;
    const d = `${y}-${pad(m[2])}-${pad(m[1])}`;
    return !m[3] && d < now.date ? `${y + 1}-${pad(m[2])}-${pad(m[1])}` : d;
  }
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*(?:\s+(\d{4}))?$/);
  if (m && MONTHS.includes(m[2])) {
    const y = m[3] ? Number(m[3]) : Number(now.date.slice(0, 4));
    const d = `${y}-${pad(MONTHS.indexOf(m[2]) + 1)}-${pad(m[1])}`;
    return !m[3] && d < now.date ? `${y + 1}-${d.slice(5)}` : d;
  }
  return null;
}
export function parseTime(input) {
  if (!input) return null;
  const s = String(input).trim().toLowerCase();
  const named = { morning: "10:00", afternoon: "14:00", evening: "17:00", noon: "12:00" };
  if (named[s]) return named[s];
  const m = s.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  const ap = m[3] && m[3][0];
  if (h > 23 || min > 59) return null;
  if (ap === "p" && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  if (!ap && h >= 1 && h <= 7) h += 12; // clinic hours: "4" means 4 PM
  return `${pad(h)}:${pad(min)}`;
}
const snap = (t) => fromMin(Math.floor(toMin(t) / SLOT_MIN) * SLOT_MIN);

/* ---------- storage: one JSON file, loaded once, saved on every change ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
const STATE_FILE = path.join(DATA_DIR, "slots.json");
let state = { seq: 0, bookings: [], calls: [], comms: [], requests: [] };
if (fs.existsSync(STATE_FILE)) state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) };
function save() {
  const tmp = STATE_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}
function logComm(r) {
  state.comms.push({ id: `C-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, recordedAt: new Date().toISOString(), direction: "outbound", ...r });
  state.comms = state.comms.slice(-500);
  save();
}
const maskPhone = (n) => String(n).slice(0, -4).replace(/\d/g, "x") + String(n).slice(-4);
const bookedAt = (doctor, date, time) =>
  state.bookings.find((b) => b.doctor === doctor && b.date === date && b.time === time);

/* ---------- booking logic (shared by dashboard, calls and WhatsApp) ---------- */
function candidateDoctors({ doctor, specialty, reason }) {
  if (doctor) {
    const d = DOCTORS.filter((x) => x.name.toLowerCase().includes(String(doctor).toLowerCase()));
    if (d.length) return d;
  }
  const text = `${specialty || ""} ${reason || ""}`.toLowerCase();
  for (const [spec, words] of Object.entries(SPECIALTY_WORDS)) {
    if (words.some((w) => text.includes(w)) || text.includes(spec.toLowerCase())) {
      const d = DOCTORS.filter((x) => x.specialty === spec);
      if (d.length) return d;
    }
  }
  const gen = DOCTORS.filter((x) => x.specialty === "General");
  return gen.length ? gen : DOCTORS;
}
function isPast(date, time) {
  const n = nowIST();
  return date < n.date || (date === n.date && toMin(time) <= n.min);
}
function freeSlots(docs, date) {
  const out = [];
  for (const d of docs) for (const t of TIMES) if (!isPast(date, t) && !bookedAt(d.name, date, t)) out.push({ doctor: d.name, date, time: t });
  return out;
}
function alternatives(docs, date, time) {
  const want = toMin(time);
  let list = freeSlots(docs, date).sort((a, b) => Math.abs(toMin(a.time) - want) - Math.abs(toMin(b.time) - want));
  for (let i = 1; list.length < 3 && i <= 3; i++) list = list.concat(freeSlots(docs, addDays(date, i)));
  return list.slice(0, 3);
}
function resolve(q) {
  const date = parseDate(q.date);
  const t = parseTime(q.time);
  if (!date) return { error: "I could not understand the date. Please give a day like 'tomorrow' or 2026-12-24." };
  if (!t) return { error: "I could not understand the time. Please give a time like '4 PM'." };
  const time = snap(t);
  if (!TIMES.includes(time)) return { error: `The clinic is open ${WORK_START} to ${WORK_END}.`, date, time };
  return { date, time, docs: candidateDoctors(q) };
}
function check(q) {
  const r = resolve(q);
  if (r.error) return { ok: false, available: false, message: r.error };
  if (isPast(r.date, r.time)) return { ok: true, available: false, message: "That time has already passed.", alternatives: alternatives(r.docs, r.date, r.time) };
  const free = r.docs.find((d) => !bookedAt(d.name, r.date, r.time));
  if (free) return { ok: true, available: true, doctor: free.name, date: r.date, time: r.time, message: `${free.name} is free on ${r.date} at ${r.time}.` };
  const alt = alternatives(r.docs, r.date, r.time);
  return { ok: true, available: false, alternatives: alt, message: alt.length ? `That time is taken. Nearest free: ${alt.map((a) => `${a.doctor} ${a.date} ${a.time}`).join(", ")}.` : "No free slots found nearby." };
}
function book(q, source) {
  // Synchronous check-and-write: nothing else can run in between, so two requests can never take one slot.
  const c = check(q);
  if (!c.available) return { ...c, ok: false, booked: false };
  if (!q.name || !String(q.name).trim()) return { ok: false, available: true, message: "I need the patient's name to book." };
  const code = "CF-" + [...crypto.randomBytes(6)].map((b) => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[b % 31]).join("");
  const b = {
    id: `APT-${String(++state.seq).padStart(4, "0")}`,
    doctor: c.doctor, date: c.date, time: c.time,
    patient: String(q.name).trim().slice(0, 80),
    phone: normPhone(q.phone),
    reason: String(q.reason || "").slice(0, 200),
    source, status: "Confirmed", callCode: code, createdAt: new Date().toISOString(),
  };
  state.bookings.push(b);
  save();
  return { ok: true, booked: true, booking: b, message: `Booked ${b.doctor} on ${b.date} at ${b.time}. Your ID is ${b.id}.` };
}
function normPhone(p) {
  const d = String(p || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : "";
}

/* ---------- Fast2SMS ---------- */
const SMS_URL = env("FAST2SMS_URL", "https://www.fast2sms.com/dev/bulkV2");
// Plain text goes out on FAST2SMS_ROUTE (default "q"). With a DLT Message ID it uses Fast2SMS's "dlt" route,
// which sends the approved template from FAST2SMS_SENDER_ID (India requires this for business SMS).
async function sendSms(phone, message, { dltId = "" } = {}) {
  const key = env("FAST2SMS_API_KEY");
  if (!key) return { sent: false, reason: "SMS is not set up on the server yet (Fast2SMS key is missing)" };
  if (!phone) return { sent: false, reason: "no phone number" };
  const sender = env("FAST2SMS_SENDER_ID");
  if (dltId && !sender) return { sent: false, reason: "FAST2SMS_SENDER_ID is missing (needed with a DLT Message ID)" };
  const body = dltId
    ? { route: "dlt", sender_id: sender, message: dltId, numbers: phone }
    : { route: SMS_ROUTE, message, language: "english", flash: 0, numbers: phone };
  try {
    const r = await fetch(SMS_URL, {
      method: "POST",
      headers: { authorization: key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json().catch(() => ({}));
    return r.ok && j.return !== false ? { sent: true, attempted: true, requestId: j.request_id } : { sent: false, attempted: true, reason: j.message || `HTTP ${r.status}` };
  } catch (e) {
    return { sent: false, attempted: true, reason: String(e.message || e) };
  }
}
function confirmationText(b, origin) {
  const link = origin ? ` Video: ${origin}/#join=${b.callCode}` : "";
  return `CareFlow: ${b.patient}, your appointment with ${b.doctor} is confirmed for ${b.date} at ${b.time}. ID ${b.id}.${link}`;
}
async function bookAndNotify(q, source, origin) {
  const r = book(q, source);
  if (r.booked) {
    r.sms = await sendSms(r.booking.phone, confirmationText(r.booking, origin));
    if (r.sms.attempted) logComm({ channel: "sms", contact: maskPhone(normPhone(r.booking.phone)), address: "", subject: "SMS · Booking confirmation", summary: `Appointment confirmation ${r.booking.id}${r.sms.sent ? "" : " — " + r.sms.reason}`, status: r.sms.sent ? "Accepted" : "Failed", providerRequestId: r.sms.requestId || "" });
  }
  return r;
}

/* ---------- OmniDimension: dashboard starts an outbound AI phone call ---------- */
const OMNI_BASE = () => env("OMNIDIMENSION_BASE_URL", "https://omnidim.io/api/v1");
const dispatchLog = []; // times (ms) of recent dispatches, and per-number last time: protects your call credits
const lastCallTo = new Map();
function toE164(p) {
  const raw = String(p || "").trim();
  if (/^\+\d{10,15}$/.test(raw.replace(/[\s-]/g, ""))) return raw.replace(/[\s-]/g, "");
  const d = normPhone(raw);
  return d ? env("OMNIDIMENSION_COUNTRY_CODE", "+91") + d : "";
}
// Every outbound AI call (the "AI call" button and the Calls & SMS card) goes through here,
// so the same checks run and every attempt is written to the Records page.
async function dispatchCall({ name, phone, reason, doctor, consented, source = "Dashboard", agentEnv = "OMNIDIMENSION_AGENT_ID", extra = {} }) {
  const to = toE164(phone);
  if (!to) return { status: 400, body: { ok: false, message: "Enter a valid phone number (10 digits, or +country code)." } };
  const who = String(name || "Patient").slice(0, 80), why = String(reason || "Appointment call").slice(0, 200);
  const recId = `C-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`; // comes back in the call-end webhook, so the row can be updated
  const record = (status, note, requestId) => logComm({
    id: recId, channel: "call", contact: who, address: maskPhone(to), subject: `AI call · ${source}`,
    summary: note ? `${why} — ${note}` : why, status, providerRequestId: requestId == null ? "" : String(requestId),
  });
  const refuse = (status, message) => { record("Blocked", message); return { status, body: { ok: false, message } }; };
  if (!consented) return refuse(400, "Please confirm the recipient has opted in.");
  if (!isAllowed(phone)) return refuse(403, "This number is not in CALLS_SMS_ALLOWED_NUMBERS.");
  if (!COMMS_ON()) return refuse(503, "Calls are switched off (ENABLE_CALLS_SMS=false).");
  const key = env("OMNIDIMENSION_API_KEY"), agent = Number(env(agentEnv));
  if (!key || !agent) return refuse(503, "AI calls are not set up on the server yet (OmniDimension key or agent ID is missing).");
  const now = Date.now();
  while (dispatchLog.length && now - dispatchLog[0] > 3600e3) dispatchLog.shift();
  if (dispatchLog.length >= 30) return refuse(429, "Too many calls this hour. Try again later.");
  if (now - (lastCallTo.get(to) || 0) < 5e3) return refuse(429, "This number was just called. Wait 5 seconds before calling again.");
  try {
    const r = await fetch(`${OMNI_BASE()}/calls/dispatch`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: agent, to_number: to,
        call_context: { patient_name: String(name || "").slice(0, 80), reason: String(reason || "").slice(0, 200), doctor: String(doctor || ""), clinic: "Willow Creek Clinic", today: nowIST().date, ...extra },
        metadata: { source: "careflow-dashboard", careflow_record: recId },
      }),
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) {
      const message = j.message || j.error || `OmniDimension said HTTP ${r.status}`;
      record("Failed", message);
      return { status: 502, body: { ok: false, message } };
    }
    dispatchLog.push(now); lastCallTo.set(to, now);
    state.calls.push({ at: new Date().toISOString(), data: { dispatched: true, to: maskPhone(to), requestId: j.requestId } });
    state.calls = state.calls.slice(-500);
    record("Requested", "", j.requestId);
    return { status: 200, body: { ok: true, requestId: j.requestId, message: `Calling ${name || "the patient"} now.` } };
  } catch (e) {
    const message = "Could not reach OmniDimension: " + String(e.message || e);
    record("Failed", message);
    return { status: 502, body: { ok: false, message } };
  }
}

/* ---------- reminder calls: a second OmniDimension agent ---------- */
const REMIND_BEFORE = Number(env("REMINDER_MINUTES_BEFORE", "60"));
const istMs = (date, time) => Date.parse(`${date}T${time}:00+05:30`);
function reminderList() {
  const now = Date.now();
  const fromBookings = [...state.bookings, ...(state.requests || [])]
    .filter((b) => b.phone && b.date && b.time && b.status !== "Completed" && istMs(b.date, b.time) > now)
    .map((b) => ({ id: b.id, patient: b.patient, phone: b.phone, doctor: b.doctor || "", date: b.date, time: b.time, callAt: istMs(b.date, b.time) - REMIND_BEFORE * 60000 }));
  return [...fromBookings, ...(state.reminders || [])].map((r) => ({ ...r, result: state.reminded?.[r.id] || "" })).sort((a, b) => a.callAt - b.callAt);
}
async function sendReminder(r) {
  state.reminded = state.reminded || {};
  state.reminded[r.id] = "Calling"; save(); // marked first, so one reminder is never dialled twice
  const out = await dispatchCall({ name: r.patient, phone: r.phone, doctor: r.doctor, reason: "Appointment reminder", consented: true, source: "Reminder",
    agentEnv: "OMNIDIMENSION_REMINDER_AGENT_ID", extra: { appointment_date: r.date || "", appointment_time: r.time || "" } });
  state.reminded[r.id] = out.body.ok ? "Called" : `Failed: ${out.body.message}`; save();
  return out;
}
setInterval(async () => {
  const now = Date.now();
  for (const r of reminderList()) {
    // automatic booking reminders only when switched on; reminders typed in by staff always run
    if (r.result || r.callAt > now || (!r.manual && !state.reminderAuto) || (r.manual && now - r.callAt > 3600e3)) continue;
    await sendReminder(r);
  }
}, 30000).unref();
async function reminderAction(b) {
  if (typeof b.auto === "boolean") { state.reminderAuto = b.auto; save(); return { status: 200, body: { ok: true } }; }
  let r = b.id && reminderList().find((x) => x.id === b.id);
  if (!r) {
    if (!b.consented) return { status: 400, body: { ok: false, message: "Confirm the patient agreed to reminder calls." } };
    if (!toE164(b.phone)) return { status: 400, body: { ok: false, message: "Enter a valid phone number." } };
    const callAt = b.callAt ? Date.parse(`${b.callAt}:00+05:30`) : Date.now();
    r = { id: `REM-${Date.now()}`, manual: true, patient: String(b.patient || "Patient").slice(0, 80), phone: String(b.phone), doctor: String(b.doctor || "").slice(0, 80), date: String(b.date || ""), time: String(b.time || ""), callAt };
    state.reminders = [...(state.reminders || []), r].slice(-200); save();
    if (callAt > Date.now()) return { status: 200, body: { ok: true, message: "Reminder scheduled." } };
  }
  return sendReminder(r);
}

/* ---------- AI chat with failover: gemini -> groq -> nvidia ---------- */
// Each provider has a few model names. The first one your key can use is kept; old or wrong names are skipped automatically.
const MODELS = {
  gemini: ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-flash-latest"],
  groq: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
  nvidia: ["z-ai/glm-5.3-flash", "nvidia/nemotron-3-ultra-550b-a55b"],
};
async function failed(name, r) {
  let body = "";
  try { body = (await r.text()).replace(/\s+/g, " ").slice(0, 140); } catch {}
  const why = { 400: "bad request or key", 401: "key rejected", 403: "key not allowed", 404: "model not found", 410: "model retired", 429: "quota or rate limit" }[r.status];
  const e = new Error(`${name} ${r.status}${why ? " " + why : ""}${body ? ": " + body : ""}`);
  e.status = r.status; e.body = body;
  return e;
}
const PROVIDERS = {
  gemini: {
    key: () => env("GEMINI_API_KEY"),
    async call(messages, system, key, signal, model) {
      const base = env("GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta");
      const r = await fetch(`${base}/models/${model}:generateContent`, {
        method: "POST", signal,
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
        }),
      });
      if (!r.ok) throw await failed("gemini", r);
      const j = await r.json();
      return j.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
    },
  },
  groq: openAiStyle("GROQ", "https://api.groq.com/openai/v1"),
  nvidia: openAiStyle("NVIDIA", "https://integrate.api.nvidia.com/v1"),
};
function openAiStyle(P, defBase) {
  return {
    key: () => env(`${P}_API_KEY`),
    async call(messages, system, key, signal, model) {
      const r = await fetch(`${env(`${P}_BASE_URL`, defBase)}/chat/completions`, {
        method: "POST", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, messages: [{ role: "system", content: system }, ...messages] }),
      });
      if (!r.ok) throw await failed(P.toLowerCase(), r);
      const j = await r.json();
      return j.choices?.[0]?.message?.content || "";
    },
  };
}
// A *_MODEL setting is tried first; if that model is gone, the built-in names are still tried.
const modelsFor = (p) => [...new Set([env(`${p.toUpperCase()}_MODEL`), ...MODELS[p]].filter(Boolean))];
const goodModel = {}; // provider -> model that last worked
function describe(p, e) {
  let m = String(e?.message || e) + (e?.cause?.code ? ` (${e.cause.code})` : "");
  const k = PROVIDERS[p]?.key();
  if (k && k.length > 6) m = m.split(k).join("***"); // never show a key
  return m.startsWith(p) ? m : `${p}: ${m}`;
}
async function tryProvider(p, messages, system) {
  const key = PROVIDERS[p].key();
  const all = modelsFor(p);
  const list = goodModel[p] ? [goodModel[p], ...all.filter((m) => m !== goodModel[p])] : all;
  let last;
  for (const model of list) {
    try {
      const text = await PROVIDERS[p].call(messages, system, key, AbortSignal.timeout(AI_TIMEOUT_MS), model);
      if (!text.trim()) throw new Error("empty answer");
      goodModel[p] = model;
      return text.trim();
    } catch (e) {
      last = e;
      if (!(e.status === 404 || e.status === 410 || (e.status === 400 && /model/i.test(e.body || "")))) break; // only try the next model name when this model name is the problem
    }
  }
  throw last;
}
const cooling = {}; // provider -> time it may be tried normally again
export async function chat(messages, system) {
  const order = env("AI_PROVIDER_ORDER", "gemini,groq,nvidia").split(",").map((s) => s.trim()).filter((p) => PROVIDERS[p] && PROVIDERS[p].key());
  const now = Date.now();
  const ordered = [...order.filter((p) => (cooling[p] || 0) <= now), ...order.filter((p) => (cooling[p] || 0) > now)];
  const errors = [];
  for (const p of ordered) {
    try {
      const text = await tryProvider(p, messages, system);
      delete cooling[p];
      return { provider: p, text };
    } catch (e) {
      cooling[p] = Date.now() + COOLDOWN_MS;
      errors.push(describe(p, e));
    }
  }
  const err = new Error(order.length ? "All AI providers failed" : "No AI key found. Add GEMINI_API_KEY, GROQ_API_KEY or NVIDIA_API_KEY in Render > Environment");
  err.details = errors;
  throw err;
}
// /api/ai/status shows which keys the server can see; /api/ai/status?test=1 sends a tiny test message to each and shows the real error.
let aiTest = { at: 0, data: null };
async function aiStatus(test) {
  if (test && aiTest.data && Date.now() - aiTest.at < 20000) return aiTest.data;
  const providers = await Promise.all(Object.keys(PROVIDERS).map(async (p) => {
    const row = { provider: p, keySet: !!PROVIDERS[p].key() };
    if (test && row.keySet) {
      try { row.reply = (await tryProvider(p, [{ role: "user", content: "Reply with the single word OK." }], "Reply very briefly.")).slice(0, 40); row.ok = true; row.model = goodModel[p]; }
      catch (e) { row.ok = false; row.error = describe(p, e); }
    }
    return row;
  }));
  const data = { order: env("AI_PROVIDER_ORDER", "gemini,groq,nvidia"), providers };
  if (test) aiTest = { at: Date.now(), data };
  return data;
}
const CLINIC_PROMPT = `You are the assistant for Willow Creek Clinic's staff dashboard. Be brief and practical. Help with scheduling, patient messages and clinic questions. Do not diagnose or give medical advice; suggest the patient speak with the doctor. Today (India time) is ${"{DATE}"}.`;

/* ---------- Calls & SMS page (dashboard) ---------- */
const COMMS_ON = () => env("ENABLE_CALLS_SMS", "true").toLowerCase() !== "false";
const OMNI_OK = () => !!(env("OMNIDIMENSION_API_KEY") && Number(env("OMNIDIMENSION_AGENT_ID")));
const SMS_OK = () => !!env("FAST2SMS_API_KEY");
const ALLOWED = () => env("CALLS_SMS_ALLOWED_NUMBERS").split(/[,\s]+/).map(normPhone).filter(Boolean); // optional: leave empty to allow any opted-in number
const isAllowed = (phone) => !ALLOWED().length || ALLOWED().includes(normPhone(phone));
const smsLog = []; const lastSmsTo = new Map(); // protects your SMS credits
function commsStatus() {
  return {
    callsEnabled: OMNI_OK() && COMMS_ON(), smsEnabled: SMS_OK() && COMMS_ON(), allowlistConfigured: ALLOWED().length > 0,
    omnidimension: { configured: OMNI_OK(), enabled: OMNI_OK() && COMMS_ON() }, fast2sms: { configured: SMS_OK(), enabled: SMS_OK() && COMMS_ON() },
    thanksSms: { enabled: THANKS_ON() && SMS_OK() && COMMS_ON() && !!WEBHOOK_SECRET, text: thanksText(), route: env("THANKS_SMS_DLT_MESSAGE_ID") ? "dlt" : SMS_ROUTE, statuses: thanksStatuses(), webhookSecretSet: !!WEBHOOK_SECRET },
  };
}
async function commsCall(b) {
  const r = await dispatchCall({ name: b.patientName || "Patient", phone: b.recipient, reason: "Appointment reminder", consented: !!(b.consented && b.confirmed), source: "Calls & SMS" });
  return r.body.ok ? { status: 200, body: { status: "accepted", requestId: r.body.requestId } } : { status: r.status, body: { error: r.body.message } };
}
async function commsSms(b) {
  const phone = normPhone(b.recipient), text = String(b.message || "").trim().slice(0, 160);
  if (!phone) return { status: 400, body: { error: "Enter a valid 10-digit Indian mobile number." } };
  if (!text) return { status: 400, body: { error: "Type a message first." } };
  const record = (status, note, requestId) => logComm({ channel: "sms", contact: maskPhone(phone), address: "", subject: "SMS · Calls & SMS", summary: note ? `${text} — ${note}` : text, status, providerRequestId: requestId == null ? "" : String(requestId) });
  const refuse = (status, error) => { record("Blocked", error); return { status, body: { error } }; };
  if (!b.consented || !b.confirmed) return refuse(400, "Please confirm the recipient has opted in.");
  if (!isAllowed(phone)) return refuse(403, "This number is not in CALLS_SMS_ALLOWED_NUMBERS.");
  if (!COMMS_ON()) return refuse(503, "SMS is switched off (ENABLE_CALLS_SMS=false).");
  if (!env("FAST2SMS_API_KEY")) return refuse(503, "SMS is not set up on the server yet (Fast2SMS key is missing).");
  const now = Date.now();
  while (smsLog.length && now - smsLog[0] > 3600e3) smsLog.shift();
  if (smsLog.length >= 30) return refuse(429, "Too many SMS this hour. Try again later.");
  if (now - (lastSmsTo.get(phone) || 0) < 30e3) return refuse(429, "An SMS was just sent to this number. Wait 30 seconds.");
  const r = await sendSms(phone, text);
  if (!r.sent) { record("Failed", r.reason); return { status: 502, body: { error: `SMS was not sent: ${r.reason}` } }; }
  smsLog.push(now); lastSmsTo.set(phone, now);
  record("Accepted", "", r.requestId);
  return { status: 200, body: { status: "accepted", requestId: r.requestId } };
}

/* ---------- thank-you SMS when a call ends (OmniDimension post-call webhook) ---------- */
// This is the default message. Change it with THANKS_SMS_TEXT. It has no blanks to fill, so the same
// words can be registered once as a DLT template. Keep it to 160 characters (one SMS) and free of medical details.
const DEFAULT_THANKS = "Thank you for reaching out to CareFlow. We hope your call helped. To book or change an appointment, call us any time. - Willow Creek Clinic";
const THANKS_ON = () => env("AUTO_THANKS_SMS", "true").toLowerCase() !== "false";
const thanksText = () => (env("THANKS_SMS_TEXT") || DEFAULT_THANKS).slice(0, 160);
const thanksStatuses = () => (env("THANKS_SMS_STATUSES") || "completed").toLowerCase().split(/[,\s|]+/).filter(Boolean);
const lastThanksTo = new Map();
const indianMobile = (p) => { const d = String(p || "").replace(/\D/g, ""), t = d.length === 12 && d.startsWith("91") ? d.slice(2) : d; return /^[6-9]\d{9}$/.test(t) ? t : ""; };
const CALL_LABEL = { completed: "Completed", "no-answer": "No answer", busy: "Busy", failed: "Failed", voicemail_detected: "Voicemail", canceled: "Canceled", cancelled: "Canceled" };

async function sendThanks({ dir, status, number }) {
  if (!THANKS_ON()) return "off (AUTO_THANKS_SMS=false)";
  if (!thanksStatuses().includes(status)) return `skipped: call status was "${status || "unknown"}"`;
  if (dir !== "inbound" && dir !== "outbound") return "skipped: call direction unknown";
  const phone = indianMobile(number);
  if (!phone) return "skipped: not an Indian mobile number";
  const text = thanksText(), dltId = env("THANKS_SMS_DLT_MESSAGE_ID");
  const record = (st, note, requestId) => logComm({ channel: "sms", contact: maskPhone(phone), address: "", subject: `Thank-you SMS · after ${dir} call`, summary: note ? `${text} — ${note}` : text, status: st, providerRequestId: requestId == null ? "" : String(requestId) });
  const block = (note) => { record("Blocked", note); return `blocked: ${note}`; };
  if (!isAllowed(phone)) return block("number is not in CALLS_SMS_ALLOWED_NUMBERS");
  if (!COMMS_ON()) return block("calls and SMS are switched off (ENABLE_CALLS_SMS=false)");
  if (!env("FAST2SMS_API_KEY")) return block("Fast2SMS key is missing");
  const now = Date.now();
  while (smsLog.length && now - smsLog[0] > 3600e3) smsLog.shift();
  if (smsLog.length >= 30) return block("hourly SMS limit reached");
  if (now - (lastThanksTo.get(phone) || 0) < 600e3) return block("this number was already thanked in the last 10 minutes");
  const r = await sendSms(phone, text, { dltId });
  if (!r.sent) { record("Failed", r.reason); return `failed: ${r.reason}`; }
  smsLog.push(now); lastThanksTo.set(phone, now);
  record("Accepted", "", r.requestId);
  return "sent";
}

// Books the appointment the agent collected on the call (OmniDimension "extracted variables").
async function bookFromCall(b, phone) {
  const v = b.call_report?.extracted_variables || b.extracted_variables || {};
  const pick = (...keys) => { for (const k of keys) { const x = String(v[k] ?? "").trim(); if (x && !/^(not provided|none|null|n\/a|unknown)$/i.test(x)) return x; } return ""; };
  const q = { name: pick("patient_name", "patient", "name"), reason: pick("appointment", "reason"), doctor: pick("doctor"), date: pick("date"), time: pick("time"), phone };
  if (!q.date && !q.time) return "no appointment in this call";
  const note = (status, text) => logComm({ channel: "call", contact: q.name || "Caller", address: phone ? maskPhone(normPhone(phone)) : "", subject: "Booking from call", summary: text, status, providerRequestId: "" });
  if (!q.name || !q.date || !q.time) { note("Failed", "Not booked: name, date or time is missing"); return "not booked: name, date or time is missing"; }
  const date = parseDate(q.date), t = parseTime(q.time);
  const same = date && t && state.bookings.find((x) => x.date === date && x.time === snap(t) && x.patient.toLowerCase() === q.name.toLowerCase());
  if (same) return `already booked as ${same.id}`;
  const r = await bookAndNotify(q, "phone", env("PUBLIC_URL") || env("RENDER_EXTERNAL_URL"));
  note(r.booked ? "Booked" : "Failed", r.message);
  return r.message;
}

// Called for every call-end message. Retries from OmniDimension carry the same call_id and are ignored.
async function onCallEnded(b) {
  if (!b || typeof b !== "object") return { handled: false };
  if (b.event && b.event !== "call.ended") return { handled: false, skipped: "not a call-end message" };
  const callId = b.call_id == null ? "" : String(b.call_id);
  state.ended = state.ended || [];
  if (callId) {
    if (state.ended.includes(callId)) return { handled: true, skipped: "already processed" };
    state.ended.push(callId); state.ended = state.ended.slice(-500);
  }
  const meta = b.metadata && typeof b.metadata === "object" ? b.metadata : {};
  const dir = String(b.call_direction || (meta.careflow_record ? "outbound" : "")).toLowerCase();
  const status = String(b.call_status || "").toLowerCase();
  const secs = Math.round(Number(b.call_duration ?? b.connected_seconds) || 0);
  // the Records row for a call started from the dashboard moves on from "Requested" to how the call ended
  const row = meta.careflow_record ? state.comms.find((c) => c.id === meta.careflow_record) : null;
  const label = (CALL_LABEL[status] || status || "Ended") + (secs ? ` · ${secs}s` : "");
  const summary = String(b.call_report?.summary || "").slice(0, 300);
  const who = b.phone_number || (dir === "inbound" ? b.from_number : b.to_number);
  if (row) { row.status = label; row.endedAt = new Date().toISOString(); if (summary) row.summary += ` — ${summary}`; }
  else logComm({ channel: "call", direction: dir || "unknown", contact: who ? maskPhone(who) : "Caller", address: "", subject: `${dir === "inbound" ? "Incoming" : "AI"} call`, summary: summary || "Call ended", status: label });
  // only what the app needs is kept: no transcript, no full phone numbers
  state.calls.push({ at: new Date().toISOString(), data: { event: "call.ended", callId, direction: dir, status, seconds: secs, from: b.from_number ? maskPhone(b.from_number) : "", to: b.to_number ? maskPhone(b.to_number) : "" } });
  state.calls = state.calls.slice(-500);
  save();
  // phone_number is the customer in OmniDimension's payload; the other two are fallbacks
  const number = b.phone_number || (dir === "inbound" ? b.from_number : b.to_number);
  const booking = status === "completed" ? await bookFromCall(b, number) : "skipped: call not completed";
  const thanks = await sendThanks({ dir, status, number });
  return { handled: true, recordUpdated: !!row, booking, thanks };
}
// The dashboard also asks about local WhatsApp/Gmail browser tools. They cannot run on a web server, so they simply report "off".
const OFF_CHANNEL = { unreadCount: null, eligibleCount: null, lastCheck: null, profileOpen: false, lastError: null };
const LOCAL_ONLY = {
  integrations: { outboundEnabled: false, autoRepliesEnabled: false, autoReplyAllowlistConfigured: false, model: "cloud AI", whatsapp: { profileExists: false }, gmail: { profileExists: false } },
  autoReply: { enabled: false, running: false, polling: false, replied: 0, allUnreadEnabled: false, pollIntervalMs: 30000, lastCheck: null, lastError: null, channels: { whatsapp: OFF_CHANNEL, gmail: OFF_CHANNEL } },
};

/* ---------- WhatsApp auto-reply agent (runs on an Instabox machine; this switch wakes it) ---------- */
const WA_AGENT_NUMBER = (env("WHATSAPP_AGENT_NUMBER", "919003325936")).replace(/\D/g, "");
const INSTABOX_URL = env("INSTABOX_API_URL", "https://api.instabox.sh").replace(/\/$/, "");
const instaboxOn = () => !!(env("INSTABOX_API_KEY") && env("INSTABOX_MACHINE_ID"));
async function instabox(action, method = "POST") {
  const r = await fetch(`${INSTABOX_URL}/v1/machines/${encodeURIComponent(env("INSTABOX_MACHINE_ID"))}${action}`, {
    method, signal: AbortSignal.timeout(20000),
    headers: { "X-API-Key": env("INSTABOX_API_KEY"), "Idempotency-Key": crypto.randomUUID(), "Content-Type": "application/json" },
    body: method === "POST" ? "{}" : undefined,
  });
  let body = null; try { body = await r.json(); } catch {}
  return { ok: r.ok, status: r.status, body };
}
const machineState = (b) => String(b?.state || b?.status || b?.machine?.state || "").toLowerCase();
async function waAgentStatus() {
  const out = { enabled: state.waAgent?.enabled ?? true, number: WA_AGENT_NUMBER, link: `https://wa.me/${WA_AGENT_NUMBER}`,
    instaboxConfigured: instaboxOn(), machine: instaboxOn() ? "unknown" : "not-configured", enabledAt: state.waAgent?.enabledAt || null };
  if (instaboxOn()) {
    try { const r = await instabox("", "GET"); out.machine = r.ok ? (machineState(r.body) || "unknown") : `error-${r.status}`; }
    catch { out.machine = "unreachable"; }
  }
  return out;
}
async function waAgentEnable() {
  state.waAgent = { enabled: true, enabledAt: new Date().toISOString() }; save(); // saved first: the machine's auto.js reads this flag
  if (!instaboxOn()) return { status: 200, body: { ...(await waAgentStatus()), message: "Auto-reply is on, but INSTABOX_API_KEY and INSTABOX_MACHINE_ID are not set, so the machine was not woken." } };
  let r;
  try {
    const cur = await instabox("", "GET");
    const st = machineState(cur.body);
    if (cur.ok && st === "running") return { status: 200, body: { ...(await waAgentStatus()), message: "Auto-reply is on. The Instabox machine is already running." } };
    r = await instabox("/resume");
    if (!r.ok && [404, 405, 409].includes(r.status)) r = await instabox("/start"); // fully stopped machines are started rather than resumed
  } catch (e) {
    return { status: 502, body: { ...(await waAgentStatus()), error: `Auto-reply is on, but Instabox could not be reached: ${e.message}` } };
  }
  if (!r.ok) return { status: 502, body: { ...(await waAgentStatus()), error: `Auto-reply is on, but Instabox refused the wake-up (HTTP ${r.status}${r.status === 401 || r.status === 403 ? ": check INSTABOX_API_KEY" : ""}).` } };
  return { status: 200, body: { ...(await waAgentStatus()), message: "Auto-reply is on. Waking the Instabox machine; it can take a few seconds." } };
}
function waAgentDisable() {
  state.waAgent = { enabled: false, disabledAt: new Date().toISOString() }; save();
  return { status: 200, body: { enabled: false, number: WA_AGENT_NUMBER, link: `https://wa.me/${WA_AGENT_NUMBER}`, message: "Auto-reply is off. The agent stops replying; the machine pauses itself when idle." } };
}

/* ---------- appointment rows sent by the WhatsApp agent (auto.js) when it could not book a slot itself ---------- */
function addRequest(b) {
  const clip = (v, n) => String(v || "").trim().slice(0, n);
  const patient = clip(b.patient, 80); if (!patient) return { status: 400, body: { error: "patient is required" } };
  const status = ["Confirmed", "Pending", "Completed"].includes(b.status) ? b.status : "Pending";
  const r = { id: "", patient, reason: clip(b.appointment || b.reason, 200), date: /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || "")) ? b.date : "",
    time: /^\d{2}:\d{2}$/.test(String(b.time || "")) ? b.time : "", doctor: clip(b.doctor, 80), phone: normPhone(b.phone), status, source: "whatsapp", createdAt: new Date().toISOString() };
  const dup = (state.requests || []).find((x) => x.patient === r.patient && x.reason === r.reason && x.date === r.date && x.time === r.time && Date.now() - Date.parse(x.createdAt) < 600000);
  if (dup) return { status: 200, body: { ok: true, id: dup.id, duplicate: true } };
  r.id = `REQ-${String(++state.seq).padStart(4, "0")}`;
  state.requests = [...(state.requests || []), r].slice(-500); save();
  return { status: 200, body: { ok: true, id: r.id } };
}
const requestRow = (r) => ({ id: r.id, doctor: r.doctor || "To be assigned", date: r.date || nowIST().date, time: r.time, patient: r.patient, phone: r.phone, reason: r.reason || "Appointment request", source: r.source, status: r.status, createdAt: r.createdAt });

/* ---------- WhatsApp: message -> AI extracts details -> same booking code ---------- */
async function whatsappMessage({ from, name, text }, origin) {
  const today = nowIST().date;
  let info = {};
  try {
    const r = await chat(
      [{ role: "user", content: String(text).slice(0, 1000) }],
      `Today in India is ${today}. Read the patient's message and reply with ONLY JSON: {"intent":"book"|"check"|"other","date":"YYYY-MM-DD or today/tomorrow","time":"e.g. 4 PM","reason":"short","name":"patient name or empty"}.`
    );
    info = JSON.parse(r.text.replace(/```json|```/g, "").trim());
  } catch {
    return { reply: "Sorry, I could not process that right now. Please try again in a few minutes." };
  }
  if (info.intent !== "book" && info.intent !== "check") return { reply: "Hello! To book, tell me the day, time and what the visit is for, for example: 'Heart check-up tomorrow at 4 PM'." };
  if (!info.date || !info.time) return { reply: "Which day and time would you like?" };
  const q = { date: info.date, time: info.time, reason: info.reason, name: name || info.name, phone: from };
  if (info.intent === "check") return { reply: check(q).message };
  if (!q.name) return { reply: "Sure. What is the patient's name?" };
  const r = await bookAndNotify(q, "whatsapp", origin);
  logComm({ channel: "whatsapp", direction: "inbound", contact: String(q.name).slice(0, 80), address: from ? maskPhone(from) : "", subject: "WhatsApp booking", summary: r.message, status: r.booked ? "Booked" : "Failed" });
  return { reply: r.message, booking: r.booking };
}

/* ---------- webhook secret (phone and WhatsApp routes) ---------- */
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function isHook(req, url) {
  const s = req.headers["x-webhook-secret"] || (url && url.searchParams.get("secret")) || ""; // the URL form is for OmniDimension, which only lets you set a URL
  return !!(WEBHOOK_SECRET && s && safeEq(s, WEBHOOK_SECRET));
}
const originOf = (req) => `${req.headers["x-forwarded-proto"] || "http"}://${req.headers.host}`;

/* ---------- live video rooms: the server only relays setup messages; audio and video go browser to browser ---------- */
const ROOM_RE = /^CF-[A-Z0-9]{6,12}$/;
const MAX_PEERS = 4;
const rooms = new Map(); // code -> Map(peerId -> { name, res, queue })
function rtcPush(peer, event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  if (peer.res) peer.res.write(msg); else peer.queue.push(msg);
}
function rtcRemove(room, id) {
  const r = rooms.get(room);
  if (!r || !r.has(id)) return;
  const p = r.get(id);
  clearTimeout(p.timer);
  r.delete(id);
  try { p.res?.end(); } catch {}
  for (const o of r.values()) rtcPush(o, "peer-left", { id });
  if (!r.size) rooms.delete(room);
}
function iceServers() {
  const list = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];
  const turn = env("TURN_URL");
  if (turn) {
    let username = env("TURN_USERNAME"), credential = env("TURN_CREDENTIAL");
    // coturn "use-auth-secret" mode: short-lived login made from a shared secret (valid 6 hours)
    if (env("TURN_SECRET")) {
      username = `${Math.floor(Date.now() / 1000) + 6 * 3600}:careflow`;
      credential = crypto.createHmac("sha1", env("TURN_SECRET")).update(username).digest("base64");
    }
    list.push({ urls: turn.split(",").map((u) => u.trim()).filter(Boolean), username, credential });
  }
  return list;
}

/* ---------- HTTP ---------- */
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}
function readBody(req, limit = 100_000) {
  return new Promise((ok, no) => {
    let s = "";
    req.on("data", (c) => { s += c; if (s.length > limit) { no(new Error("too big")); req.destroy(); } });
    req.on("end", () => { try { ok(s ? JSON.parse(s) : {}); } catch { no(new Error("bad json")); } });
  });
}
const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (req.method === "GET" && !p.startsWith("/api/")) {
      const file = path.normalize(path.join(__dir, "public", p === "/" ? "index.html" : p));
      if (!file.startsWith(path.join(__dir, "public") + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, "Not found", "text/plain");
      return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || "application/octet-stream");
    }
    if (p === "/api/health") return send(res, 200, { ok: true });

    const hook = isHook(req);

    if (p === "/api/rtc/events" && req.method === "GET") {
      const room = url.searchParams.get("room") || "", id = url.searchParams.get("peer") || "";
      const peer = rooms.get(room)?.get(id);
      if (!peer) return send(res, 404, { error: "Join the room first" });
      clearTimeout(peer.timer);
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      res.write(": connected\n\n");
      peer.res = res;
      for (const m of peer.queue.splice(0)) res.write(m);
      const beat = setInterval(() => res.write(": ping\n\n"), 20000);
      req.on("close", () => {
        clearInterval(beat);
        if (peer.res !== res || rooms.get(room)?.get(id) !== peer) return; // replaced by a newer connection, or already removed
        peer.res = null;
        peer.timer = setTimeout(() => rtcRemove(room, id), 20000); // grace period: the browser reconnects by itself
      });
      return;
    }
    if (p === "/api/rtc/join" && req.method === "POST") {
      const b = await readBody(req);
      const room = String(b.room || "").toUpperCase();
      if (!ROOM_RE.test(room)) return send(res, 400, { error: "That room code does not look right." });
      if (!rooms.has(room) && rooms.size >= 200) return send(res, 503, { error: "Too many rooms right now." });
      const r = rooms.get(room) || new Map();
      if (r.size >= MAX_PEERS) return send(res, 409, { error: `This room is full (${MAX_PEERS} people).` });
      const id = crypto.randomBytes(6).toString("hex");
      const name = String(b.name || "Guest").slice(0, 40);
      const peers = [...r].map(([pid, v]) => ({ id: pid, name: v.name }));
      const me = { name, res: null, queue: [], timer: setTimeout(() => rtcRemove(room, id), 30000) };
      for (const o of r.values()) rtcPush(o, "peer-joined", { id, name });
      r.set(id, me);
      rooms.set(room, r);
      return send(res, 200, { peer: id, peers, iceServers: iceServers() });
    }
    if (p === "/api/rtc/signal" && req.method === "POST") {
      const b = await readBody(req);
      const r = rooms.get(String(b.room || ""));
      if (!r || !r.has(b.peer) || !r.has(b.to)) return send(res, 404, { error: "Not in that room" });
      rtcPush(r.get(b.to), "signal", { from: b.peer, data: b.data });
      return send(res, 200, { ok: true });
    }
    if (p === "/api/rtc/leave" && req.method === "POST") {
      const b = await readBody(req);
      rtcRemove(String(b.room || ""), String(b.peer || ""));
      return send(res, 200, { ok: true });
    }
    if (p === "/api/config" && req.method === "GET") return send(res, 200, { doctors: DOCTORS, times: TIMES, publicUrl: originOf(req), today: nowIST().date });
    if (p === "/api/slots" && req.method === "GET") {
      const date = parseDate(url.searchParams.get("date")) || nowIST().date;
      return send(res, 200, {
        date, doctors: DOCTORS, times: TIMES,
        past: TIMES.filter((t) => isPast(date, t)),
        bookings: state.bookings.filter((b) => b.date === date),
      });
    }
    if (p === "/api/slots/check" && req.method === "POST") return send(res, 200, check(await readBody(req)));
    if (p === "/api/slots/book" && req.method === "POST") {
      const b = await readBody(req);
      const src = ["phone", "whatsapp", "staff"].includes(b.source) ? b.source : hook ? "phone" : "staff";
      const r = await bookAndNotify(b, src, originOf(req));
      return send(res, r.ok ? 200 : 409, r);
    }
    if (p === "/api/calls/trigger" && req.method === "POST") {
      const b = await readBody(req);
      const r = await dispatchCall({ ...b, consented: !!b.consented, source: "AI call button" });
      return send(res, r.status, r.body);
    }
    if (p === "/api/omni/webhook" && req.method === "POST") {
      if (!hook && !isHook(req, url)) return send(res, 401, { error: "Not allowed" });
      const r = await onCallEnded(await readBody(req, 2_000_000)); // call reports with transcripts can be long
      return send(res, 200, { ok: true, ...r });
    }
    if (p === "/api/appointments/ingest" && req.method === "POST") {
      if (!hook && !isHook(req, url)) return send(res, 401, { error: "Not allowed" });
      const r = addRequest(await readBody(req)); return send(res, r.status, r.body);
    }
    if (p === "/api/whatsapp/message" && req.method === "POST") {
      if (!hook) return send(res, 401, { error: "Not allowed" });
      return send(res, 200, await whatsappMessage(await readBody(req), originOf(req)));
    }

    if (p === "/api/ai/status" && req.method === "GET") return send(res, 200, await aiStatus(url.searchParams.get("test") === "1"));
    if (p === "/api/communications/status" && req.method === "GET") return send(res, 200, commsStatus());
    if (p === "/api/communications/call" && req.method === "POST") { const r = await commsCall(await readBody(req)); return send(res, r.status, r.body); }
    if (p === "/api/communications/sms" && req.method === "POST") { const r = await commsSms(await readBody(req)); return send(res, r.status, r.body); }
    if (p === "/api/communications/records" && req.method === "GET") return send(res, 200, { records: [...state.comms].reverse() });
    if (p === "/api/communications/collect" && req.method === "POST") return send(res, 501, { error: "Inbox sync needs a local browser, so it is not available on the web server." });
    if (p === "/api/reminders" && req.method === "GET") return send(res, 200, { auto: !!state.reminderAuto, before: REMIND_BEFORE, ready: !!(env("OMNIDIMENSION_API_KEY") && env("OMNIDIMENSION_REMINDER_AGENT_ID")), items: reminderList() });
    if (p === "/api/reminders" && req.method === "POST") { const r = await reminderAction(await readBody(req)); return send(res, r.status, r.body); }
    if (p === "/api/activity" && req.method === "GET") {
      const items = [
        ...state.bookings.map((b) => ({ at: b.createdAt, title: "Appointment booked", detail: `${b.patient} · ${b.doctor} · ${b.date} ${b.time} · ${b.source}`, status: b.status })),
        ...(state.requests || []).map((r) => ({ at: r.createdAt, title: "Appointment request", detail: `${r.patient} · ${r.reason} · ${r.source}`, status: r.status })),
        ...state.comms.map((c) => ({ at: c.recordedAt, title: c.subject, detail: c.contact, status: c.status })),
      ].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 100);
      return send(res, 200, { items });
    }
    if (p === "/api/wa-agent/status" && req.method === "GET") return send(res, 200, await waAgentStatus());
    if (p === "/api/wa-agent/enable" && req.method === "POST") { const r = await waAgentEnable(); return send(res, r.status, r.body); }
    if (p === "/api/wa-agent/disable" && req.method === "POST") { const r = waAgentDisable(); return send(res, r.status, r.body); }
    if (p === "/api/integrations/status" && req.method === "GET") return send(res, 200, LOCAL_ONLY.integrations);
    if (p === "/api/auto-reply-status" && req.method === "GET") return send(res, 200, LOCAL_ONLY.autoReply);
    if (p === "/api/chat" && req.method === "POST") {
      const b = await readBody(req);
      const msgs = (Array.isArray(b.messages) ? b.messages : []).slice(-20).map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content || "").slice(0, 4000) }));
      if (!msgs.length || msgs[msgs.length - 1].role !== "user") return send(res, 400, { error: "Send a user message" });
      try {
        return send(res, 200, await chat(msgs, CLINIC_PROMPT.replace("{DATE}", nowIST().date)));
      } catch (e) {
        return send(res, 503, { error: e.details?.length ? `${e.message}. ${e.details.join(" | ")}` : e.message, details: e.details });
      }
    }
    if (p === "/api/bookings" && req.method === "GET") {
      if (url.searchParams.get("all") === "1") { // the Appointments page: every booking, in clinic order, with its video room
        return send(res, 200, { bookings: [...state.bookings, ...(state.requests || []).map(requestRow)].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)) });
      }
      const list = [...state.bookings].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 30);
      return send(res, 200, { bookings: list.map(({ callCode, ...b }) => b), now: Date.now() });
    }
    if (p === "/api/bookings.csv" && req.method === "GET") {
      const rows = [["id", "date", "time", "doctor", "patient", "phone", "reason", "source"]].concat(
        [...state.bookings].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).map((b) => [b.id, b.date, b.time, b.doctor, b.patient, b.phone, b.reason, b.source])
      );
      return send(res, 200, rows.map((r) => r.map(csvCell).join(",")).join("\n"), "text/csv");
    }
    const del = p.match(/^\/api\/bookings\/(APT-\d+)$/);
    if (del && req.method === "DELETE") {
      const i = state.bookings.findIndex((b) => b.id === del[1]);
      if (i < 0) return send(res, 404, { error: "Not found" });
      state.bookings.splice(i, 1);
      save();
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: "Not found" });
  } catch (e) {
    return send(res, 400, { error: e.message || "Bad request" });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => {
    console.log(`CareFlow running on port ${PORT}`);
    if (instaboxOn() && state.waAgent?.enabled !== false) waAgentEnable().then((r) => console.log(r.body.message || r.body.error)).catch((e) => console.log("InstaBox wake failed:", e.message));
    if (!WEBHOOK_SECRET) console.log("Note: OMNIDIMENSION_WEBHOOK_SECRET is not set, so phone and WhatsApp booking routes are off.");
  });
}
