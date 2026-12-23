# 🎓 TaleemPath AI — Multi-Agent Student Career & Scholarship Guide

**Built for Pak Angels & Aspire Pakistan Hackathon Cohort 12**

## 📌 Overview
University students in Pakistan often struggle to land remote international tech jobs or fully funded Master's scholarships because they lack personalized clarity on skill gaps, CV improvements, and interview preparation.

**TaleemPath AI** solves this using **3 Collaborating AI Agents** powered by a **Hybrid Online + Offline RAG Engine**:
1. **Agent 1 — Skill Gap & CV Analyzer:** Dynamically parses **any uploaded student CV (PDF or DOCX)** from any field, compares it against real remote job benchmarks and scholarship rules, and identifies missing skills and CV weaknesses.
2. **Agent 2 — RAG Roadmap Builder:** Retrieves verified scholarship and career requirements (Erasmus Mundus, Stipendium Hungaricum / HEC, DAAD, Remote Tech Stacks) and generates a personalized **8-week study & portfolio roadmap** with one-click **PDF export**.
3. **Agent 3 — Live Mock Interviewer:** Conducts a 5-question tailored technical or scholarship panel interview based on the student's actual CV, grades every response (`/10`), and provides an improved sample answer.

---

## ⚡ Key Features
- **Universal Any-CV Support:** Upload any student's PDF or DOCX resume—zero hardcoded outputs.
- **Hybrid Online + Offline Architecture:**
  - **Online Mode:** Fast cloud inference using **Google Gemini API** (`gemini-2.5-flash`).
  - **Offline Mode:** 100% offline inference using **Local Ollama (`qwen2.5:3b`)** + **Local FAISS / TF-IDF RAG** so live stage demos never fail even without Wi-Fi.
- **Live Multi-Agent Pipeline Tracker:** Real-time dashboard showing Agent 1 → Agent 2 → Agent 3 handoffs.
- **One-Click PDF Export:** Download a formatted 8-Week Action Plan PDF.

---

## 🚀 Quick Setup & Run Guide

### 1. Clone the Repository & Install Dependencies
```bash
git clone https://github.com/<your-username>/TaleemPath-AI.git
cd TaleemPath-AI
pip install -r requirements.txt
```

### 2. Run in Online Mode (Gemini API)
```bash
streamlit run app.py
```
1. Open the sidebar and select **Online Mode (Gemini API)**.
2. Paste your free Gemini API key from [Google AI Studio](https://aistudio.google.com/).
3. Upload any student CV (or click **Load Quick Sample CS CV**) and click **Run 3-Agent Analysis**.

### 3. Run in 100% Offline Mode (Local Ollama — Zero Internet Needed)
1. Install [Ollama](https://ollama.com/) and pull the lightweight model once:
   ```bash
   ollama pull qwen2.5:3b
   ```
2. Start Ollama in the background (`ollama serve`) and run Streamlit:
   ```bash
   streamlit run app.py
   ```
3. In the left sidebar, switch Execution Mode to **Offline Mode (Local Ollama)** and turn off Wi-Fi to demonstrate full offline capability!

---

## 💼 Business Model
- **B2B University Licenses:** Sold to university placement offices and career counseling centers across Pakistan.
- **Freemium Student Plans:** Free CV skill-gap scan + basic roadmap; affordable monthly tier for unlimited AI mock interviews and scholarship SOP reviews.
