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
const env = (k, d = "") => (process.env[k] ?? d).trim();

const PORT = Number(env("PORT", "3001"));
const WEBHOOK_SECRET = env("OMNIDIMENSION_WEBHOOK_SECRET");
const DATA_DIR = path.join(__dir, "data");
const WORK_START = env("WORK_START", "09:00");
const WORK_END = env("WORK_END", "18:00");
const SLOT_MIN = Number(env("SLOT_MINUTES", "30"));
const AI_TIMEOUT_MS = Number(env("AI_TIMEOUT_MS", "8000"));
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
let state = { seq: 0, bookings: [], calls: [] };
if (fs.existsSync(STATE_FILE)) state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) };
function save() {
  const tmp = STATE_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}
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
    source, callCode: code, createdAt: new Date().toISOString(),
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
async function sendSms(phone, message) {
  const key = env("FAST2SMS_API_KEY");
  if (!key) return { sent: false, reason: "FAST2SMS_API_KEY not set" };
  if (!phone) return { sent: false, reason: "no phone number" };
  try {
    const r = await fetch(SMS_URL, {
      method: "POST",
      headers: { authorization: key, "Content-Type": "application/json" },
      body: JSON.stringify({ route: SMS_ROUTE, message, language: "english", flash: 0, numbers: phone }),
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json().catch(() => ({}));
    return r.ok && j.return !== false ? { sent: true } : { sent: false, reason: j.message || `HTTP ${r.status}` };
  } catch (e) {
    return { sent: false, reason: String(e.message || e) };
  }
}
function confirmationText(b, origin) {
  const link = origin ? ` Video: ${origin}/#join=${b.callCode}` : "";
  return `CareFlow: ${b.patient}, your appointment with ${b.doctor} is confirmed for ${b.date} at ${b.time}. ID ${b.id}.${link}`;
}
async function bookAndNotify(q, source, origin) {
  const r = book(q, source);
  if (r.booked) r.sms = await sendSms(r.booking.phone, confirmationText(r.booking, origin));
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
async function dispatchCall({ name, phone, reason, doctor }) {
  const key = env("OMNIDIMENSION_API_KEY"), agent = Number(env("OMNIDIMENSION_AGENT_ID"));
  if (!key || !agent) return { status: 503, body: { ok: false, message: "Set OMNIDIMENSION_API_KEY and OMNIDIMENSION_AGENT_ID to start AI calls." } };
  const to = toE164(phone);
  if (!to) return { status: 400, body: { ok: false, message: "Enter a valid phone number (10 digits, or +country code)." } };
  const now = Date.now();
  while (dispatchLog.length && now - dispatchLog[0] > 3600e3) dispatchLog.shift();
  if (dispatchLog.length >= 30) return { status: 429, body: { ok: false, message: "Too many calls this hour. Try again later." } };
  if (now - (lastCallTo.get(to) || 0) < 120e3) return { status: 429, body: { ok: false, message: "This number was just called. Wait 2 minutes before calling again." } };
  try {
    const r = await fetch(`${OMNI_BASE()}/calls/dispatch`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        agent_id: agent, to_number: to,
        call_context: { patient_name: String(name || "").slice(0, 80), reason: String(reason || "").slice(0, 200), doctor: String(doctor || ""), clinic: "Willow Creek Clinic", today: nowIST().date },
        metadata: { source: "careflow-dashboard" },
      }),
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) return { status: 502, body: { ok: false, message: j.message || j.error || `OmniDimension said HTTP ${r.status}` } };
    dispatchLog.push(now); lastCallTo.set(to, now);
    state.calls.push({ at: new Date().toISOString(), data: { dispatched: true, to: to.slice(0, -4).replace(/\d/g, "x") + to.slice(-4), requestId: j.requestId } });
    state.calls = state.calls.slice(-500); save();
    return { status: 200, body: { ok: true, requestId: j.requestId, message: `Calling ${name || "the patient"} now.` } };
  } catch (e) {
    return { status: 502, body: { ok: false, message: "Could not reach OmniDimension: " + String(e.message || e) } };
  }
}

/* ---------- AI chat with failover: gemini -> groq -> nvidia ---------- */
const PROVIDERS = {
  gemini: {
    key: () => env("GEMINI_API_KEY"),
    async call(messages, system, key, signal) {
      const base = env("GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta");
      const model = env("GEMINI_MODEL", "gemini-2.0-flash");
      const r = await fetch(`${base}/models/${model}:generateContent`, {
        method: "POST", signal,
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
        }),
      });
      if (!r.ok) throw new Error(`gemini HTTP ${r.status}`);
      const j = await r.json();
      return j.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") || "";
    },
  },
  groq: openAiStyle("GROQ", "https://api.groq.com/openai/v1", "llama-3.3-70b-versatile"),
  nvidia: openAiStyle("NVIDIA", "https://integrate.api.nvidia.com/v1", "meta/llama-3.1-70b-instruct"),
};
function openAiStyle(P, defBase, defModel) {
  return {
    key: () => env(`${P}_API_KEY`),
    async call(messages, system, key, signal) {
      const r = await fetch(`${env(`${P}_BASE_URL`, defBase)}/chat/completions`, {
        method: "POST", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: env(`${P}_MODEL`, defModel), messages: [{ role: "system", content: system }, ...messages] }),
      });
      if (!r.ok) throw new Error(`${P.toLowerCase()} HTTP ${r.status}`);
      const j = await r.json();
      return j.choices?.[0]?.message?.content || "";
    },
  };
}
const cooling = {}; // provider -> time it may be tried normally again
export async function chat(messages, system) {
  const order = env("AI_PROVIDER_ORDER", "gemini,groq,nvidia").split(",").map((s) => s.trim()).filter((p) => PROVIDERS[p] && PROVIDERS[p].key());
  const now = Date.now();
  const ordered = [...order.filter((p) => (cooling[p] || 0) <= now), ...order.filter((p) => (cooling[p] || 0) > now)];
  const errors = [];
  for (const p of ordered) {
    try {
      const text = await PROVIDERS[p].call(messages, system, PROVIDERS[p].key(), AbortSignal.timeout(AI_TIMEOUT_MS));
      if (!text.trim()) throw new Error("empty answer");
      delete cooling[p];
      return { provider: p, text: text.trim() };
    } catch (e) {
      cooling[p] = Date.now() + COOLDOWN_MS;
      errors.push(`${p}: ${e.message || e}`);
    }
  }
  const err = new Error(order.length ? "All AI providers failed" : "No AI keys are set");
  err.details = errors;
  throw err;
}
const CLINIC_PROMPT = `You are the assistant for Willow Creek Clinic's staff dashboard. Be brief and practical. Help with scheduling, patient messages and clinic questions. Do not diagnose or give medical advice; suggest the patient speak with the doctor. Today (India time) is ${"{DATE}"}.`;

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
  return { reply: r.message, booking: r.booking };
}

/* ---------- webhook secret (phone and WhatsApp routes) ---------- */
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function isHook(req) {
  const s = req.headers["x-webhook-secret"];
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
function readBody(req) {
  return new Promise((ok, no) => {
    let s = "";
    req.on("data", (c) => { s += c; if (s.length > 100_000) { no(new Error("too big")); req.destroy(); } });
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
      const r = await dispatchCall(await readBody(req));
      return send(res, r.status, r.body);
    }
    if (p === "/api/omni/webhook" && req.method === "POST") {
      if (!hook) return send(res, 401, { error: "Not allowed" });
      state.calls.push({ at: new Date().toISOString(), data: await readBody(req) });
      state.calls = state.calls.slice(-500);
      save();
      return send(res, 200, { ok: true });
    }
    if (p === "/api/whatsapp/message" && req.method === "POST") {
      if (!hook) return send(res, 401, { error: "Not allowed" });
      return send(res, 200, await whatsappMessage(await readBody(req), originOf(req)));
    }

    if (p === "/api/chat" && req.method === "POST") {
      const b = await readBody(req);
      const msgs = (Array.isArray(b.messages) ? b.messages : []).slice(-20).map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content || "").slice(0, 4000) }));
      if (!msgs.length || msgs[msgs.length - 1].role !== "user") return send(res, 400, { error: "Send a user message" });
      try {
        return send(res, 200, await chat(msgs, CLINIC_PROMPT.replace("{DATE}", nowIST().date)));
      } catch (e) {
        return send(res, 503, { error: e.message, details: e.details });
      }
    }
    if (p === "/api/bookings" && req.method === "GET") {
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
    if (!WEBHOOK_SECRET) console.log("Note: OMNIDIMENSION_WEBHOOK_SECRET is not set, so phone and WhatsApp booking routes are off.");
  });
}
