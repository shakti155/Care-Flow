# 🩺 CareFlow
 
**Your clinic's AI-powered front desk.** CareFlow books appointments from phone calls and WhatsApp, sends reminders, and shows everything on one dashboard.
 
<p align="center"><a href="https://www.youtube.com/@shakti-p4n"><img src="https://img.shields.io/badge/▶_WATCH_ON-YOUTUBE-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="Watch on YouTube"></a> <a href="https://care-flow-1.onrender.com/"><img src="https://img.shields.io/badge/🚀_EXPLORE-LIVE_PROTOTYPE-E53935?style=for-the-badge" alt="Live prototype"></a></p>
 
> Built by **Team SPARKZ** for the Snapdragon Hackathon, AI-Powered Smart Healthcare.
 
**Live prototype:** https://care-flow-1.onrender.com/  
**Source code:** https://github.com/shakti155/Care-Flow.git

![CareFlow dashboard overview (sample data)](docs/screenshots/dashboard.png)

## ✨ Features
 
| Feature | What it does |
|---|---|
| 📅 Appointments and slots | Manual, phone and WhatsApp bookings in one place |
| 📞 AI voice calls | Outbound calls through an OmniDimension agent |
| ⏰ Reminder calls | A second agent calls before appointments, or on demand |
| 💬 WhatsApp auto-reply | Works with a bot running on a separate InstaBox machine |
| 📩 SMS | Sent through Fast2SMS |
| 🤖 AI chat | Gemini, Groq and NVIDIA, with automatic failover |
| 🎥 Video consult | Browser-to-browser calls with the doctor |
| 📊 Records and activity log | History of calls, messages and bookings |
 
## 🖼️ Screenshots

### Appointment analytics (sample data)
![Appointment volume and request channels](docs/screenshots/analytics.png)

### AI calls and SMS
![Outbound call and SMS screen](docs/screenshots/calls-sms.png)

### Integrations and WhatsApp auto-reply
![Integrations page](docs/screenshots/integrations.png)

![Bot log showing a WhatsApp booking](docs/screenshots/whatsapp-bot-log.png)

### Video consultation
![Camera and microphone check before joining](docs/screenshots/video-lobby.png)

![Doctor and patient video call](docs/screenshots/video-call.png)

## 🔄 How it works
 
```mermaid
flowchart LR
    P[Patient] -->|Phone| O[OmniDimension agent]
    P -->|WhatsApp| W[InstaBox bot]
    O -->|Webhook| S[CareFlow server]
    W -->|API| S
    S --> D[Dashboard]
    S --> M[SMS and reminder calls]
```
 
## 🛠️ Tech
 
One Node.js server (`server.mjs`) with no npm dependencies, serving the dashboard from `public/`.
 
## 🚀 Run locally
 
Needs Node 18 or newer.
 
```bash
git clone https://github.com/shakti155/Care-Flow.git
cd Care-Flow/Care_Flow-Autonomus-agent--main/careflow-app
node server.mjs      # open http://localhost:3001
node test.mjs        # run the checks
```
 
## ⚙️ Environment variables
 
| Variable | Purpose |
|---|---|
| `OMNIDIMENSION_API_KEY` | Voice calls |
| `OMNIDIMENSION_AGENT_ID` | AI and outbound call agent |
| `OMNIDIMENSION_REMINDER_AGENT_ID` | Reminder agent |
| `OMNIDIMENSION_WEBHOOK_SECRET` | Protects the webhook (you choose it) |
| `FAST2SMS_API_KEY` | SMS |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `NVIDIA_API_KEY` | AI chat (at least one) |
| `INSTABOX_API_KEY`, `INSTABOX_MACHINE_ID` | Wake the WhatsApp machine |
 
Never commit real keys.
 
## ☁️ Deploy on Render
 
1. Create a **Web Service** from this repository.
2. **Root Directory:** `Care_Flow-Autonomus-agent--main/careflow-app`
3. Leave the build command empty (if Render requires one, use `npm install`). Start command: `node server.mjs`
4. Add the environment variables above.
5. In each OmniDimension agent, set the post-call webhook to `https://YOUR-APP.onrender.com/api/omni/webhook?secret=YOUR_SECRET`
 
The free plan sleeps and loses saved data on restart. Use a paid instance with a disk for real use.
 
## 🔐 Safety and limits
 
- This is a **prototype**. The dashboard has **no login**, so anyone with the address can see records and start calls or SMS. Use test data only.
- Contact only patients who have agreed.
- CareFlow handles appointments. It does not give medical diagnosis or treatment.
- The WhatsApp bot script is not part of this repository.
 
## 🗺️ Roadmap
 
- Staff login and roles
- A proper database
- Official WhatsApp Business API
- Regional language support
 
## 👥 Team SPARKZ
 
| Member | Department |
|---|---|
| Shakti K | Computer Science and Engineering |
| Shiree Lakshith K.S | Electronics and Communication Engineering |
 
