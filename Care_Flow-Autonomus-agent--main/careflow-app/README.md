# CareFlow

One Node file (`server.mjs`), no dependencies, plus your dashboard in `public/`.

## Run it on your computer
1. Install Node 18 or newer.
2. Copy `.env.example` to `.env` and fill in the keys you have (the rest can wait).
3. `node server.mjs`, then open http://localhost:3001.
4. `node test.mjs` runs the checks (no keys needed).

## Put it online (Render)
1. Push this folder to GitHub. In Render choose New > Web Service. Build command: leave empty. Start command: `node server.mjs`.
2. Use a paid instance type. The free one sleeps, and a sleeping server makes live calls fail.
3. Add a Disk and mount it on the app's `data` folder (inside the project folder, next to `server.mjs`). Without it, bookings are lost on every restart.
4. Enter every key from `.env.example` on the Environment page.

## Connect OmniDimension (phone)
I could not check OmniDimension's current screens, so use their Custom API / function tool and match these:
- Check availability: `POST https://YOUR-APP/api/slots/check`
- Book: `POST https://YOUR-APP/api/slots/book`
- Header on both: `x-webhook-secret: <your OMNIDIMENSION_WEBHOOK_SECRET>`
- JSON body fields: `date` ("tomorrow" or 2026-12-24), `time` ("4 PM"), `reason` ("heart problem"), `name`, `phone`. Optional: `doctor`, `specialty`.
- Replies include `available`, `message` (a sentence the agent can read out) and `alternatives` when the slot is taken.
- Call-end message: `POST /api/omni/webhook` (see **Thank-you SMS when a call ends** below).

## Outbound AI calls and the Records page
Two places start a call, and both use the same server code and the same `OMNIDIMENSION_API_KEY` / `OMNIDIMENSION_AGENT_ID`:
- **Calls & SMS** page > Outbound call card.
- **AI call** button in the top bar (needs the "opted in" tick too).

Both obey `CALLS_SMS_ALLOWED_NUMBERS` and `ENABLE_CALLS_SMS`. Every attempt is saved on the **Records** page (numbers are masked): **Requested** (sent to OmniDimension), **Failed** (OmniDimension refused or could not be reached) or **Blocked** (stopped here: no opt-in, not on the allowlist, calls switched off, keys missing, or rate limit). "Requested" means OmniDimension accepted the call, not that the patient answered; check OmniDimension for call progress.

## SMS and the thank-you template
The **Send an SMS** card on Calls & SMS uses `FAST2SMS_API_KEY`. Every SMS is saved on **Records** with its status: **Accepted** (Fast2SMS took it), **Failed** (Fast2SMS refused it, with the reason) or **Blocked** (stopped here: no opt-in, not on the allowlist, switched off, key missing, or rate limit). Appointment-confirmation texts are saved there too. "Accepted" is not "delivered"; check the Fast2SMS reports for delivery.

**Thank-you SMS when a call ends.** When any call with your OmniDimension agent ends (calls you start from the dashboard and calls patients make to you), OmniDimension tells CareFlow and CareFlow texts the patient:

> Thank you for reaching out to CareFlow. We hope your call helped. To book or change an appointment, call us any time. - Willow Creek Clinic

- Change the words with `THANKS_SMS_TEXT` (keep it to 160 characters and free of medical details), or switch it off with `AUTO_THANKS_SMS=false`.
- Only calls where the person answered and talked (`completed`) get it. No-answer, busy, failed and voicemail calls do not.
- One call, one text: if OmniDimension sends the same message again, it is ignored. The same number is not thanked twice within 10 minutes.
- It follows `CALLS_SMS_ALLOWED_NUMBERS`, `ENABLE_CALLS_SMS` and the hourly limit, and only Indian mobile numbers are texted.
- It appears on **Records** as "Thank-you SMS · after outbound call" or "… after inbound call". The call's own row changes from **Requested** to **Completed · 146s** (or No answer, Busy, Failed, Voicemail).
- **DLT:** Indian carriers expect business SMS to use a registered DLT template. Register the text above in Fast2SMS > DLT Manager (no `{#var#}` blanks), then set `FAST2SMS_SENDER_ID` and `THANKS_SMS_DLT_MESSAGE_ID`. Without them the thank-you is sent as a Quick SMS like the manual ones, and Fast2SMS or your account may not deliver it.

Turn it on (needs the app online at a public address, and `OMNIDIMENSION_WEBHOOK_SECRET` set). OmniDimension can only be given a URL, so the secret goes in the URL:
```
curl -X POST "https://omnidim.io/api/v1/agents/YOUR_AGENT_ID/post-call-actions" \
  -H "Authorization: Bearer YOUR_OMNIDIMENSION_API_KEY" -H "Content-Type: application/json" \
  -d '{"type":"webhook","url":"https://YOUR-APP/api/omni/webhook?secret=YOUR_WEBHOOK_SECRET","trigger_call_statuses":["completed","no-answer","busy","failed","voicemail_detected","canceled"]}'
```
(Or add a Webhook under the agent's Post-call settings in the OmniDimension dashboard with the same URL.) Use a secret made of letters and numbers only. Check `https://YOUR-APP/api/communications/status`: `thanksSms.enabled` should be `true`.

## WhatsApp
`POST /api/whatsapp/message` with the same header and `{ "from": "9876543210", "text": "Heart check-up tomorrow 4 PM", "name": "optional" }`. The reply text is in `reply`. Whatever runs your WhatsApp calls this route and sends the reply back.

## WhatsApp auto-reply on Instabox
On **Integrations > WhatsApp**, **Enable auto-reply** turns the agent on and wakes your Instabox machine (the one running `auto.js`) using `INSTABOX_API_KEY` and `INSTABOX_MACHINE_ID`. The card also shows the machine state and a link to chat with the agent on +91 90033 25936 (`WHATSAPP_AGENT_NUMBER`).
- The key stays on the server; the browser never sees it.
- `auto.js` (set `CAREFLOW_URL` on the machine) checks `GET /api/wa-agent/status` every loop and replies only while the switch is ON.
- **Turn auto-reply off** stops replies; the machine pauses itself after `IDLE_PAUSE_MINUTES` of quiet.
- The wake-up calls `POST /v1/machines/{id}/resume` (then `/start` if the machine was fully stopped). Check these paths against Instabox's current API docs.

## Notes
- Doctors, working hours and slot length are set in `.env` (`DOCTORS`, `WORK_START`, `WORK_END`, `SLOT_MINUTES`). Default hours are 09:00 to 18:00, 30 minutes, India time.
- Fast2SMS: set `FAST2SMS_ROUTE` if your account uses a different route. Check their current docs.
- **Video and audio calls (v2)** are built in, with no outside video service. Audio and video go straight between browsers; the server only passes setup messages. Up to 4 people per room.
  - Open it from the **Connect with doctor** button (Start a new room, or join with a room code), from **Join call** on an appointment, or from the booking pop-up in **Slots**. Patients open the link in their SMS / WhatsApp message.
  - Before joining, a check screen shows the camera, a live microphone level meter, camera / microphone / speaker pickers and a speaker test.
  - For clear sound: echo cancellation, noise reduction and auto volume (each can be switched off in settings), voice gets network priority over video.
  - If the network gets weak, video quality is lowered first, then video is paused so the voice stays clear. It resumes by itself. "Data saver" in settings keeps video low all the time.
  - Each person shows a signal-strength icon, a muted icon, and a green outline while they speak. Keys: M mutes, V turns the camera off.
  - A short network drop no longer removes anyone from the room; the call reconnects by itself.
  - STUN: Google and Cloudflare (free). If some networks still cannot connect, add a TURN relay: set `TURN_URL`, and either `TURN_USERNAME` + `TURN_CREDENTIAL`, or `TURN_SECRET` (coturn `use-auth-secret`; logins are made automatically and expire after 6 hours). TURN is the biggest fix for "video will not connect" on mobile data and office Wi-Fi.

## If something does not work
- **AI chat says "All AI providers failed"**: open `https://YOUR-APP/api/ai/status?test=1`. It lists each key (set or not) and the real reason a provider failed, for example "401 key rejected" (wrong key), "429 quota" (no credit left) or "fetch failed" (network). It never shows the key. After changing a key on Render, press **Save** and wait for the service to redeploy.
- **Key names must match exactly**: `GEMINI_API_KEY`, `GROQ_API_KEY`, `NVIDIA_API_KEY`. Quotes and spaces around a key are ignored.
- **Calls & SMS page**: it turns "Ready" when `OMNIDIMENSION_API_KEY` + `OMNIDIMENSION_AGENT_ID` (calls) and `FAST2SMS_API_KEY` (SMS) are set. `CALLS_SMS_ALLOWED_NUMBERS` is optional.
- **Slots / AI call / AI chat buttons**: they need the server. If you open `public/index.html` by double-clicking it, the buttons show but only explain this. Run `node server.mjs` and open http://localhost:3001 instead.
- The WhatsApp Web / Gmail browser tools on the Integrations page only work on your own computer, not on Render. They show as "off" on the website.

