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
const smsSrv = await listen((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { const body = JSON.parse(b); sms.push({ auth: req.headers.authorization, body }); if (body.numbers === "9000066666") { res.writeHead(400, { "Content-Type": "application/json" }); return res.end('{"return":false,"message":"Invalid Message ID"}'); } res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ return: true, request_id: "F2S-" + sms.length })); }); });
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
let tc = await post("/api/calls/trigger", { consented: true, name: "Asha", phone: "98765 43210", reason: "reminder", doctor: "Dr. Priya" });
assert.equal(tc.status, 200); assert.equal(tc.body.requestId, 777);
assert.equal(omni[0].url, "/calls/dispatch"); assert.equal(omni[0].auth, "Bearer omni-key"); assert.equal(omni[0].body.agent_id, 158910); assert.equal(omni[0].body.to_number, "+919876543210"); assert.equal(omni[0].body.call_context.patient_name, "Asha"); ok("AI call: dispatched to OmniDimension with agent, +91 number and patient context");
assert.equal((await post("/api/calls/trigger", { consented: true, name: "Asha", phone: "9876543210" })).status, 429); assert.equal(omni.length, 1); ok("AI call: same number cannot be called twice within 5 seconds");
assert.equal((await post("/api/calls/trigger", { consented: true, name: "X", phone: "123" })).status, 400); ok("AI call: bad phone number rejected");

// AI diagnostics: shows which keys are set and the real reason a provider fails (never the key itself)
const st = await api("/api/ai/status?test=1");
assert.equal(st.status, 200); assert.equal(st.body.providers.length, 3);
const gm = st.body.providers.find((x) => x.provider === "gemini"), nv = st.body.providers.find((x) => x.provider === "nvidia");
assert.equal(gm.ok, false); assert.match(gm.error, /429.*quota/); assert.ok(!gm.error.includes("\"g\"")); assert.equal(nv.ok, true); ok("AI status: shows the real error for a failing provider and OK for a working one");

// Calls & SMS page
const cs = (await api("/api/communications/status")).body;
assert.equal(cs.callsEnabled, true); assert.equal(cs.smsEnabled, true); assert.equal(cs.allowlistConfigured, false); ok("Calls & SMS: status shows calls and SMS ready when keys are set");
assert.equal((await post("/api/communications/sms", { recipient: "+919003325936", message: "Hi", consented: false, confirmed: true })).status, 400); ok("Calls & SMS: SMS needs the opt-in confirmation");
const sent = await post("/api/communications/sms", { recipient: "+919003325936", message: "Hi", consented: true, confirmed: true });
assert.equal(sent.status, 200); assert.equal(sms[sms.length - 1].body.numbers, "9003325936"); assert.equal(sms[sms.length - 1].body.message, "Hi"); ok("Calls & SMS: SMS sent to the typed number");
assert.equal((await post("/api/communications/sms", { recipient: "9003325936", message: "Hi again", consented: true, confirmed: true })).status, 429); ok("Calls & SMS: same number cannot be texted twice within 30 seconds");
const cc = await post("/api/communications/call", { recipient: "+919123456780", patientName: "Patient", consented: true, confirmed: true });
assert.equal(cc.status, 200); assert.equal(omni[omni.length - 1].body.to_number, "+919123456780"); ok("Calls & SMS: AI call placed from the page");
const rec = (await api("/api/communications/records")).body.records;
assert.ok(rec.some((x) => x.channel === "sms") && rec.some((x) => x.channel === "call")); assert.ok(!JSON.stringify(rec).includes("9003325936")); ok("Calls & SMS: records list shows the SMS and the call with numbers hidden");
// outbound calls: both entry points share one pipeline, and every attempt is recorded
const callRecs = async () => (await api("/api/communications/records")).body.records.filter((x) => x.channel === "call");
let cr = await callRecs();
const fromButton = cr.find((x) => x.subject.includes("AI call button") && x.contact === "Asha" && x.status === "Requested");
const fromCard = cr.find((x) => x.subject.includes("Calls & SMS") && x.status === "Requested");
assert.ok(fromButton && fromCard); assert.equal(fromButton.status, "Requested"); assert.equal(fromButton.providerRequestId, "777"); assert.equal(fromCard.status, "Requested");
assert.ok(!JSON.stringify(cr).includes("9876543210") && !JSON.stringify(cr).includes("9123456780")); ok("Records: a call from the AI call button and one from Calls & SMS are both saved, numbers hidden");

let before = omni.length, nrec = cr.length;
const noOk = await post("/api/calls/trigger", { name: "Nina", phone: "9000011111" });
assert.equal(noOk.status, 400); assert.equal(omni.length, before);
cr = await callRecs(); assert.equal(cr.length, nrec + 1); assert.equal(cr[0].status, "Blocked"); assert.match(cr[0].summary, /opted in/); ok("AI call button: needs the opt-in, and the refused attempt is recorded as Blocked");

process.env.CALLS_SMS_ALLOWED_NUMBERS = "9000000001";
const notListed = await post("/api/calls/trigger", { consented: true, name: "Nina", phone: "9000022222" });
assert.equal(notListed.status, 403); assert.equal(omni.length, before);
assert.equal((await post("/api/communications/call", { recipient: "9000022222", consented: true, confirmed: true })).status, 403);
delete process.env.CALLS_SMS_ALLOWED_NUMBERS; ok("Both entry points respect CALLS_SMS_ALLOWED_NUMBERS");

process.env.ENABLE_CALLS_SMS = "false";
assert.equal((await post("/api/calls/trigger", { consented: true, name: "Nina", phone: "9000033333" })).status, 503);
assert.equal((await post("/api/communications/call", { recipient: "9000033333", consented: true, confirmed: true })).status, 503);
delete process.env.ENABLE_CALLS_SMS; assert.equal(omni.length, before); ok("Both entry points respect the ENABLE_CALLS_SMS off switch");

const realBase = process.env.OMNIDIMENSION_BASE_URL; process.env.OMNIDIMENSION_BASE_URL = "http://127.0.0.1:1";
nrec = (await callRecs()).length;
assert.equal((await post("/api/calls/trigger", { consented: true, name: "Nina", phone: "9000044444" })).status, 502);
assert.equal((await post("/api/communications/call", { recipient: "9000055555", consented: true, confirmed: true })).status, 502);
process.env.OMNIDIMENSION_BASE_URL = realBase;
cr = await callRecs(); assert.equal(cr.length, nrec + 2); assert.equal(cr[0].status, "Failed"); assert.equal(cr[1].status, "Failed"); ok("A call that OmniDimension cannot take is recorded as Failed (both entry points)");

// manual SMS: every attempt is saved on Records
const smsRecs = async () => (await api("/api/communications/records")).body.records.filter((x) => x.channel === "sms");
let nsms = sms.length, nrecs = (await smsRecs()).length;
assert.equal((await post("/api/communications/sms", { recipient: "9000011112", message: "Hello", consented: false, confirmed: true })).status, 400);
let sr = await smsRecs(); assert.equal(sr.length, nrecs + 1); assert.equal(sr[0].status, "Blocked"); assert.match(sr[0].subject, /Calls & SMS/); assert.equal(sms.length, nsms); ok("Calls & SMS: an SMS refused for no opt-in is recorded as Blocked and not sent");
assert.equal((await post("/api/communications/sms", { recipient: "9000066666", message: "Hello", consented: true, confirmed: true })).status, 502);
sr = await smsRecs(); assert.equal(sr[0].status, "Failed"); assert.match(sr[0].summary, /Invalid Message ID/); ok("Calls & SMS: an SMS Fast2SMS refuses is recorded as Failed with the reason");
assert.equal((await post("/api/communications/sms", { recipient: "9000077777", message: "Hello", consented: true, confirmed: true })).status, 200);
sr = await smsRecs(); assert.equal(sr[0].status, "Accepted"); assert.match(sr[0].providerRequestId, /^F2S-/); assert.equal(sms[sms.length - 1].auth, "sms-key"); ok("Calls & SMS: an accepted SMS uses FAST2SMS_API_KEY and is recorded with its request id");

const bc = (await smsRecs()).filter((x) => x.subject.includes("Booking confirmation"));
assert.ok(bc.length >= 1); assert.equal(bc[bc.length - 1].status, "Accepted"); assert.match(bc[bc.length - 1].summary, /^Appointment confirmation APT-\d+$/); assert.ok(!JSON.stringify(bc).includes("Asha") && !JSON.stringify(bc).includes("9876543210")); ok("booking confirmation texts are saved on Records too (no name, doctor or full number)");

// call ends -> OmniDimension webhook -> thank-you SMS, recorded; also moves the call's Records row on
const hookUrl = "/api/omni/webhook?secret=hook-secret";
const ended = (o) => ({ call_status: "completed", call_duration: 146, from_number: "+918044000000", ...o });
assert.equal((await post("/api/omni/webhook?secret=wrong", ended({ call_id: 1 }))).status, 401); assert.equal((await post("/api/omni/webhook", ended({ call_id: 1 }))).status, 401); ok("call-end webhook: refused without the right secret (URL or header)");
const asha = (await callRecs()).find((x) => x.contact === "Asha" && x.status === "Requested");
nsms = sms.length;
let w = await post(hookUrl, ended({ call_id: 9001, call_direction: "outbound", to_number: "+919876543210", metadata: { source: "careflow-dashboard", careflow_record: asha.id } }));
assert.equal(w.status, 200); assert.equal(w.body.thanks, "sent"); assert.equal(w.body.recordUpdated, true);
assert.equal(sms.length, nsms + 1); assert.equal(sms[sms.length - 1].body.numbers, "9876543210"); assert.equal(sms[sms.length - 1].body.route, "q");
assert.equal(sms[sms.length - 1].body.message, "Thank you for reaching out to CareFlow. We hope your call helped. To book or change an appointment, call us any time. - Willow Creek Clinic"); ok("call ends (outbound): the patient gets the thank-you text");
let tr = (await smsRecs()).find((x) => x.subject.includes("Thank-you")); assert.equal(tr.status, "Accepted"); assert.match(tr.subject, /outbound/); assert.ok(!JSON.stringify(await smsRecs()).includes("9876543210")); ok("thank-you SMS is saved on Records (number hidden)");
const row = (await callRecs()).find((x) => x.id === asha.id); assert.equal(row.status, "Completed · 146s"); ok("the call's Records row changes from Requested to Completed with its length");
w = await post(hookUrl, ended({ call_id: 9001, call_direction: "outbound", to_number: "+919876543210" }));
assert.equal(w.body.skipped, "already processed"); assert.equal(sms.length, nsms + 1); ok("a repeated webhook for the same call sends nothing twice");
w = await post(hookUrl, ended({ call_id: 9002, call_direction: "inbound", from_number: "+919123456781", to_number: "+918044000000" }));
assert.equal(w.body.thanks, "sent"); assert.equal(sms[sms.length - 1].body.numbers, "9123456781"); assert.match((await smsRecs())[0].subject, /inbound/); ok("call ends (inbound): the caller is thanked, not the clinic line");
nsms = sms.length;
w = await post(hookUrl, ended({ call_id: 9003, call_direction: "outbound", to_number: "+919000011113", call_status: "no-answer" })); assert.match(w.body.thanks, /skipped/);
w = await post(hookUrl, ended({ call_id: 9004, call_direction: "outbound", to_number: "+15551234567" })); assert.match(w.body.thanks, /Indian mobile/);
w = await post(hookUrl, { event: "call.transfer_result", call_id: 9005, call_direction: "outbound", to_number: "+919000011114", call_status: "completed" }); assert.equal(w.body.handled, false);
assert.equal(sms.length, nsms); ok("no thank-you for unanswered calls, non-Indian numbers or transfer-result messages");
w = await post(hookUrl, ended({ call_id: 9006, call_direction: "inbound", from_number: "+919123456781" })); assert.match(w.body.thanks, /already thanked/); assert.equal(sms.length, nsms); ok("the same person is not thanked twice within 10 minutes");
process.env.CALLS_SMS_ALLOWED_NUMBERS = "9000000001";
w = await post(hookUrl, ended({ call_id: 9007, call_direction: "inbound", from_number: "+919000011115" })); assert.match(w.body.thanks, /ALLOWED_NUMBERS/); delete process.env.CALLS_SMS_ALLOWED_NUMBERS;
assert.equal((await smsRecs())[0].status, "Blocked");
process.env.AUTO_THANKS_SMS = "false";
w = await post(hookUrl, ended({ call_id: 9008, call_direction: "inbound", from_number: "+919000011116" })); assert.match(w.body.thanks, /off/); delete process.env.AUTO_THANKS_SMS;
assert.equal(sms.length, nsms); ok("thank-you respects the allowlist (recorded as Blocked) and the AUTO_THANKS_SMS off switch");
process.env.FAST2SMS_SENDER_ID = "CAREFL"; process.env.THANKS_SMS_DLT_MESSAGE_ID = "12345";
w = await post(hookUrl, ended({ call_id: 9009, call_direction: "inbound", from_number: "+919000011117" }));
const dlt = sms[sms.length - 1].body; assert.equal(w.body.thanks, "sent"); assert.equal(dlt.route, "dlt"); assert.equal(dlt.sender_id, "CAREFL"); assert.equal(dlt.message, "12345"); assert.equal(dlt.numbers, "9000011117"); assert.equal(dlt.variables_values, undefined);
delete process.env.THANKS_SMS_DLT_MESSAGE_ID; delete process.env.FAST2SMS_SENDER_ID; ok("with a DLT Message ID the thank-you goes out on Fast2SMS's dlt route");
w = await post(hookUrl, ended({ call_id: 9010, call_direction: "inbound", from_number: "+919000066666" }));
assert.match(w.body.thanks, /failed: Invalid Message ID/); assert.equal((await smsRecs())[0].status, "Failed"); ok("a thank-you Fast2SMS refuses is recorded as Failed");
w = await post(hookUrl, ended({ call_id: 9011, call_direction: "inbound", from_number: "+919000011118", call_report: { full_conversation: "x".repeat(300000) } }));
assert.equal(w.status, 200); assert.equal(w.body.thanks, "sent"); ok("a long call report (300 KB) is accepted");
const cs2 = (await api("/api/communications/status")).body.thanksSms; assert.equal(cs2.enabled, true); assert.equal(cs2.route, "q"); assert.match(cs2.text, /^Thank you for reaching out to CareFlow/); ok("status shows the thank-you SMS setup");

assert.equal((await api("/api/integrations/status")).status, 200); assert.equal((await api("/api/auto-reply-status")).status, 200); ok("local-only dashboard routes answer instead of showing errors");

// appointment rows from the WhatsApp agent (auto.js)
let ing = await post("/api/appointments/ingest", { patient: "Nope", appointment: "x" });
assert.equal(ing.status, 401); ok("agent rows need the webhook secret");
ing = await post("/api/appointments/ingest", { patient: "Divya K", appointment: "Heart check-up", phone: "+919000077777", status: "Pending" }, { "x-webhook-secret": "hook-secret" });
assert.equal(ing.status, 200); assert.match(ing.body.id, /^REQ-/);
const ing2 = await post("/api/appointments/ingest", { patient: "Divya K", appointment: "Heart check-up", status: "Pending" }, { "x-webhook-secret": "hook-secret" });
assert.equal(ing2.body.id, ing.body.id); assert.equal(ing2.body.duplicate, true); ok("agent row is stored once, repeats are ignored");
assert.equal((await post("/api/appointments/ingest", { appointment: "x" }, { "x-webhook-secret": "hook-secret" })).status, 400);
const allb = (await api("/api/bookings?all=1")).body.bookings;
const reqRow = allb.find((b) => b.id === ing.body.id);
assert.ok(reqRow); assert.equal(reqRow.patient, "Divya K"); assert.equal(reqRow.status, "Pending"); assert.equal(reqRow.doctor, "To be assigned"); assert.equal(reqRow.reason, "Heart check-up"); assert.equal(reqRow.time, "");
assert.ok(allb.filter((b) => b.status === "Confirmed").length >= 1); ok("Appointments list shows patient, appointment, date, doctor, time and status for booked and pending rows");

// restart safety: data on disk
const saved = JSON.parse(fs.readFileSync(path.join(work, "data", "slots.json"), "utf8"));
assert.equal(saved.bookings.length, 1); ok("bookings saved to disk");
console.log(`\nAll ${pass} checks passed`);
process.exit(0);
