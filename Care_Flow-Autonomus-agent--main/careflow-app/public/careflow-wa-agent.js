/* CareFlow add-on: "Enable auto-reply" on the WhatsApp card (Integrations page).
   Turning it on wakes the Instabox machine through the server; the server holds the Instabox key. */
(function () {
  "use strict";
  if (location.protocol !== "http:" && location.protocol !== "https:") return;
  var st = null, busy = false, note = "", timer = null;

  function api(path, method) {
    return fetch(path, { method: method || "GET", headers: { "Content-Type": "application/json" }, body: method === "POST" ? "{}" : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._ok = r.ok; return j; }); });
  }
  function fmt(n) { n = String(n || ""); return n.length === 12 ? "+" + n.slice(0, 2) + " " + n.slice(2, 7) + " " + n.slice(7) : "+" + n; }
  function machineLabel(m) {
    if (!m || m === "not-configured") return "Instabox not set up";
    if (/running|started|active/.test(m)) return "Machine running";
    if (/paus|suspend|stop/.test(m)) return "Machine asleep";
    if (/start|resum|boot|wak|pending/.test(m)) return "Machine waking…";
    return "Machine: " + m;
  }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function html() {
    var on = !!(st && st.enabled), num = st ? st.number : "919003325936";
    var link = st ? st.link : "https://wa.me/" + num;
    return '<div class="cf-wa-head"><strong>Auto-reply agent</strong>' +
      '<span class="cf-wa-pill ' + (on ? "cf-wa-on" : "cf-wa-off") + '">' + (on ? "On" : "Off") + "</span></div>" +
      '<p class="cf-wa-sub">' + (st ? esc(machineLabel(st.machine)) : "Checking…") + "</p>" +
      '<button type="button" class="cf-wa-btn ' + (on ? "cf-wa-btn-off" : "") + '" data-cf-wa="toggle"' + (busy ? " disabled" : "") + ">" +
      (busy ? "Please wait…" : on ? "Turn auto-reply off" : "Enable auto-reply") + "</button>" +
      (note ? '<p class="cf-wa-note" role="status">' + esc(note) + "</p>" : "") +
      '<p class="cf-wa-sub">Patients message the clinic agent on <a href="' + esc(link) + '" target="_blank" rel="noopener noreferrer">' + esc(fmt(num)) + "</a></p>";
  }

  function render() { var b = document.getElementById("cf-wa-agent"); if (b) b.innerHTML = html(); }

  function refresh() { return api("/api/wa-agent/status").then(function (j) { if (j && typeof j.enabled === "boolean") { st = j; render(); } }).catch(function () {}); }

  function toggle(forceOn) {
    if (busy) return;
    var turningOn = forceOn === true || !(st && st.enabled);
    busy = true; note = ""; render();
    api(turningOn ? "/api/wa-agent/enable" : "/api/wa-agent/disable", "POST").then(function (j) {
      note = j.error || j.message || "";
      if (typeof j.enabled === "boolean") st = j;
    }).catch(function () { note = "Could not reach the server."; }).then(function () {
      busy = false; render();
      refresh();
      if (turningOn) { var n = 0, t = setInterval(function () { refresh(); if (++n > 8 || (st && /running/.test(st.machine))) clearInterval(t); }, 4000); }
    });
  }

  function inject() {
    var cards = document.querySelectorAll("article.integration-card");
    for (var i = 0; i < cards.length; i++) {
      var h = cards[i].querySelector("h2");
      if (!h || h.textContent.trim() !== "WhatsApp" || cards[i].querySelector("#cf-wa-agent")) continue;
      var box = document.createElement("div");
      box.id = "cf-wa-agent"; box.className = "cf-wa-agent";
      cards[i].appendChild(box);
      box.innerHTML = html();
      box.addEventListener("click", function (e) { if (e.target.closest && e.target.closest('[data-cf-wa="toggle"]')) toggle(); });
      refresh();
      if (!timer) timer = setInterval(function () { if (document.getElementById("cf-wa-agent")) refresh(); }, 15000);
    }
  }

  // The card's own "Open WhatsApp Web" button only works with a local browser; on the web server it should start the agent instead.
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("article.integration-card .integration-action");
    if (!b) return;
    var h = b.closest("article").querySelector("h2");
    if (!h || h.textContent.trim() !== "WhatsApp") return;
    e.preventDefault(); e.stopPropagation();
    toggle(true); // wake the InstaBox machine and switch auto-reply on
  }, true);

  function boot() { inject(); new MutationObserver(inject).observe(document.body, { childList: true, subtree: true }); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
