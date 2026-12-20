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
- Optional call log: `POST /api/omni/webhook` with the same header.

## WhatsApp
`POST /api/whatsapp/message` with the same header and `{ "from": "9876543210", "text": "Heart check-up tomorrow 4 PM", "name": "optional" }`. The reply text is in `reply`. Whatever runs your WhatsApp calls this route and sends the reply back.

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
