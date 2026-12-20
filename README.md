# Care-Flow
a clinic dashboard where an AI voice agent books appointments by phone, patients get an SMS with a video-consult link, and bookings appear live. Built-in browser-to-browser video calls, no outside video service."BE HEALTHY LIVE HEALTHY"
🔴 CAREFLOW

Your Clinic's AI-Powered Front Desk

<p align="center">
  <a href="https://www.youtube.com/@shakti-p4n">
    <img src="https://img.shields.io/badge/▶_WATCH_ON-YOUTUBE-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="Watch on YouTube"/>
  </a>
  &nbsp;
  <a href="https://care-flow-q2qg.onrender.com/">
    <img src="https://img.shields.io/badge/🚀_EXPLORE-LIVE_PROTOTYPE-E53935?style=for-the-badge" alt="Live Prototype"/>
  </a>
</p><p align="center">
  <b>Smart Healthcare • AI Automation • Patient Communication</b>
</p>---## 🖥️ Project Preview

![CareFlow Dashboard](assets/careflow-dashboard.png)

🩺 About CareFlow

CareFlow is an AI-powered clinic management and communication solution designed to simplify appointment handling and reduce the manual workload of clinic staff.

It brings appointment requests, patient messages, reminders, and clinic operations together through an intelligent dashboard and AI assistant.

Our goal is to make clinic communication more organised, efficient, and patient-friendly.

✨ Key Features

Feature| Description
🤖 AI Assistant| Understands appointment-related patient requests
📅 Appointment Management| Helps staff manage and confirm appointments
💬 Message Management| Handles incoming WhatsApp and Gmail requests
📞 AI Voice Calls| Supports automated appointment communication
📩 SMS Notifications| Sends appointment-related reminders
👨‍⚕️ Doctor Management| Organises doctor information
📊 Dashboard| Provides an overview of clinic activities
📁 Patient Records| Helps organise patient information
⚙️ Automation| Supports automated communication workflows

🔄 How CareFlow Works

flowchart TD
    A["Patient Request"] --> B["WhatsApp / Gmail / Phone"]
    B --> C["CareFlow AI Assistant"]
    C --> D["Understand Appointment Request"]
    D --> E["Clinic Staff Dashboard"]
    E --> F["Staff Reviews and Confirms"]
    F --> G["Appointment Communication"]
    G --> H["Message / SMS / AI Voice Call"]
    H --> I["Patient Notification"]

🏗️ System Architecture

flowchart TD
    A["Patient"] --> B["Communication Channels"]
    B --> C["Node.js API"]
    C --> D["AI Processing - Ollama"]
    D --> E["Appointment Workflow"]
    E --> F["React Dashboard"]
    F --> G["Clinic Staff"]

    E --> H["Communication Services"]
    H --> I["WhatsApp / Gmail"]
    H --> J["Fast2SMS"]
    H --> K["OmniDimension Voice"]

🛠️ Technology Stack

Technology| Purpose
React| Frontend dashboard
Node.js| Backend API
Ollama| Local AI processing
Qwen3:8B| AI language model
Playwright| Browser automation
OmniDimension| AI voice communication
Fast2SMS| SMS notifications

🔐 Privacy & Safety

CareFlow is designed with privacy and controlled communication in mind.

- Local-first AI processing.
- Consent-first outbound communication.
- Configured recipient allowlist.
- Outbound communication disabled by default.
- Staff confirmation before sending messages.
- Appointment-focused AI assistance.

Important: CareFlow is an appointment-management assistant, not a medical diagnosis or treatment system.

🎯 Target Users

- Small and independent clinics
- Dental clinics
- Multi-doctor clinics
- Diagnostic centres and laboratories
- Rural and semi-urban healthcare centres

🚀 Future Scope

- Official WhatsApp Business API integration.
- Google Sheets synchronisation.
- Secure login and role-based access.
- Database integration for real clinic records.
- Electronic Health Record (EHR) integration.
- Regional-language communication.
- Enhanced appointment automation.

📌 Project Status

CareFlow is currently presented as a prototype using sample data. Some notification and reminder workflows may be simulated.

Before deployment in a real clinic, additional authentication, security, privacy, database and regulatory reviews are required.

👥 Team SPARKZ

Snapdragon Hackathon – AI-Powered Smart Healthcare

Team Member| Department
Shakti K| Computer Science and Engineering
Shiree Lakshith K.S| Electronics and Communication Engineering

🔗 Project Links

- 🌐 Live Prototype: https://care-flow-q2qg.onrender.com/
- ▶️ YouTube: https://www.youtube.com/@shakti-p4n
- 💻 GitHub Repository: https://github.com/shakti155/Care-Flow

---

<p align="center">
  <b>❤️ Built by Team SPARKZ</b>
  <br/>
  <i>Making healthcare communication smarter with AI.</i>
</p>
