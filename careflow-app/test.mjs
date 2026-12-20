// Run: node test.mjs   (uses fake AI and SMS servers; needs no keys)
import http from "node:http";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const listen = (h) => new Promise((ok) => { const s = http.createServer(h).listen(0, "127.0.0.1", () => ok(s)); });
const calls = [];
const mk = (name, status, body) => listen((req, res) => { calls.push(name); req.resume(); req.on("end", () => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); }); });
const gemini = await mk("gemini", 429, { error: "quota" });
const groq = await mk("groq", 200, { choices: [{ message: { content: '{"intent":"book","date":"tomorrow","time":"4 PM","reason":"heart check-up","name":"Asha"}' } }] });
const nvidia = await mk("nvidia", 200, { choices: [{ message: { content: "from nvidia" } }] });
const omni = []; const omniSrv = await listen((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { omni.push({ auth: req.headers.authorization, url: req.url, body: JSON.parse(b) }); res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"success":true,"status":"dispatched","requestId":777}'); }); });
const sms = [];
const smsSrv = await listen((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { sms.push({ auth: req.headers.authorization, body: JSON.parse(b) }); res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"return":true}'); }); });
const u = (s) => `http://127.0.0.1:${s.address().port}`;

const work = fs.mkdtempSync(path.join(os.tmpdir(), "cf-"));
fs.copyFileSync(new URL("./server.mjs", import.meta.url), path.join(work, "server.mjs"));
Object.assign(process.env, {
  OMNIDIMENSION_WEBHOOK_SECRET: "hook-secret",
  GEMINI_API_KEY: "g", GROQ_API_KEY: "q", NVIDIA_API_KEY: "n",
  GEMINI_BASE_URL: u(gemini), GROQ_BASE_URL: u(groq), NVIDIA_BASE_URL: u(nvidia),
  FAST2SMS_API_KEY: "sms-key", FAST2SMS_URL: u(smsSrv),
  OMNIDIMENSION_API_KEY: "omni-key", OMNIDIMENSION_AGENT_ID: "158910", OMNIDIMENSION_BASE_URL: u(omniSrv),
  TURN_URL: "turn:turn.example.com:3478", TURN_SECRET: "shared-secret",
});
const { server, parseDate, parseTime } = await import(path.join(work, "server.mjs"));
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = u(server);
const api = async (p, o = {}) => { const r = await fetch(base + p, o); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j }; };
const post = (p, body, headers = {}) => api(p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
let pass = 0; const ok = (n) => { pass++; console.log("  ok -", n); };

// parsing
assert.equal(parseTime("4 PM"), "16:00"); assert.equal(parseTime("4:30pm"), "16:30"); assert.equal(parseTime("16:00"), "16:00"); assert.equal(parseTime("10"), "10:00"); assert.equal(parseTime("evening"), "17:00"); assert.equal(parseTime("garbage"), null); ok("time parsing");
assert.equal(parseDate("2026-12-24"), "2026-12-24"); assert.ok(parseDate("tomorrow")); assert.ok(parseDate("next monday")); assert.equal(parseDate("nonsense"), null); ok("date parsing");

// access
const A = {};
assert.equal((await api("/api/slots")).status, 200); ok("dashboard routes open without a login");
assert.equal((await post("/api/omni/webhook", { x: 1 })).status, 401); ok("call-log route needs the webhook secret");
assert.equal((await post("/api/whatsapp/message", { from: "1", text: "hi" }, { "x-webhook-secret": "nope" })).status, 401); ok("WhatsApp route rejects a wrong secret");
assert.equal((await post("/api/omni/webhook", { x: 1 }, { "x-webhook-secret": "hook-secret" })).status, 200); ok("call log accepted with the right secret");

// AI failover: gemini fails (429) -> groq answers
calls.length = 0;
let r = await post("/api/chat", { messages: [{ role: "user", content: "hi" }] }, A);
assert.equal(r.status, 200); assert.equal(r.body.provider, "groq"); assert.deepEqual(calls, ["gemini", "groq"]); ok("failover gemini -> groq");
calls.length = 0;
r = await post("/api/chat", { messages: [{ role: "user", content: "again" }] }, A);
assert.equal(r.body.provider, "groq"); assert.deepEqual(calls, ["groq"]); ok("failed provider skipped during cooldown");
await new Promise((ok2) => groq.close(ok2)); groq.closeAllConnections?.();
calls.length = 0;
r = await post("/api/chat", { messages: [{ role: "user", content: "third" }] }, A);
assert.equal(r.body.provider, "nvidia"); ok("failover groq down -> nvidia");

// booking by phone (secret), double booking, SMS
const H = { "x-webhook-secret": "hook-secret" };
const q = { date: "tomorrow", time: "4 PM", reason: "heart problem", name: "Ravi", phone: "+91 98765 43210" };
let c = await post("/api/slots/check", q, H);
assert.equal(c.body.available, true); assert.equal(c.body.doctor, "Dr. Arjun Rao"); ok("heart request routed to cardiology and checked free");
const [b1, b2] = await Promise.all([post("/api/slots/book", q, H), post("/api/slots/book", { ...q, name: "Other", phone: "9000000001" }, H)]);
const statuses = [b1.status, b2.status].sort();
assert.deepEqual(statuses, [200, 409]); ok("two simultaneous bookings: exactly one wins");
const loser = b1.status === 409 ? b1 : b2;
assert.equal(loser.body.available, false); assert.ok(loser.body.alternatives.length > 0); ok("loser is offered nearest free slots");
assert.equal(sms.length, 1); assert.equal(sms[0].auth, "sms-key"); assert.equal(sms[0].body.numbers, "9876543210"); assert.match(sms[0].body.message, /APT-0001.*127\.0\.0\.1:\d+\/#join=CF-/); ok("confirmation SMS sent once with video link");
const day = (await api("/api/slots?date=tomorrow", { headers: A })).body;
assert.equal(day.bookings.length, 1); assert.equal(day.bookings[0].source, "phone"); ok("dashboard slot data shows the phone booking");
const stillTaken = await post("/api/slots/book", q, H);
assert.equal(stillTaken.status, 409); ok("same slot cannot be booked again");

const sk = await post("/api/slots/check", { date: "tomorrow", time: "11 AM", reason: "skin rash" }, H);
assert.equal(sk.body.doctor, "Dr. Kavya Shah"); ok("skin problem routed to the dermatologist");
const nm = await post("/api/slots/check", { date: "tomorrow", time: "11 AM", doctor: "Meera" }, H);
assert.equal(nm.body.doctor, "Dr. Meera Nair"); ok("asking for a doctor by name works");

const lb = await api("/api/bookings"); assert.equal(lb.status, 200); assert.ok(lb.body.bookings.length >= 1); assert.ok(!("callCode" in lb.body.bookings[0])); assert.ok(lb.body.bookings[0].reason !== undefined); ok("live bookings list (newest first, no private call codes)");

// WhatsApp path (groq is down, gemini cooling -> nvidia returns plain text, so the AI JSON fails gracefully)
r = await post("/api/whatsapp/message", { from: "9111111111", text: "Heart check-up tomorrow 4 PM" }, H);
assert.equal(r.status, 200); assert.ok(r.body.reply); ok("WhatsApp route replies even when AI output is unusable");

// cancel + csv
const id = day.bookings[0].id;
const csv = await api("/api/bookings.csv", { headers: A }); assert.match(csv.body, /APT-0001/); ok("CSV export");
assert.equal((await api(`/api/bookings/${id}`, { method: "DELETE", headers: A })).status, 200);
assert.equal((await api("/api/slots?date=tomorrow", { headers: A })).body.bookings.length, 0); ok("cancel frees the slot");
const cm = (await post("/api/slots/book", q, H)); assert.equal(cm.status, 200); ok("freed slot can be booked again");


// live video rooms (signaling)
const ev = async (room, peer) => { const ac = new AbortController(); const r = await fetch(`${base}/api/rtc/events?room=${room}&peer=${peer}`, { signal: ac.signal }); const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = ""; const got = [];
  (async () => { try { for (;;) { const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value); let i; while ((i = buf.indexOf("\n\n")) >= 0) { const m = buf.slice(0, i); buf = buf.slice(i + 2); const e = m.match(/event: (.+)\ndata: (.+)/); if (e) got.push({ event: e[1], data: JSON.parse(e[2]) }); } } } catch {} })();
  return { got, close: () => ac.abort() }; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
assert.equal((await post("/api/rtc/join", { room: "bad", name: "x" })).status, 400); ok("video room: bad code rejected");
const j1 = (await post("/api/rtc/join", { room: "CF-ABC234", name: "Dr" })).body;
const e1 = await ev("CF-ABC234", j1.peer);
const j2 = (await post("/api/rtc/join", { room: "CF-ABC234", name: "Pat" })).body;
assert.equal(j2.peers.length, 1); assert.equal(j2.peers[0].name, "Dr"); assert.ok(j2.iceServers.length);
const e2 = await ev("CF-ABC234", j2.peer); await wait(100);
assert.ok(e1.got.some((x) => x.event === "peer-joined" && x.data.name === "Pat")); ok("video room: first person told when someone joins");
await post("/api/rtc/signal", { room: "CF-ABC234", peer: j2.peer, to: j1.peer, data: { sdp: { type: "offer", sdp: "x" } } }); await wait(100);
assert.ok(e1.got.some((x) => x.event === "signal" && x.data.from === j2.peer && x.data.data.sdp.type === "offer")); ok("video room: setup messages relayed between people");
assert.equal((await post("/api/rtc/signal", { room: "CF-ABC234", peer: "nope", to: j1.peer, data: {} })).status, 404); ok("video room: outsiders cannot send messages");
const j3 = (await post("/api/rtc/join", { room: "CF-ABC234", name: "C" })).body, j4 = (await post("/api/rtc/join", { room: "CF-ABC234", name: "D" })).body;
assert.equal((await post("/api/rtc/join", { room: "CF-ABC234", name: "E" })).status, 409); ok("video room: fifth person refused (limit 4)");
await post("/api/rtc/leave", { room: "CF-ABC234", peer: j2.peer }); await wait(100);
assert.ok(e1.got.some((x) => x.event === "peer-left" && x.data.id === j2.peer)); ok("video room: others told when someone leaves");
e1.close(); e2.close();

// call v2: TURN relay login is generated, and a short network drop does not remove someone from the room
const turn = j3.iceServers.find((x) => String([].concat(x.urls)[0]).startsWith("turn:"));
assert.ok(turn && /^\d+:careflow$/.test(turn.username) && turn.credential.length > 10); ok("video room: TURN login made from shared secret");
const j5 = (await post("/api/rtc/join", { room: "CF-DROP22", name: "X" })).body;
const e5 = await ev("CF-DROP22", j5.peer); await wait(100); e5.close(); await wait(200);
const back = await fetch(`${base}/api/rtc/events?room=CF-DROP22&peer=${j5.peer}`, { signal: AbortSignal.timeout(1500) }).catch(() => null);
assert.equal(back && back.status, 200); ok("video room: person can reconnect after a short network drop");
await post("/api/rtc/leave", { room: "CF-DROP22", peer: j5.peer });

// dashboard AI call -> OmniDimension dispatch
let tc = await post("/api/calls/trigger", { name: "Asha", phone: "98765 43210", reason: "reminder", doctor: "Dr. Priya" });
assert.equal(tc.status, 200); assert.equal(tc.body.requestId, 777);
assert.equal(omni[0].url, "/calls/dispatch"); assert.equal(omni[0].auth, "Bearer omni-key"); assert.equal(omni[0].body.agent_id, 158910); assert.equal(omni[0].body.to_number, "+919876543210"); assert.equal(omni[0].body.call_context.patient_name, "Asha"); ok("AI call: dispatched to OmniDimension with agent, +91 number and patient context");
assert.equal((await post("/api/calls/trigger", { name: "Asha", phone: "9876543210" })).status, 429); assert.equal(omni.length, 1); ok("AI call: same number cannot be called twice within 2 minutes");
assert.equal((await post("/api/calls/trigger", { name: "X", phone: "123" })).status, 400); ok("AI call: bad phone number rejected");

// restart safety: data on disk
const saved = JSON.parse(fs.readFileSync(path.join(work, "data", "slots.json"), "utf8"));
assert.equal(saved.bookings.length, 1); ok("bookings saved to disk");
console.log(`\nAll ${pass} checks passed`);
process.exit(0);
