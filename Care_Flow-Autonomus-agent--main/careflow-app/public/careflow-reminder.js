/* Integrations > Reminder agent: scheduled and manual reminder calls. */
(function () {
  var box, timer;
  function el(tag, text, css) { var e = document.createElement(tag); if (text) e.textContent = text; if (css) e.style.cssText = css; return e; }
  function post(body) {
    return fetch("/api/reminders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); }).then(function (j) { box.msg.textContent = j.message || j.error || ""; load(); })
      .catch(function () { box.msg.textContent = "Could not reach the server."; });
  }
  function button(text, fn) { var b = el("button", text, "padding:6px 12px;border:0;border-radius:8px;background:#368b7c;color:#fff;cursor:pointer"); b.type = "button"; b.onclick = fn; return b; }
  function load() {
    fetch("/api/reminders").then(function (r) { return r.json(); }).then(function (j) {
      box.auto.checked = j.auto;
      box.info.textContent = "Calls go " + j.before + " minutes before each appointment." + (j.ready ? "" : " Reminder agent is not set up on the server.");
      box.list.textContent = "";
      if (!j.items.length) box.list.append(el("p", "No upcoming reminders."));
      j.items.forEach(function (i) {
        var row = el("div", "", "display:flex;gap:10px;align-items:center;justify-content:space-between;border-top:1px solid #ddd;padding:8px 0");
        var when = new Date(i.callAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
        row.append(el("span", i.patient + " · " + i.phone + " · call at " + when + " · " + (i.result || (i.manual || j.auto ? "Scheduled" : "Auto off"))),
          button("Call now", function () { if (confirm("Call " + i.patient + " now?")) post({ id: i.id }); }));
        box.list.append(row);
      });
    }).catch(function () { box.info.textContent = "Could not reach the server."; });
  }
  function close() { clearInterval(timer); box.wrap.remove(); box = null; }
  function open() {
    if (box) return;
    var wrap = el("div", "", "position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:16px");
    var card = el("div", "", "background:#fff;color:#223;border-radius:14px;padding:20px;width:100%;max-width:680px;max-height:100%;overflow:auto;font-size:13px");
    box = { wrap: wrap, info: el("p"), list: el("div"), msg: el("p"), auto: el("input") };
    box.msg.setAttribute("role", "status");
    box.auto.type = "checkbox"; box.auto.onchange = function () { post({ auto: box.auto.checked }); };
    var autoLabel = el("label"); autoLabel.append(box.auto, " Automatic reminders (patients have agreed to reminder calls)");
    var form = el("div", "", "display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px"), f = {};
    [["patient", "Patient name", "text"], ["phone", "Phone number", "tel"], ["doctor", "Doctor", "text"], ["date", "Appointment date", "date"], ["time", "Appointment time", "time"], ["callAt", "Call at (empty = now)", "datetime-local"]].forEach(function (x) {
      var l = el("label", x[1], "display:grid;gap:3px"); f[x[0]] = el("input", "", "padding:6px;border:1px solid #ccc;border-radius:6px"); f[x[0]].type = x[2]; l.append(f[x[0]]); form.append(l);
    });
    var ok = el("input"); ok.type = "checkbox";
    var okLabel = el("label", "", "display:block;margin:10px 0"); okLabel.append(ok, " This patient agreed to a reminder call");
    var send = button("Trigger reminder call", function () {
      var body = { consented: ok.checked }; Object.keys(f).forEach(function (k) { body[k] = f[k].value; });
      post(body);
    });
    card.append(button("Close", close), el("h2", "Reminder agent"), box.info, autoLabel, box.list, el("h3", "Manual reminder"), form, okLabel, send, box.msg);
    wrap.append(card); document.body.append(wrap); load(); timer = setInterval(load, 15000);
  }
  document.addEventListener("click", function (e) {
    var card = e.target.closest && e.target.closest("article.integration-card");
    if (!card || !e.target.closest(".integration-action")) return;
    var h = card.querySelector("h2");
    if (h && h.textContent.trim() === "Reminder agent") { e.preventDefault(); e.stopPropagation(); open(); }
  }, true);
})();
