/* CareFlow call v2: clear audio and video, browser to browser.
   - Pre-call check: camera preview, microphone level meter, device pickers, speaker test
   - Voice first: echo cancellation, noise reduction, mono Opus-friendly capture, audio gets network priority
   - Video adapts to the network (lowers quality, then pauses video) so the voice stays clear
   - Per-person connection quality, active-speaker highlight, reconnects by itself after a network drop
   Talks to the server's /api/rtc/* routes (setup messages only; media never goes through the server). */
(function () {
  "use strict";
  var SERVER = location.protocol === "http:" || location.protocol === "https:";
  var S = { publicUrl: "", doctorName: "Dr. Priya" };
  var ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

  /* ---------- small helpers ---------- */
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
  var rnd = function (n) { var a = new Uint32Array(n), s = ""; crypto.getRandomValues(a); for (var i = 0; i < n; i++) s += ALPHA[a[i] % ALPHA.length]; return s; };
  var store = {
    get: function (k) { try { return JSON.parse(localStorage.getItem("cfcall_" + k)); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem("cfcall_" + k, JSON.stringify(v)); } catch (e) {} }
  };
  function toast(t) { var d = document.createElement("div"); d.className = "cf-toast"; d.textContent = t; document.body.appendChild(d); setTimeout(function () { d.remove(); }, 3200); }
  function copy(t) { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast("Copied"); }, function () { prompt("Copy this:", t); }); }
  function base() { return (S.publicUrl || (location.origin + location.pathname)).replace(/#.*$/, "").replace(/\/$/, "") + "/"; }
  function normCode(c) { c = String(c || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^CF/, ""); return c.length >= 6 ? "CF-" + c : ""; }
  function post(path, body) { return fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); }); }
  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var SV = function (p, s) { s = s || 22; return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + "</svg>"; };
  var I = {
    mic: SV('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
    micOff: SV('<path d="M3 3l18 18"/><path d="M9 9v2a3 3 0 0 0 5 2.2M15 9.3V6a3 3 0 0 0-5.9-.8M5 11a7 7 0 0 0 11.2 5.6M19 11a7 7 0 0 1-.6 2.8M12 18v3"/>'),
    cam: SV('<rect x="2" y="6" width="13" height="12" rx="2.5"/><path d="M15 10.5l6-3.5v10l-6-3.5"/>'),
    camOff: SV('<path d="M3 3l18 18"/><path d="M15 15.5V18H4.5A2.5 2.5 0 0 1 2 15.5v-7A2.5 2.5 0 0 1 4.5 6H7M10.5 6H12.5A2.5 2.5 0 0 1 15 8.5v2l6-3.5v10"/>'),
    end: SV('<path d="M3 14c5-5 13-5 18 0l-2.5 2.5-3-1.5v-2.5a10 10 0 0 0-7 0V15l-3 1.5z"/>'),
    gear: SV('<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>'),
    full: SV('<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>'),
    spk: SV('<path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>', 16),
    micS: SV('<path d="M3 3l18 18"/><path d="M9 9v2a3 3 0 0 0 5 2.2M15 9.3V6a3 3 0 0 0-5.9-.8M12 18v3"/>', 14)
  };

  /* ---------- media capture ---------- */
  function audioC(id, p) {
    var a = { echoCancellation: p.ec !== false, noiseSuppression: p.ns !== false, autoGainControl: true, channelCount: 1, sampleRate: { ideal: 48000 } };
    if (id) a.deviceId = { exact: id };
    return a;
  }
  function videoC(id) {
    var v = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
    if (id) v.deviceId = { exact: id }; else v.facingMode = "user";
    return v;
  }
  function hint(t) { try { t.contentHint = t.kind === "audio" ? "speech" : "motion"; } catch (e) {} }
  function stopStream(s) { if (s) s.getTracks().forEach(function (t) { t.stop(); }); }
  function mediaError(e, what) {
    var n = e && e.name;
    if (n === "NotAllowedError" || n === "SecurityError") return "Your browser is blocking the " + what + ". Click the lock icon next to the address, allow camera and microphone, then press Try again.";
    if (n === "NotFoundError" || n === "OverconstrainedError") return "No " + what + " was found. Plug one in or choose another below, then press Try again.";
    if (n === "NotReadableError" || n === "AbortError") return "The " + what + " is being used by another app or browser tab. Close it (Zoom, Teams, another tab) and press Try again.";
    return "Could not start the " + what + " (" + ((e && e.message) || e) + ").";
  }
  // Ask for mic + camera; if the camera fails keep the mic (audio is what matters); forget stale saved devices once.
  async function capture(L) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { L.error = "This browser cannot use the camera here. Open the page with https:// or on localhost."; return; }
    stopStream(L.stream); L.stream = null; L.error = ""; L.camNote = "";
    var gum = function (c) { return navigator.mediaDevices.getUserMedia(c); };
    for (var attempt = 0; attempt < 2; attempt++) {
      try { L.stream = await gum({ audio: audioC(L.micId, L), video: L.noCam ? false : videoC(L.camId) }); break; }
      catch (e1) {
        if (!L.noCam) {
          try { L.stream = await gum({ audio: audioC(L.micId, L), video: false }); L.camNote = mediaError(e1, "camera"); break; }
          catch (e2) { e1 = e2; }
        }
        if (attempt === 0 && (e1.name === "OverconstrainedError" || e1.name === "NotFoundError") && (L.micId || L.camId)) { L.micId = ""; L.camId = ""; continue; }
        L.error = mediaError(e1, "microphone"); break;
      }
    }
    if (L.stream) L.stream.getTracks().forEach(function (t) { hint(t); });
  }
  async function listDevices() {
    var out = { mic: [], cam: [], spk: [] };
    try {
      (await navigator.mediaDevices.enumerateDevices()).forEach(function (d) {
        var o = { id: d.deviceId, label: d.label || "" };
        if (d.kind === "audioinput") out.mic.push(o); else if (d.kind === "videoinput") out.cam.push(o); else if (d.kind === "audiooutput") out.spk.push(o);
      });
    } catch (e) {}
    return out;
  }
  function opts(list, cur, kind) {
    if (!list.length) return '<option value="">None found</option>';
    return list.map(function (d, i) { return '<option value="' + esc(d.id) + '"' + (d.id === cur ? " selected" : "") + ">" + esc(d.label || (kind + " " + (i + 1))) + "</option>"; }).join("");
  }
  var canSink = typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;

  /* ---------- audio level (meter + who is speaking) ---------- */
  var actx = null;
  function ctx() { if (!actx) { var A = window.AudioContext || window.webkitAudioContext; if (A) actx = new A(); } if (actx && actx.state === "suspended") actx.resume().catch(function () {}); return actx; }
  ["pointerdown", "keydown"].forEach(function (ev) { document.addEventListener(ev, function () { if (actx && actx.state === "suspended") actx.resume().catch(function () {}); }, true); });
  function level(stream, cb) { // calls cb(0..1) about 12 times a second; returns a stop function
    var c = ctx(); if (!c || !stream.getAudioTracks().length) return function () {};
    var src, an, buf, timer;
    try { src = c.createMediaStreamSource(new MediaStream(stream.getAudioTracks())); an = c.createAnalyser(); an.fftSize = 512; src.connect(an); buf = new Uint8Array(an.fftSize); } catch (e) { return function () {}; }
    timer = setInterval(function () {
      an.getByteTimeDomainData(buf); var sum = 0; for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; sum += v * v; }
      cb(Math.min(1, Math.sqrt(sum / buf.length) * 4.5));
    }, 80);
    return function () { clearInterval(timer); try { src.disconnect(); } catch (e) {} };
  }
  function wav() { // 0.7 s two-note chime for the speaker test
    var rate = 22050, n = Math.floor(rate * 0.7), b = new DataView(new ArrayBuffer(44 + n * 2));
    var w = function (o, s) { for (var i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); b.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, "data"); b.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) { var t = i / rate, f = t < 0.35 ? 660 : 880, env = Math.min(1, (t % 0.35) * 40) * Math.max(0, 1 - (t % 0.35) / 0.35); b.setInt16(44 + i * 2, Math.sin(2 * Math.PI * f * t) * env * 9000, true); }
    return URL.createObjectURL(new Blob([b], { type: "audio/wav" }));
  }
  var chimeUrl = null;
  function chime(sink) {
    try { chimeUrl = chimeUrl || wav(); var a = new Audio(chimeUrl); a.volume = 0.6; var go = function () { a.play().catch(function () {}); }; if (sink && a.setSinkId) a.setSinkId(sink).then(go, go); else go(); } catch (e) {}
  }

  /* ---------- the one full-screen layer for lobby + call ---------- */
  var root = null, call = null, lobbyState = null;
  function layer() {
    if (!root) { root = document.createElement("div"); root.className = "cc-root"; root.setAttribute("role", "dialog"); root.setAttribute("aria-label", "Video call"); document.body.appendChild(root); }
    root.classList.add("cc-open"); return root;
  }
  function closeLayer() { if (root) { root.classList.remove("cc-open"); root.innerHTML = ""; root.onclick = root.onchange = null; } var b = document.querySelector(".cf-join-row.cf-live"); if (b) b.classList.remove("cf-live"); }

  /* ================= LOBBY: check camera, mic and speaker before joining ================= */
  async function openLobby(o) {
    if (!SERVER) { toast("Video calls need the CareFlow server running (open it at http://localhost:3001)"); return; }
    if (call) { toast("You are already in a call"); return; }
    if (lobbyState) { if (lobbyState.stopMeter) lobbyState.stopMeter(); stopStream(lobbyState.stream); lobbyState = null; }
    var saved = store.get("prefs") || {};
    var L = lobbyState = {
      role: o.role, code: o.code, name: o.name || "", patient: o.patient || "", stream: null, micOff: false, camOff: false, noCam: false,
      micId: saved.micId || "", camId: saved.camId || "", spkId: saved.spkId || "", ns: saved.ns !== false, ec: saved.ec !== false, saver: !!saved.saver,
      stopMeter: null, quiet: 0
    };
    var host = o.role === "doctor";
    var link = base() + "#join=" + o.code + (o.patient ? "&name=" + encodeURIComponent(o.patient) : "");
    var r = layer();
    r.innerHTML =
      '<div class="cc-lobby"><div class="cc-lcard">' +
      '<div class="cc-prev"><video autoplay playsinline muted></video><div class="cc-ph"><span></span></div><div class="cc-msg" role="status"></div></div>' +
      '<div class="cc-lside">' +
      "<h1>" + (host ? "Ready to start your consultation?" : "Join your video consultation") + "</h1>" +
      '<p class="cc-sub">' + (host ? "Check your camera and microphone, then join. Share the code or link with your patient." : "No account or app needed. Check that you can see and hear yourself, then join.") + "</p>" +
      (host ? "" : '<label>Your name<input id="cc-name" value="' + esc(o.name) + '" placeholder="Your name" autocomplete="name"></label>') +
      '<label>Room code<input id="cc-code" value="' + esc(o.code) + '" placeholder="CF-K7M2QP" autocapitalize="characters"' + (host ? " readonly" : "") + "></label>" +
      '<div class="cc-meter" aria-label="Microphone level"><span class="cc-ico">' + I.mic.replace(/width="22" height="22"/, 'width="16" height="16"') + '</span><div class="cc-mbar"><i></i></div><small class="cc-mtxt">Say something…</small></div>' +
      '<label>Microphone<select id="cc-mic"></select></label>' +
      '<label>Camera<select id="cc-cam"></select></label>' +
      '<label class="cc-spkrow">Speaker<span class="cc-inline"><select id="cc-spk"></select><button type="button" class="cc-mini" id="cc-test">' + I.spk + " Test</button></span></label>" +
      '<div class="cc-toggles"><label class="cc-chk"><input type="checkbox" id="cc-ns"> Noise reduction</label><label class="cc-chk"><input type="checkbox" id="cc-ec"> Echo cancellation</label></div>' +
      '<p class="cc-tip">Tip: headphones give the clearest sound and stop echo.</p>' +
      '<div class="cc-lbtns"><button type="button" class="cc-tgl" id="cc-lmic" aria-label="Mute microphone"></button><button type="button" class="cc-tgl" id="cc-lcam" aria-label="Turn camera off"></button>' +
      '<button type="button" class="cc-join" id="cc-go">Join call</button></div>' +
      (host ? '<div class="cc-share"><button type="button" class="cf-btn" data-a="copycode">Copy code</button><button type="button" class="cf-btn" data-a="copy">Copy patient link</button><button type="button" class="cf-btn" data-a="wa">Send on WhatsApp</button></div>' : "") +
      '<button type="button" class="cc-link" id="cc-cancel">' + (host ? "Cancel" : "") + "</button>" +
      "</div></div></div>";
    var q = function (s) { return r.querySelector(s); };
    var prev = q(".cc-prev video"), msg = q(".cc-msg");
    var paint = function () {
      q("#cc-lmic").innerHTML = L.micOff ? I.micOff : I.mic; q("#cc-lmic").classList.toggle("cc-off", L.micOff); q("#cc-lmic").setAttribute("aria-label", L.micOff ? "Unmute microphone" : "Mute microphone");
      q("#cc-lcam").innerHTML = (L.camOff || L.noCam) ? I.camOff : I.cam; q("#cc-lcam").classList.toggle("cc-off", L.camOff || L.noCam); q("#cc-lcam").setAttribute("aria-label", L.camOff ? "Turn camera on" : "Turn camera off");
      q(".cc-prev").classList.toggle("cc-camoff", L.camOff || L.noCam || !(L.stream && L.stream.getVideoTracks().length));
      q(".cc-ph span").textContent = ((L.name || (host ? S.doctorName : "") || "?").trim().charAt(0) || "?").toUpperCase();
    };
    var fillDevices = async function () {
      var d = await listDevices();
      var cur = function (kind) { var t = L.stream && L.stream.getTracks().filter(function (x) { return x.kind === kind; })[0]; return t && t.getSettings ? t.getSettings().deviceId : ""; };
      L.micId = L.micId || cur("audio"); L.camId = L.camId || cur("video");
      q("#cc-mic").innerHTML = opts(d.mic, L.micId, "Microphone"); q("#cc-cam").innerHTML = opts(d.cam, L.camId, "Camera");
      if (canSink) q("#cc-spk").innerHTML = opts(d.spk, L.spkId, "Speaker"); else q(".cc-spkrow").style.display = "none";
      q("#cc-ns").checked = L.ns; q("#cc-ec").checked = L.ec;
    };
    var start = async function () {
      if (L.stopMeter) { L.stopMeter(); L.stopMeter = null; }
      msg.textContent = "Starting camera and microphone…"; msg.classList.add("cc-show"); q("#cc-go").disabled = true;
      await capture(L);
      if (lobbyState !== L) { stopStream(L.stream); return; }
      if (L.error) { msg.innerHTML = esc(L.error) + '<br><button type="button" class="cc-mini" id="cc-retry">Try again</button>'; msg.classList.add("cc-show", "cc-err"); prev.srcObject = null; q("#cc-go").disabled = true; paint(); await fillDevices(); var rb = q("#cc-retry"); if (rb) rb.onclick = start; return; }
      msg.classList.remove("cc-err"); if (L.camNote) { msg.textContent = L.camNote + " You can still join with audio only."; msg.classList.add("cc-show"); } else msg.classList.remove("cc-show");
      L.noCam = !L.stream.getVideoTracks().length;
      L.stream.getAudioTracks().forEach(function (t) { t.enabled = !L.micOff; }); L.stream.getVideoTracks().forEach(function (t) { t.enabled = !L.camOff; });
      prev.srcObject = L.stream; prev.play().catch(function () {});
      q("#cc-go").disabled = false; paint(); await fillDevices();
      L.quiet = 0;
      L.stopMeter = level(L.stream, function (v) {
        var bar = q(".cc-mbar i"); if (!bar) return; bar.style.width = (L.micOff ? 0 : Math.round(v * 100)) + "%";
        var t = q(".cc-mtxt"); if (L.micOff) { t.textContent = "Microphone is muted"; return; }
        L.quiet = v > 0.04 ? 0 : L.quiet + 1;
        t.textContent = v > 0.04 ? "Sounds good" : (L.quiet > 62 ? "We can't hear you. Check the microphone above." : "Say something…");
        t.classList.toggle("cc-warn", L.quiet > 62 && !L.micOff);
      });
    };
    var teardown = function () { if (L.stopMeter) L.stopMeter(); stopStream(L.stream); lobbyState = null; };
    q("#cc-lmic").onclick = function () { L.micOff = !L.micOff; if (L.stream) L.stream.getAudioTracks().forEach(function (t) { t.enabled = !L.micOff; }); paint(); };
    q("#cc-lcam").onclick = function () { if (L.noCam) { L.noCam = false; L.camOff = false; return start(); } L.camOff = !L.camOff; if (L.stream) L.stream.getVideoTracks().forEach(function (t) { t.enabled = !L.camOff; }); paint(); };
    q("#cc-mic").onchange = function (e) { L.micId = e.target.value; start(); };
    q("#cc-cam").onchange = function (e) { L.camId = e.target.value; L.noCam = false; start(); };
    q("#cc-spk").onchange = function (e) { L.spkId = e.target.value; if (prev.setSinkId) prev.setSinkId(L.spkId).catch(function () {}); };
    q("#cc-ns").onchange = function (e) { L.ns = e.target.checked; start(); };
    q("#cc-ec").onchange = function (e) { L.ec = e.target.checked; start(); };
    q("#cc-test").onclick = function () { chime(L.spkId); };
    q("#cc-cancel").onclick = function () { teardown(); closeLayer(); };
    if (!host) q("#cc-cancel").style.display = "none";
    r.onclick = function (e) {
      var a = e.target.getAttribute && e.target.getAttribute("data-a");
      if (a === "copycode") copy(o.code); if (a === "copy") copy(link);
      if (a === "wa") window.open("https://wa.me/?text=" + encodeURIComponent("Join your video consultation with " + S.doctorName + ": " + link + " (room code " + o.code + ")"), "_blank", "noopener");
    };
    q("#cc-go").onclick = function () {
      var nm = host ? S.doctorName : (q("#cc-name").value.trim() || "Patient");
      var cd = normCode(q("#cc-code").value); if (!cd) return toast("Enter the room code from your message");
      store.set("prefs", { micId: L.micId, camId: L.camId, spkId: L.spkId, ns: L.ns, ec: L.ec, saver: L.saver });
      if (L.stopMeter) L.stopMeter(); lobbyState = null;
      var stream = L.stream; prev.srcObject = null;
      beginCall({ role: o.role, code: cd, name: nm, patient: o.patient, stream: stream, micOff: L.micOff, camOff: L.camOff || L.noCam, micId: L.micId, camId: L.camId, spkId: L.spkId, ns: L.ns, ec: L.ec, saver: L.saver });
    };
    paint(); start();
  }

  /* ================= THE CALL ================= */
  var NET = { good: "Good connection", fair: "Fair connection", poor: "Weak connection" };
  function beginCall(o) {
    var r = layer(), host = o.role === "doctor";
    var link = base() + "#join=" + o.code + (o.patient ? "&name=" + encodeURIComponent(o.patient) : "");
    r.innerHTML =
      '<div class="cc-call"><div class="cc-top"><h2>Video consultation' + (o.patient ? " — " + esc(o.patient) : "") + '</h2><span class="cc-timer" aria-label="Call time">00:00</span>' +
      '<span class="cc-q" data-q="wait"><i></i><span>Connecting…</span></span>' +
      '<span class="cc-chip">Room <b>' + esc(o.code) + "</b></span>" +
      (host ? '<button type="button" class="cc-pill" data-a="copycode">Copy code</button><button type="button" class="cc-pill" data-a="copy">Copy patient link</button><button type="button" class="cc-pill" data-a="wa">WhatsApp</button>' : "") +
      '</div><div class="cc-banner" role="status" hidden></div>' +
      '<div class="cc-stage" data-n="1"></div>' +
      '<div class="cc-waiting"><b>Waiting for ' + (host ? "your patient" : "the doctor") + " to join…</b><span>" + (host ? "Share the room code or link above." : "They will appear here as soon as they join.") + "</span></div>" +
      '<div class="cc-pop" hidden></div>' +
      '<div class="cc-controls"><button type="button" class="cc-round" data-c="mic"></button><button type="button" class="cc-round" data-c="cam"></button><button type="button" class="cc-round cc-plain" data-c="set" aria-label="Audio and video settings" title="Settings">' + I.gear + '</button><button type="button" class="cc-round cc-plain cc-fsb" data-c="full" aria-label="Full screen" title="Full screen">' + I.full + '</button><button type="button" class="cc-round cc-hang" data-c="end" aria-label="Leave call" title="Leave call">' + I.end + "</button></div></div>";
    var C = call = {
      o: o, code: o.code, name: o.name, id: null, local: o.stream, peers: {}, names: {}, ice: [], es: null, micOff: o.micOff, camOff: o.camOff,
      ns: o.ns, ec: o.ec, pref: o.saver ? "low" : "auto", level: 0, poor: 0, good: 0, started: Date.now(), timers: [], stage: r.querySelector(".cc-stage"), r: r, spkId: o.spkId, lock: null, offline: false
    };
    var q = function (s) { return r.querySelector(s); };
    if (!C.local) C.local = new MediaStream();
    C.local.getTracks().forEach(hint);
    tile("me", o.name, C.local, true);
    refreshButtons(); layout();
    // wake lock so the screen does not sleep during the call
    try { if (navigator.wakeLock) navigator.wakeLock.request("screen").then(function (l) { C.lock = l; }, function () {}); } catch (e) {}
    C.timers.push(setInterval(function () { var s = Math.floor((Date.now() - C.started) / 1000); q(".cc-timer").textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); }, 1000));
    C.timers.push(setInterval(pollStats, 2000));
    C.stopMine = level(C.local, function (v) { speaking("me", v); });
    r.onclick = function (e) {
      var t = e.target.closest && e.target.closest("[data-c],[data-a]"); if (!t) { if (!e.target.closest(".cc-pop")) closePop(); return; }
      var a = t.getAttribute("data-a"), c = t.getAttribute("data-c");
      if (a === "copycode") copy(o.code); if (a === "copy") copy(link);
      if (a === "wa") window.open("https://wa.me/?text=" + encodeURIComponent("Join your video consultation with " + S.doctorName + ": " + link + " (room code " + o.code + ")"), "_blank", "noopener");
      if (c === "mic") toggleMic(); if (c === "cam") toggleCam(); if (c === "set") togglePop(); if (c === "end") endCall(true);
      if (c === "full") { if (document.fullscreenElement) document.exitFullscreen(); else if (r.requestFullscreen) r.requestFullscreen().catch(function () {}); }
    };
    document.addEventListener("keydown", onKey); window.addEventListener("online", onOnline); window.addEventListener("offline", onOffline);
    connect();
  }
  function onKey(e) {
    if (!call || /INPUT|SELECT|TEXTAREA/.test((e.target.tagName || ""))) return;
    if (e.key === "m" || e.key === "M") toggleMic(); if (e.key === "v" || e.key === "V") toggleCam();
  }
  function onOffline() { if (!call) return; call.offline = true; banner("You are offline. Trying to reconnect…", "warn"); }
  function onOnline() { if (!call) return; call.offline = false; banner(""); Object.keys(call.peers).forEach(function (id) { try { call.peers[id].pc.restartIce(); } catch (e) {} }); }
  function banner(t, kind) { if (!call) return; var b = call.r.querySelector(".cc-banner"); b.hidden = !t; b.textContent = t || ""; b.className = "cc-banner" + (kind ? " cc-" + kind : ""); }

  /* ----- join the room, then talk to each person ----- */
  function connect() {
    var C = call;
    post("/api/rtc/join", { room: C.code, name: C.name }).then(function (r) {
      if (call !== C) return;
      if (!r.ok) { toast(r.body.error || "Could not join"); endCall(false); return; }
      C.id = r.body.peer; C.ice = r.body.iceServers || [];
      var existing = r.body.peers;
      var es = C.es = new EventSource("/api/rtc/events?room=" + encodeURIComponent(C.code) + "&peer=" + C.id);
      var first = true;
      es.addEventListener("open", function () {
        if (!first) { banner(""); return; } first = false;
        existing.forEach(function (p) { C.names[p.id] = p.name; makePeer(p.id); });
      });
      es.addEventListener("peer-joined", function (e) { var p = JSON.parse(e.data); C.names[p.id] = p.name; makePeer(p.id); chime(C.spkId); });
      es.addEventListener("peer-left", function (e) { dropPeer(JSON.parse(e.data).id); });
      es.addEventListener("signal", function (e) { onSignal(JSON.parse(e.data)); });
      es.onerror = function () { if (call !== C) return; if (es.readyState === 2) { banner("Lost connection to the server. Please leave and rejoin.", "err"); } else banner("Reconnecting to the server…", "warn"); };
    }).catch(function (err) { toast("Could not start the call (" + (err && err.message || err) + ")"); endCall(false); });
  }
  function signal(to, data) { post("/api/rtc/signal", { room: call.code, peer: call.id, to: to, data: data }).catch(function () {}); }
  function myState() { return { mic: !call.micOff, cam: !call.camOff && !!call.local.getVideoTracks().length, paused: call.level >= 2 }; }
  function sendState(to) { var s = { state: myState() }; if (to) signal(to, s); else Object.keys(call.peers).forEach(function (id) { signal(id, s); }); }

  // "Perfect negotiation": both sides may offer at the same time and it still works out (no stuck or one-way calls).
  function makePeer(id) {
    var C = call; if (C.peers[id]) return C.peers[id];
    var pc = new RTCPeerConnection({ iceServers: C.ice, iceCandidatePoolSize: 2 });
    var P = C.peers[id] = { id: id, pc: pc, polite: C.id < id, making: false, ignore: false, queue: [], chain: Promise.resolve(), stream: new MediaStream(), q: "wait", prev: null, down: null, restartTimer: null };
    C.local.getTracks().forEach(function (t) { pc.addTrack(t, C.local); });
    pc.onnegotiationneeded = function () {
      P.making = true;
      pc.setLocalDescription().then(function () { signal(id, { sdp: pc.localDescription }); }).catch(function () {}).then(function () { P.making = false; });
    };
    pc.onicecandidate = function (e) { if (e.candidate) signal(id, { candidate: e.candidate }); };
    pc.ontrack = function (e) {
      if (e.streams && e.streams[0] && e.streams[0] !== P.stream) { e.streams[0].onaddtrack = function () { tile(id, C.names[id], e.streams[0], false); }; P.stream = e.streams[0]; }
      else if (!e.streams || !e.streams[0]) P.stream.addTrack(e.track);
      tile(id, C.names[id], P.stream, false);
      if (e.track.kind === "audio" && !P.stopLevel) P.stopLevel = level(P.stream, function (v) { speaking(id, v); });
      e.track.onunmute = function () { tile(id, C.names[id], P.stream, false); };
    };
    pc.onsignalingstatechange = function () { if (pc.signalingState === "stable") tune(P); };
    pc.onconnectionstatechange = function () {
      var s = pc.connectionState; clearTimeout(P.restartTimer);
      if (s === "connected") { tune(P); sendState(id); }
      if (s === "disconnected") P.restartTimer = setTimeout(function () { if (call === C && C.peers[id] === P && pc.connectionState !== "connected") { try { pc.restartIce(); } catch (e) {} } }, 3000);
      if (s === "failed") { try { pc.restartIce(); } catch (e) {} setQ(id, "poor", "Reconnecting…"); }
    };
    tile(id, C.names[id], P.stream, false);
    layout(); applyPref(); sendState(id);
    return P;
  }
  function onSignal(m) {
    var C = call; if (!C) return;
    var id = m.from, d = m.data || {};
    if (C.names[id] === undefined && !C.peers[id]) return; // not someone we know is in this room
    var P = C.peers[id] || makePeer(id), pc = P.pc;
    P.chain = P.chain.then(async function () {
      if (call !== C || !C.peers[id]) return;
      if (d.state) { P.remote = d.state; tile(id, C.names[id], P.stream, false); return; }
      if (d.sdp) {
        var clash = d.sdp.type === "offer" && (P.making || pc.signalingState !== "stable");
        P.ignore = !P.polite && clash; if (P.ignore) return;
        await pc.setRemoteDescription(d.sdp);
        P.queue.splice(0).forEach(function (c) { pc.addIceCandidate(c).catch(function () {}); });
        if (d.sdp.type === "offer") { await pc.setLocalDescription(); signal(id, { sdp: pc.localDescription }); }
      } else if (d.candidate) {
        if (!pc.remoteDescription) P.queue.push(d.candidate); else try { await pc.addIceCandidate(d.candidate); } catch (e) { if (!P.ignore) throw e; }
      }
    }).catch(function () {});
  }
  function dropPeer(id) {
    var C = call; if (!C) return; var P = C.peers[id];
    if (P) { clearTimeout(P.restartTimer); if (P.stopLevel) P.stopLevel(); try { P.pc.close(); } catch (e) {} delete C.peers[id]; }
    delete C.names[id];
    var t = C.stage.querySelector('[data-p="' + id + '"]'); if (t) t.remove();
    layout(); applyPref(); refreshQ();
  }

  /* ----- sound and picture settings sent to the network layer ----- */
  function videoPlan() {
    var n = Object.keys(call.peers).length, bitrate = n <= 1 ? 1500e3 : n === 2 ? 800e3 : 500e3, scale = n >= 3 ? 1.5 : 1, fps = 30, active = true;
    if (call.level >= 1 || call.pref === "low") { bitrate = Math.min(bitrate, 350e3); scale = 2; fps = 20; }
    if (call.level >= 2) active = false;
    return { maxBitrate: bitrate, scaleResolutionDownBy: scale, maxFramerate: fps, active: active };
  }
  function tune(P) {
    var plan = videoPlan();
    P.pc.getSenders().forEach(function (s) {
      if (!s.track || !s.getParameters) return;
      try {
        var p = s.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        var e = p.encodings[0];
        if (s.track.kind === "audio") { e.maxBitrate = 48000; e.priority = "high"; e.networkPriority = "high"; }
        else { e.maxBitrate = plan.maxBitrate; e.scaleResolutionDownBy = plan.scaleResolutionDownBy; e.maxFramerate = plan.maxFramerate; e.active = plan.active; e.priority = "low"; e.networkPriority = "low"; p.degradationPreference = "maintain-framerate"; }
        s.setParameters(p).catch(function () {});
      } catch (e) {}
    });
  }
  function applyPref() { if (!call) return; Object.keys(call.peers).forEach(function (id) { tune(call.peers[id]); }); }

  /* ----- how good is the connection? lower video first, keep the voice clear ----- */
  function pollStats() {
    var C = call; if (!C) return; var ids = Object.keys(C.peers); var worstOut = 0;
    Promise.all(ids.map(function (id) {
      var P = C.peers[id]; if (!P) return null;
      return P.pc.getStats().then(function (rep) {
        var rtt = null, outLoss = 0, jitter = 0, avail = null, recv = 0, lost = 0;
        rep.forEach(function (x) {
          if (x.type === "candidate-pair" && x.state === "succeeded" && (x.nominated || x.selected)) { if (x.currentRoundTripTime != null) rtt = x.currentRoundTripTime; if (x.availableOutgoingBitrate != null) avail = x.availableOutgoingBitrate; }
          else if (x.type === "remote-inbound-rtp") { outLoss = Math.max(outLoss, x.fractionLost || 0); }
          else if (x.type === "inbound-rtp") { recv += x.packetsReceived || 0; lost += Math.max(0, x.packetsLost || 0); jitter = Math.max(jitter, x.jitter || 0); }
        });
        var dRecv = recv - (P.prevRecv || 0), dLost = lost - (P.prevLost || 0); P.prevRecv = recv; P.prevLost = lost;
        var inLoss = dRecv + dLost > 20 ? dLost / (dRecv + dLost) : 0;
        var bad = (rtt != null && rtt > 0.6) || outLoss > 0.12 || inLoss > 0.12 || (avail != null && avail < 150e3 && P.pc.connectionState === "connected");
        var mid = (rtt != null && rtt > 0.3) || outLoss > 0.04 || inLoss > 0.04 || jitter > 0.06;
        var st = P.pc.connectionState === "connected" ? (bad ? "poor" : mid ? "fair" : "good") : (P.pc.connectionState === "failed" ? "poor" : "wait");
        var tip = rtt != null ? Math.round(rtt * 1000) + " ms delay · " + Math.round(Math.max(inLoss, outLoss) * 100) + "% lost" : "";
        setQ(id, st, st === "wait" ? "Connecting…" : (NET[st] + (tip ? " (" + tip + ")" : "")));
        P.out = bad ? 2 : mid ? 1 : 0; worstOut = Math.max(worstOut, P.out);
      }).catch(function () {});
    })).then(function () {
      if (call !== C) return; refreshQ();
      if (!ids.length) return;
      if (worstOut === 2) { C.poor++; C.good = 0; } else if (worstOut === 0) { C.good++; C.poor = 0; } else { C.poor = 0; C.good = 0; }
      var before = C.level;
      if (C.poor >= 2 && C.level < 2) { C.level++; C.poor = 0; }
      if (C.good >= 5 && C.level > 0) { C.level--; C.good = 0; }
      if (C.level !== before) {
        applyPref(); sendState();
        banner(C.level === 2 ? "Weak connection. Your video is paused so your voice stays clear. It resumes by itself when the network recovers." : C.level === 1 ? "Weak connection. Video quality lowered to keep the audio clear." : "", C.level ? "warn" : "");
        refreshButtons(); var me = C.stage.querySelector('[data-p="me"]'); if (me) me.classList.toggle("cc-camoff", C.camOff || C.level >= 2);
      }
    });
  }
  function setQ(id, q, tip) {
    var P = call && call.peers[id]; if (P) P.q = q;
    var t = call && call.stage.querySelector('[data-p="' + id + '"] .cc-sig'); if (t) { t.setAttribute("data-q", q); t.title = tip || ""; t.setAttribute("aria-label", tip || ""); }
  }
  function refreshQ() {
    if (!call) return; var ids = Object.keys(call.peers), rank = { wait: 0, good: 1, fair: 2, poor: 3 }, w = "wait";
    ids.forEach(function (id) { if (rank[call.peers[id].q] > rank[w] || (w === "wait" && call.peers[id].q !== "wait")) w = call.peers[id].q; });
    var chip = call.r.querySelector(".cc-q"); chip.setAttribute("data-q", w);
    chip.querySelector("span").textContent = !ids.length ? "Waiting" : w === "wait" ? "Connecting…" : NET[w];
    call.r.querySelector(".cc-waiting").style.display = ids.length ? "none" : "";
  }

  /* ----- tiles and layout ----- */
  function tile(id, label, stream, mine) {
    var st = call.stage, t = st.querySelector('[data-p="' + id + '"]');
    if (!t) {
      t = document.createElement("div"); t.className = "cc-tile"; t.setAttribute("data-p", id);
      t.innerHTML = '<video autoplay playsinline></video><div class="cc-ph"><span></span></div><span class="cc-name"></span><span class="cc-mutei" hidden>' + I.micS + '</span><span class="cc-sig" data-q="wait"><i></i><i></i><i></i></span><button type="button" class="cc-sound" hidden>Tap to hear</button>';
      st.appendChild(t);
      t.querySelector("video").addEventListener("playing", function () { t.querySelector(".cc-sound").hidden = true; });
      t.querySelector(".cc-sound").onclick = function () { var v = t.querySelector("video"); v.muted = false; v.play().then(function () { t.querySelector(".cc-sound").hidden = true; }); };
    }
    var v = t.querySelector("video"); v.muted = !!mine; v.classList.toggle("cc-mirror", !!mine);
    if (stream && v.srcObject !== stream) { v.srcObject = stream; v.play().catch(function (err) { if (!mine && err && err.name === "NotAllowedError") t.querySelector(".cc-sound").hidden = false; }); }
    if (!mine && canSink && call.spkId && v.setSinkId && v.sinkId !== call.spkId) v.setSinkId(call.spkId).catch(function () {});
    t.querySelector(".cc-name").textContent = (label || "Guest") + (mine ? " (you)" : "");
    t.querySelector(".cc-ph span").textContent = ((label || "?").trim().charAt(0) || "?").toUpperCase();
    if (mine) { t.classList.toggle("cc-camoff", call.camOff || call.level >= 2); t.querySelector(".cc-sig").style.display = "none"; t.querySelector(".cc-mutei").hidden = !call.micOff; }
    else {
      var P = call.peers[id], rs = P && P.remote;
      var hasVideo = stream && stream.getVideoTracks().some(function (k) { return k.readyState === "live"; });
      t.classList.toggle("cc-camoff", !hasVideo || (rs && (rs.cam === false || rs.paused)));
      t.querySelector(".cc-mutei").hidden = !(rs && rs.mic === false);
    }
    return t;
  }
  function layout() {
    var n = call.stage.querySelectorAll(".cc-tile").length; call.stage.setAttribute("data-n", n); refreshQ();
  }
  function speaking(id, v) {
    var t = call && call.stage.querySelector('[data-p="' + id + '"]'); if (!t) return;
    var on = v > 0.08 && !(id === "me" && call.micOff); t.classList.toggle("cc-speaking", on);
  }

  /* ----- controls ----- */
  function refreshButtons() {
    if (!call) return; var r = call.r, mic = r.querySelector('[data-c="mic"]'), cam = r.querySelector('[data-c="cam"]'), noCam = !call.local.getVideoTracks().length;
    var set = function (b, off, on, offI, onL, offL) { b.innerHTML = off ? offI : on; b.classList.toggle("cc-off", off); b.title = off ? offL : onL; b.setAttribute("aria-label", b.title); b.setAttribute("aria-pressed", off ? "true" : "false"); };
    set(mic, call.micOff, I.mic, I.micOff, "Mute microphone (M)", "Unmute microphone (M)");
    set(cam, call.camOff || noCam, I.cam, I.camOff, "Turn camera off (V)", noCam ? "Turn camera on" : "Turn camera on (V)");
  }
  function toggleMic() {
    if (!call) return; call.micOff = !call.micOff;
    call.local.getAudioTracks().forEach(function (t) { t.enabled = !call.micOff; });
    refreshButtons(); tile("me", call.name, call.local, true); sendState();
  }
  function toggleCam() {
    if (!call) return;
    if (!call.local.getVideoTracks().length) { swap("video", call.o.camId).then(function () { call.camOff = false; refreshButtons(); tile("me", call.name, call.local, true); sendState(); }).catch(function (e) { toast(mediaError(e, "camera")); }); return; }
    call.camOff = !call.camOff; call.local.getVideoTracks().forEach(function (t) { t.enabled = !call.camOff; });
    refreshButtons(); tile("me", call.name, call.local, true); sendState();
  }
  // Switch microphone or camera while in the call (no need to hang up)
  async function swap(kind, id) {
    var C = call, c = kind === "audio" ? { audio: audioC(id, C) } : { video: videoC(id) };
    var ns = await navigator.mediaDevices.getUserMedia(c), nt = ns.getTracks()[0]; hint(nt);
    var old = C.local.getTracks().filter(function (t) { return t.kind === kind; })[0];
    nt.enabled = kind === "audio" ? !C.micOff : !C.camOff;
    if (old) { C.local.removeTrack(old); old.stop(); } C.local.addTrack(nt);
    Object.keys(C.peers).forEach(function (pid) {
      var pc = C.peers[pid].pc, s = pc.getSenders().filter(function (x) { return x.track && x.track.kind === kind; })[0];
      if (s) s.replaceTrack(nt).then(function () { tune(C.peers[pid]); }); else pc.addTrack(nt, C.local);
    });
    if (kind === "audio") { if (C.stopMine) C.stopMine(); C.stopMine = level(C.local, function (v) { speaking("me", v); }); }
    var tv = C.stage.querySelector('[data-p="me"] video'); if (tv) { tv.srcObject = null; tv.srcObject = C.local; }
    refreshButtons();
  }
  function closePop() { if (call) { var p = call.r.querySelector(".cc-pop"); p.hidden = true; } }
  async function togglePop() {
    var p = call.r.querySelector(".cc-pop"); if (!p.hidden) { p.hidden = true; return; }
    var d = await listDevices(), C = call;
    var cur = function (kind) { var t = C.local.getTracks().filter(function (x) { return x.kind === kind; })[0]; return t && t.getSettings ? t.getSettings().deviceId : ""; };
    p.innerHTML = '<h3>Audio and video settings</h3><label>Microphone<select data-s="mic">' + opts(d.mic, cur("audio"), "Microphone") + "</select></label>" +
      '<label>Camera<select data-s="cam">' + opts(d.cam, cur("video"), "Camera") + "</select></label>" +
      (canSink ? '<label>Speaker<select data-s="spk">' + opts(d.spk, C.spkId, "Speaker") + "</select></label>" : "") +
      '<label class="cc-chk"><input type="checkbox" data-s="ns"' + (C.ns ? " checked" : "") + '> Noise reduction</label><label class="cc-chk"><input type="checkbox" data-s="ec"' + (C.ec ? " checked" : "") + '> Echo cancellation</label>' +
      '<label class="cc-chk"><input type="checkbox" data-s="saver"' + (C.pref === "low" ? " checked" : "") + '> Data saver (lower video quality)</label>' +
      '<button type="button" class="cc-mini" data-s="test">' + I.spk + " Test speaker</button>";
    p.hidden = false;
    p.onchange = function (e) {
      var k = e.target.getAttribute("data-s"), v = e.target.type === "checkbox" ? e.target.checked : e.target.value;
      var save = function () { store.set("prefs", { micId: cur("audio"), camId: cur("video"), spkId: C.spkId, ns: C.ns, ec: C.ec, saver: C.pref === "low" }); };
      if (k === "mic") swap("audio", v).then(save).catch(function (er) { toast(mediaError(er, "microphone")); });
      if (k === "cam") swap("video", v).then(save).catch(function (er) { toast(mediaError(er, "camera")); });
      if (k === "spk") { C.spkId = v; C.stage.querySelectorAll("video").forEach(function (x) { if (x.setSinkId && !x.muted) x.setSinkId(v).catch(function () {}); }); save(); }
      if (k === "ns" || k === "ec") { if (k === "ns") C.ns = v; else C.ec = v; var at = C.local.getAudioTracks()[0]; (at && at.applyConstraints ? at.applyConstraints(audioC("", C)).catch(function () { return swap("audio", cur("audio")); }) : swap("audio", cur("audio"))).then(save); }
      if (k === "saver") { C.pref = v ? "low" : "auto"; applyPref(); save(); }
    };
    p.onclick = function (e) { if (e.target.closest("[data-s=test]")) chime(C.spkId); };
  }

  /* ----- leaving ----- */
  function endCall(manual) {
    var C = call; if (!C) return; call = null;
    try { navigator.sendBeacon("/api/rtc/leave", JSON.stringify({ room: C.code, peer: C.id })); } catch (e) {}
    if (C.es) C.es.close();
    C.timers.forEach(clearInterval); if (C.stopMine) C.stopMine();
    Object.keys(C.peers).forEach(function (k) { var P = C.peers[k]; clearTimeout(P.restartTimer); if (P.stopLevel) P.stopLevel(); try { P.pc.close(); } catch (e) {} });
    stopStream(C.local);
    try { if (C.lock) C.lock.release(); } catch (e) {}
    document.removeEventListener("keydown", onKey); window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline);
    try { if (document.fullscreenElement) document.exitFullscreen(); } catch (e) {}
    if (C.o.role === "patient") {
      root.innerHTML = '<div class="cc-lobby"><div class="cc-lcard cc-bye"><div class="cc-lside"><h1>' + (manual ? "You left the call" : "Could not stay in the call") + '</h1><p class="cc-sub">' + (manual ? "Left by mistake? You can rejoin with the same room." : "Check your connection and try again.") + '</p><div class="cc-lbtns"><button type="button" class="cc-join" id="cc-rejoin">Rejoin call</button></div></div></div></div>';
      root.querySelector("#cc-rejoin").onclick = function () { openLobby({ role: "patient", code: C.code, name: C.name }); };
    } else closeLayer();
  }
  window.addEventListener("pagehide", function () { if (call) { try { navigator.sendBeacon("/api/rtc/leave", JSON.stringify({ room: call.code, peer: call.id })); } catch (e) {} } });

  /* ---------- what the dashboard uses ---------- */
  window.CareFlowCall = {
    configure: function (c) { if (c.publicUrl) S.publicUrl = c.publicUrl; if (c.doctorName) S.doctorName = c.doctorName; },
    // Doctor: open the pre-call check for this room (new code if none given).
    openDoctor: function (code, patient) { openLobby({ role: "doctor", code: normCode(code) || ("CF-" + rnd(6)), name: S.doctorName, patient: patient || "" }); },
    // Patient: opened from the link in the SMS / WhatsApp message.
    openPatient: function (code, name) {
      window.__cfPatient = true; var rt = document.getElementById("root"); if (rt) rt.style.display = "none";
      openLobby({ role: "patient", code: normCode(code) || String(code || ""), name: name || "" });
    },
    isInCall: function () { return !!call; }
  };
})();
