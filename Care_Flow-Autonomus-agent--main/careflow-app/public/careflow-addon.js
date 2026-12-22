/* CareFlow add-on: slot grid, AI chat, appointment-row call buttons. Video calls live in careflow-call.js. Loaded by index.html; does not change the dashboard code. */
(function () {
  "use strict";
  var ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    var DOCTOR_NAME = "Dr. Priya";
  var SERVER = location.protocol === "http:" || location.protocol === "https:";
  var cfg = { publicUrl: "", doctors: [], times: [] };

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function rnd(n) { var a = new Uint32Array(n), s = ""; crypto.getRandomValues(a); for (var i = 0; i < n; i++) s += ALPHA[a[i] % ALPHA.length]; return s; }
  function ss(k, v) { try { if (v === undefined) return sessionStorage.getItem(k); if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) { return null; } }
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }
  function toast(t, ms) { var d = document.createElement("div"); d.className = "cf-toast"; d.textContent = t; document.body.appendChild(d); setTimeout(function () { d.remove(); }, ms || 2400); }
  function copy(t) { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast("Copied"); }, function () { prompt("Copy this:", t); }); }
  function el(cls, html) { var d = document.createElement("div"); d.className = cls; if (html) d.innerHTML = html; document.body.appendChild(d); return d; }
  function base() { return (cfg.publicUrl || (location.origin + location.pathname)).replace(/#.*$/, "").replace(/\/$/, "") + "/"; }

  /* ---------- server calls ---------- */
  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    return fetch(path, opts).then(function (r) {
      return r.text().then(function (txt) { var j; try { j = JSON.parse(txt); } catch (e) { j = txt; } return { status: r.status, body: j }; });
    });
  }

  /* ---------- "Connect with doctor" button: start a new room, or join one by its code (opens the new call screen) ---------- */
  var menu = null;
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  function showMenu(btn) {
    if (menu) return closeMenu();
    var r = btn.getBoundingClientRect();
    menu = el("cf-menu", '<button type="button" class="cf-btn cf-primary" data-m="new">Start a new room</button><div class="cf-or">or join with a room code</div>' +
      '<div class="cf-row"><input id="cf-mcode" placeholder="CF-K7M2QP" autocapitalize="characters" aria-label="Room code"><button type="button" class="cf-btn" data-m="join">Join</button></div>');
    menu.style.top = r.bottom + 8 + "px"; menu.style.right = Math.max(8, window.innerWidth - r.right) + "px";
    var join = function () { var c = (menu.querySelector("#cf-mcode").value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^CF/, ""); if (c.length < 6) return toast("Enter the room code (6 or more letters and numbers)"); closeMenu(); window.CareFlowCall.openDoctor("CF-" + c, ""); };
    menu.onclick = function (e) { var m = e.target.getAttribute && e.target.getAttribute("data-m"); if (m === "new") { closeMenu(); window.CareFlowCall.openDoctor("", ""); } if (m === "join") join(); };
    menu.querySelector("#cf-mcode").onkeydown = function (e) { if (e.key === "Enter") join(); };
    menu.querySelector("#cf-mcode").focus();
    setTimeout(function () { document.addEventListener("click", function off(e) { if (menu && !menu.contains(e.target) && !btn.contains(e.target)) { closeMenu(); } if (!menu) document.removeEventListener("click", off); }); }, 0);
  }

  /* ---------- slot grid ---------- */
  var grid = el("cf-overlay"); var gridTimer = null, gridDate = "", lastGrid = "";
  var shiftDate = function (d, n) { var x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  function openGrid() {
    gridDate = gridDate || cfg.today;
    grid.innerHTML = '<div class="cf-bar"><h2>Appointment slots</h2><button class="cf-btn" data-a="prev">‹</button><input type="date" id="cf-gdate" class="cf-btn" value="' + gridDate + '"><button class="cf-btn" data-a="next">›</button>' +
      '<button class="cf-btn" data-a="today">Today</button><button class="cf-btn" data-a="csv">Download CSV</button><span class="cf-chip" id="cf-gstate">Live</span><button class="cf-btn" data-a="close">Close</button></div>' +
      '<div class="cf-legend"><span><i style="background:#fff;border:1px solid #cfe7e1"></i>Free (click to book)</span><span><i style="background:#368b7c"></i>Booked by staff</span><span><i style="background:#6f5bd6"></i>Booked by phone / WhatsApp</span><span><i style="background:#f1f3f6"></i>Past</span></div>' +
      '<div class="cf-grid-wrap" id="cf-gbody"></div>';
    grid.classList.add("cf-open"); lastGrid = "";
    grid.onclick = function (e) {
      var a = e.target.getAttribute && e.target.getAttribute("data-a");
      if (a === "close") { grid.classList.remove("cf-open"); clearInterval(gridTimer); }
      if (a === "prev") setDate(shiftDate(gridDate, -1));
      if (a === "next") setDate(shiftDate(gridDate, 1));
      if (a === "today") setDate(cfg.today);
      if (a === "csv") api("/api/bookings.csv").then(function (r) { var u = URL.createObjectURL(new Blob([r.body], { type: "text/csv" })); var l = document.createElement("a"); l.href = u; l.download = "careflow-bookings.csv"; l.click(); });
      var c = e.target.closest && e.target.closest("[data-cell]"); if (c) cellClick(c);
    };
    document.getElementById("cf-gdate").onchange = function (e) { if (e.target.value) setDate(e.target.value); };
    refreshGrid(); clearInterval(gridTimer); gridTimer = setInterval(refreshGrid, 3000);
  }
  function setDate(d) { gridDate = d; lastGrid = ""; var i = document.getElementById("cf-gdate"); if (i) i.value = d; refreshGrid(); }
  function refreshGrid() {
    if (!grid.classList.contains("cf-open")) return;
    var st = document.getElementById("cf-gstate");
    api("/api/slots?date=" + gridDate).then(function (r) {
      if (r.status !== 200) throw new Error("bad");
      if (st) st.textContent = "Live";
      var sig = JSON.stringify(r.body); if (sig === lastGrid) return; lastGrid = sig;
      var d = r.body, map = {}; d.bookings.forEach(function (b) { map[b.doctor + "|" + b.time] = b; });
      var h = '<table class="cf-grid"><thead><tr><th></th>' + d.doctors.map(function (x) { return "<th>" + esc(x.name) + "<small>" + esc(x.specialty) + "</small></th>"; }).join("") + "</tr></thead><tbody>";
      d.times.forEach(function (t) {
        h += '<tr><td class="cf-t">' + t + "</td>";
        d.doctors.forEach(function (doc) {
          var b = map[doc.name + "|" + t], past = d.past.indexOf(t) >= 0, cls = "cf-cell", txt = "Free", attr = "";
          if (b) { cls += b.source === "staff" ? " cf-booked" : " cf-ai"; txt = esc(b.patient); attr = ' data-cell="b" data-id="' + b.id + '"'; }
          else if (past) { cls += " cf-past"; txt = ""; }
          else attr = ' data-cell="f" data-doc="' + esc(doc.name) + '" data-time="' + t + '"';
          h += '<td><button type="button" class="' + cls + '" style="width:100%"' + attr + ">" + txt + "</button></td>";
        });
        h += "</tr>";
      });
      document.getElementById("cf-gbody").innerHTML = h + "</tbody></table>";
      grid.__bookings = d.bookings;
    }).catch(function () { if (st) st.textContent = "Offline"; });
  }
  function modal(html) {
    var m = el("cf-modal", '<div class="cf-card">' + html + "</div>"); m.style.zIndex = 1300;
    m.addEventListener("click", function (e) { if (e.target === m || e.target.getAttribute("data-x")) m.remove(); });
    return m;
  }
  function cellClick(c) {
    if (c.getAttribute("data-cell") === "f") {
      var doc = c.getAttribute("data-doc"), time = c.getAttribute("data-time");
      var m = modal("<h1>Book " + esc(time) + "</h1><p>" + esc(doc) + " · " + esc(gridDate) + '</p><input id="cf-bn" placeholder="Patient name"><input id="cf-bp" placeholder="Phone (10 digits, for SMS)"><input id="cf-br" placeholder="Reason (optional)"><div class="cf-row"><button class="cf-btn" data-x="1">Cancel</button><button class="cf-btn cf-primary" id="cf-bgo">Book</button></div>');
      m.querySelector("#cf-bgo").onclick = function () {
        api("/api/slots/book", { method: "POST", body: JSON.stringify({ doctor: doc, date: gridDate, time: time, name: m.querySelector("#cf-bn").value, phone: m.querySelector("#cf-bp").value, reason: m.querySelector("#cf-br").value, source: "staff" }) }).then(function (r) {
          if (r.status === 200) { toast("Booked" + (r.body.sms && r.body.sms.sent ? " · SMS sent" : "")); m.remove(); lastGrid = ""; refreshGrid(); } else toast(r.body.message || "Could not book");
        });
      };
    } else {
      var b = (grid.__bookings || []).filter(function (x) { return x.id === c.getAttribute("data-id"); })[0]; if (!b) return;
      var m2 = modal("<h1>" + esc(b.patient) + "</h1><dl><dt>Doctor</dt><dd>" + esc(b.doctor) + "</dd><dt>When</dt><dd>" + esc(b.date) + " " + esc(b.time) + "</dd><dt>Phone</dt><dd>" + esc(b.phone || "—") + "</dd><dt>Reason</dt><dd>" + esc(b.reason || "—") + "</dd><dt>Booked via</dt><dd>" + esc(b.source) + "</dd><dt>ID</dt><dd>" + esc(b.id) + '</dd></dl><div class="cf-row"><button class="cf-btn cf-primary" id="cf-bj">Join call</button><button class="cf-btn" id="cf-bphone">AI call</button><button class="cf-btn cf-danger" id="cf-bc">Cancel booking</button><button class="cf-btn" data-x="1">Close</button></div>');
      m2.querySelector("#cf-bj").onclick = function () { m2.remove(); window.CareFlowCall.openDoctor(b.callCode, b.patient); };
      m2.querySelector("#cf-bphone").onclick = function () { m2.remove(); callPatient({ name: b.patient, phone: b.phone, reason: b.reason, doctor: b.doctor }); };
      m2.querySelector("#cf-bc").onclick = function () { if (!confirm("Cancel this booking?")) return; api("/api/bookings/" + b.id, { method: "DELETE" }).then(function () { toast("Cancelled"); m2.remove(); lastGrid = ""; refreshGrid(); }); };
    }
  }


  /* ---------- AI phone call: dashboard starts an OmniDimension call to a patient ---------- */
  function callPatient(pre) {
    pre = pre || {};
    var m = modal('<h1>Call patient with AI agent</h1><p>The OmniDimension agent phones the patient and can book a slot while talking.</p><input id="cf-cn" placeholder="Patient name" value="' + esc(pre.name || "") + '"><input id="cf-cp" placeholder="Phone (10 digits, or +country code)" value="' + esc(pre.phone || "") + '"><input id="cf-cr" placeholder="Reason for the call (optional)" value="' + esc(pre.reason || "") + '"><label class="cf-consent"><input type="checkbox" id="cf-cok"><span>I confirm this person has opted in to this call.</span></label><div class="cf-row"><button class="cf-btn" data-x="1">Cancel</button><button class="cf-btn cf-primary" id="cf-cgo">Start call</button></div>');
    var go = m.querySelector("#cf-cgo");
    go.onclick = function () {
      if (!m.querySelector("#cf-cok").checked) { toast("Tick the box to confirm the patient agreed to the call"); return; }
      go.disabled = true; go.textContent = "Calling…";
      api("/api/calls/trigger", { method: "POST", body: JSON.stringify({ consented: true, name: m.querySelector("#cf-cn").value, phone: m.querySelector("#cf-cp").value, reason: m.querySelector("#cf-cr").value, doctor: pre.doctor || "" }) }).then(function (r) {
        if (r.status === 200) { toast((r.body.message || "Call started") + " Saved in Records."); m.remove(); } else { toast((r.body && r.body.message) || "Could not start the call"); go.disabled = false; go.textContent = "Start call"; }
      }).catch(function () { toast("Could not reach the server"); go.disabled = false; go.textContent = "Start call"; });
    };
  }

  /* ---------- AI chat ---------- */
  var chat = el("cf-chat"); var history = [];
  chat.innerHTML = '<div class="cf-bar"><h2>AI assistant</h2><button class="cf-btn" data-a="close">Close</button></div><div class="cf-msgs" id="cf-msgs"><div class="cf-msg a">Hi! Ask me about scheduling, patient messages or anything for the clinic.</div></div><form id="cf-cform"><input id="cf-cin" placeholder="Type a message" autocomplete="off"><button class="cf-btn cf-primary" type="submit">Send</button></form>';
  chat.querySelector('[data-a="close"]').onclick = function () { chat.classList.remove("cf-open"); };
  chat.querySelector("#cf-cform").onsubmit = function (e) {
    e.preventDefault();
    var inp = chat.querySelector("#cf-cin"), text = inp.value.trim(); if (!text) return; inp.value = "";
    var box = chat.querySelector("#cf-msgs");
    var add = function (cls, t, small) { var d = document.createElement("div"); d.className = "cf-msg " + cls; d.textContent = t; if (small) { var s = document.createElement("small"); s.textContent = small; d.appendChild(s); } box.appendChild(d); box.scrollTop = box.scrollHeight; return d; };
    add("u", text); history.push({ role: "user", content: text });
    var wait = add("a", "…");
    api("/api/chat", { method: "POST", body: JSON.stringify({ messages: history }) }).then(function (r) {
      wait.remove();
      if (r.status === 200) { history.push({ role: "assistant", content: r.body.text }); add("a", r.body.text, "via " + r.body.provider); }
      else { history.pop(); add("e", r.body.error || "The assistant is unavailable right now."); }
    }).catch(function (err) { wait.remove(); history.pop(); add("e", err.message); });
  };

  /* ---------- top-bar buttons and appointment-row buttons ---------- */
  var ICON_V = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="13" height="12" rx="2.5"/><path d="M15 10.5l6-3.5v10l-6-3.5"/></svg>';
  var ICON_G = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 10h18M9 4v17M15 10v11"/></svg>';
  var ICON_C = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-5.4A8 8 0 1 1 21 12z"/></svg>';
  var ICON_P = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>';
  function toolBtn(cls, icon, label, fn) {
    var b = document.createElement("button"); b.type = "button"; b.className = cls; b.title = label; b.setAttribute("aria-label", label);
    b.innerHTML = icon + '<span class="cf-label">' + label + "</span>" + (cls.indexOf("video") > 0 ? '<i class="cf-dot"></i>' : ""); b.onclick = fn; return b;
  }

  /* ---------- Live bookings card on the Overview page (phone, WhatsApp and staff bookings appear here within seconds) ---------- */
  var live = { data: null, seen: null, timer: null, failed: 0 };
  var VIA = { phone: "Phone", whatsapp: "WhatsApp", staff: "Staff" };
  function ago(iso) { var s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000)); if (s < 60) return "just now"; if (s < 3600) return Math.floor(s / 60) + " min ago"; if (s < 86400) return Math.floor(s / 3600) + " h ago"; return Math.floor(s / 86400) + " d ago"; }
  function paintLive() {
    var card = document.querySelector(".cf-live-panel"); if (!card) return;
    var d = live.data;
    if (!d) { card.style.display = "none"; return; }
    card.style.display = "";
    card.querySelector(".cf-live-count").textContent = d.length;
    var body = card.querySelector(".cf-live-body");
    if (!d.length) { body.innerHTML = '<p class="cf-live-empty">No bookings yet. When a patient books by phone, WhatsApp or from the Slots grid, it appears here within seconds.</p>'; return; }
    var h = '<table class="cf-live-table"><thead><tr><th>Patient</th><th>Issue</th><th>Doctor</th><th>When</th><th>Booked via</th></tr></thead><tbody>';
    d.slice(0, 8).forEach(function (b) {
      h += '<tr class="' + (live.fresh && live.fresh[b.id] ? "cf-live-new" : "") + '"><td><strong>' + esc(b.patient) + "</strong><small>" + esc(b.phone || "no phone") + "</small></td><td>" + esc(b.reason || "—") + "</td><td>" + esc(b.doctor) + "</td><td>" + esc(b.date) + " · " + esc(b.time) + "<small>" + ago(b.createdAt) + '</small></td><td><span class="cf-via cf-via-' + esc(b.source) + '">' + esc(VIA[b.source] || b.source) + "</span></td></tr>";
    });
    body.innerHTML = h + "</tbody></table>";
  }
  function pollLive() {
    if (!SERVER) return;
    api("/api/bookings").then(function (r) {
      if (r.status !== 200 || !r.body || !r.body.bookings) throw new Error("bad");
      live.failed = 0; var list = r.body.bookings;
      if (live.seen) { live.fresh = live.fresh || {}; list.forEach(function (b) { if (!live.seen[b.id]) { live.fresh[b.id] = 1; setTimeout(function () { delete live.fresh[b.id]; paintLive(); }, 6000); } }); }
      live.seen = {}; list.forEach(function (b) { live.seen[b.id] = 1; });
      live.data = list; paintLive();
    }).catch(function () { if (++live.failed >= 3) { live.data = null; paintLive(); } });
  }
  function injectLive() {
    if (!SERVER || window.__cfPatient) return;
    var grid = document.querySelector(".page-content .dashboard-grid");
    if (!grid || document.querySelector(".cf-live-panel")) return;
    var card = document.createElement("section"); card.className = "panel cf-live-panel";
    card.innerHTML = '<div class="cf-live-head"><h2><i class="cf-live-dot"></i>Live bookings</h2><span class="cf-live-count count-pill">0</span><span class="cf-live-sub">Newest first · updates automatically</span></div><div class="cf-live-body"></div>';
    grid.parentNode.insertBefore(card, grid);
    paintLive();
    if (!live.timer) { live.timer = setInterval(pollLive, 4000); }
    pollLive();
  }
  function inject() {
    injectLive();
    if (window.__cfPatient) return;
    var acts = document.querySelector(".topbar-actions");
    if (acts && !acts.querySelector(".cf-video-btn")) {
      var bell = acts.querySelector(".notification-button") || acts.lastChild;
      // The buttons always show. Opened as a plain file (no server), they explain what to do instead of vanishing.
      var needServer = function () { toast("These buttons need the server. Run:  node server.mjs   then open http://localhost:3001", 6000); };
      acts.insertBefore(toolBtn("cf-tool-btn", ICON_G, "Slots", SERVER ? openGrid : needServer), bell);
      acts.insertBefore(toolBtn("cf-tool-btn", ICON_P, "AI call", SERVER ? function () { callPatient(); } : needServer), bell);
      acts.insertBefore(toolBtn("cf-tool-btn", ICON_C, "AI chat", SERVER ? function () { chat.classList.toggle("cf-open"); } : needServer), bell);
      acts.insertBefore(toolBtn("cf-video-btn", ICON_V, "Connect with doctor", function (e) { showMenu(e.currentTarget); }), bell);
    }
    document.querySelectorAll(".appointment-table tbody tr").forEach(function (tr) {
      var cell = tr.querySelector("td:last-child");
      if (!cell || cell.querySelector(".cf-join-row") || !tr.querySelector(".patient-cell")) return;
      var name = (tr.querySelector(".patient-cell strong") || {}).textContent || "Patient";
      var id = (tr.querySelector(".patient-cell small") || {}).textContent || name;
      var j = document.createElement("button"); j.type = "button"; j.className = "cf-join-row"; j.textContent = "Join call";
      j.setAttribute("aria-label", "Start video call with " + name);
      j.onclick = function () { var k = "cf_room_" + id, code = ls(k); if (!code) { code = "CF-" + rnd(6); ls(k, code); } window.CareFlowCall.openDoctor(code, name); };
      cell.insertBefore(j, cell.firstChild); cell.style.whiteSpace = "nowrap";
    });
  }

  function boot() {
    if (!SERVER) { inject(); new MutationObserver(inject).observe(document.body, { childList: true, subtree: true }); return; }
    api("/api/config").then(function (r) {
      if (r.status !== 200) return;
      cfg = r.body; window.CareFlowCall.configure({ publicUrl: cfg.publicUrl, doctorName: DOCTOR_NAME }); inject();
      if (!boot.obs) { boot.obs = new MutationObserver(inject); boot.obs.observe(document.body, { childList: true, subtree: true }); }
    }).catch(function () {});
  }
  function start() {
    var m = location.hash.match(/^#join=([^&]*)(?:&name=(.*))?/);
    if (m) return window.CareFlowCall.openPatient(decodeURIComponent(m[1] || ""), m[2] ? decodeURIComponent(m[2]) : "");
    boot();
  }
  window.addEventListener("hashchange", function () { if (/^#join=/.test(location.hash)) location.reload(); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
