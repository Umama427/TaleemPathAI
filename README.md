# TaleemPath AI — Career & Scholarship Intelligence Platform

> **Demo Preview:** _Insert a redacted screenshot or short GIF here (ensure personal email addresses, API keys, and OTP codes are hidden or blurred before committing)._

A full-stack SaaS web application built with **React 19, Vite 8, Tailwind CSS v4, Express, TypeScript, and `@google/genai`**.

---

## Architecture Overview

```mermaid
flowchart LR
  Client["Client (React 19 + Vite + Tailwind v4)"] --> ExpressAPI["Express API (server.ts)"]
  ExpressAPI --> AuthCache["Auth / 6-Digit Email OTP + Cache & Rate Queue"]
  AuthCache --> Agent1["Agent 1: Skill-Gap Research (Live Grounded / Fallback)"]
  Agent1 --> Parallel["Promise.allSettled (Atomic Persistence)"]
  Parallel --> Agent2["Agent 2: 8-Week Roadmap"]
  Parallel --> Agent3["Agent 3: Voice Mock Interview"]
  Agent2 --> Output["PDF Export & History Store (.data/taleempath-store.json)"]
  Agent3 --> Output
```

---

## Key Features
- **Secure Authentication & 6-Digit Email OTP:** Sign Up, Sign In, email verification on registration, Forgot/Reset Password via 6-digit OTP, salted `scrypt` password hashing, and in-memory session tokens (never stored in `localStorage`). OTP codes, tokens, and secrets are never logged to the console or rendered in UI debug banners.
- **Automatic Email Delivery:** Sends branded HTML verification and password reset emails via **Gmail SMTP** or **Resend**.
- **Resilient Multi-Agent AI Pipeline (`@google/genai`):**
  - **Agent 1 (Skill-Gap Research):** Attempts live Google Search grounding (`gemini-3.5-flash-lite` with `thinking_level: minimal`, `maxRetries: 0` fail-fast). If search grounding quota/rate limits trigger, falls back honestly to `fallback_no_search` mode with zero fabricated URLs.
  - **Agent 2 (8-Week Roadmap)** & **Agent 3 (Voice Mock Interview):** Run via **`Promise.allSettled`** with atomic per-field persistence so one failure never overwrites or discards the other.
  - **Quota & Rate-Limit Protection:** Serialized Gemini queue (`MAX_CONCURRENT_GEMINI_CALLS = 1`, `600ms` pacing), in-flight deduplication, 1-hour response cache, 6-hour matching CV+goal reuse, 2-minute search cooldown, `Retry-After` countdown UI, and daily quota fail-fast detection.
- **Distinct Grounding & Error States:** Clearly separates (a) daily/hard Gemini quota exhaustion, (b) temporary per-minute `429` rate limits with live countdown, and (c) Google Search grounding fallback mode. Persists `groundingStatus` (`live_grounded` | `cached` | `fallback_no_search`) on saved analyses.
- **Separated Sources & History UX:** Dedicates separate panels to **Verified Web Citations**, **Fallback Notes & Verification Status**, and **Parsed Resume Text**, with explicit **"Cached result"** vs **"Run fresh check"** indicators.
- **Live Voice Mock Interview Studio:** Real-time speech-to-text transcription, animated waveform, optional question read-aloud, `gemini-3.5-transcribe` audio fallback, coaching scores (`/10`), and rate-limit cooldown handling.
- **Polished PDF Export & Print Styles:** Generates structured multi-page PDFs (`jsPDF`) with atomic week/capstone cards, clean page-break handling before **Recommended Capstone Project**, grounding status badge, page footers, and matching `@media print` CSS.

---

## Folder Structure

```text
TaleemPathAI/
├── server.ts                  # Express API, Vite middleware, auth/OTP, pipeline routes
├── server/
│   ├── ai.ts                  # Gemini clients, rate queue, Agent 1/2/3 & transcription
│   ├── auth.ts                # scrypt password hashing, OTP verification, Bearer auth
│   ├── cv.ts                  # PDF / DOCX / TXT resume text extraction
│   ├── email.ts               # Resend / Gmail SMTP verification email delivery
│   ├── store.ts               # StorageAdapter interface + local atomic JSON store
│   └── types.ts               # Backend & persisted data schemas
├── src/
│   ├── App.tsx                # Workspace shell, tabs, grounding banners, History/Sources
│   ├── index.css              # Tailwind v4 theme, glassmorphism surfaces, @media print CSS
│   ├── types.ts               # Shared frontend TypeScript contracts
│   ├── components/            # AuthScreen, PipelineTracker, MockInterviewStudio, etc.
│   └── lib/                   # API client, PDF exporter (jsPDF), sample CV presets
├── .env.example               # Template for required environment variables (no secrets)
├── .gitignore                 # Excludes .env*, .data/, node_modules/, dist/
└── README.md
```

---

## Data Storage & Security Hygiene (`.gitignore`)

This project enforces strict separation between source code and sensitive local data:

- **`.env` / `.env.*` (ignored; `.env.example` committed):** Holds `GEMINI_API_KEY`, `SMTP_*`, or `RESEND_API_KEY`—never commit real credentials.
- **`.data/` (ignored):** Stores local user accounts, hashed sessions, and saved analyses in `.data/taleempath-store.json` (written atomically with `0600` file permissions).
- **Future Multi-Tenant Scaling:** `server/store.ts` defines a clean `StorageAdapter` contract so the local JSON store can be swapped for PostgreSQL, Firestore, or SQLite for multi-tenant B2B deployments without modifying Express routes or AI agents.
- **Zero Secret Logging:** Server error handlers log sanitized names/codes/HTTP statuses only—never OTP codes, session tokens, request bodies, or API keys.

---

## Run Locally (Step-by-Step)

### 1. Prerequisites
- **Node.js 20, 22 LTS, or 24**
- A **Gemini API Key** from [Google AI Studio](https://aistudio.google.com/)

### 2. Install Dependencies
```bash
npm install
```
> Uses `"esbuild": "^0.28.0"` to match `vite@8.x` cleanly. If updating an older clone, delete `node_modules` and `package-lock.json` first if npm reports peer conflicts.

### 3. Configure Environment Variables
Copy `.env.example` to `.env`:
```bash
# macOS / Linux
cp .env.example .env

# Windows PowerShell
Copy-Item .env.example .env
```

Set your Gemini key and **one** email delivery provider so 6-digit OTP verification and password reset codes reach users' inboxes:

#### Option A: Gmail SMTP (Free, delivers to any email address)
1. Enable **2-Step Verification** on your Google Account.
2. Create a 16-character **App password** in Google Account Security.
3. Add to `.env`:
```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=your-gmail@gmail.com
SMTP_PASS=your-16-char-app-password
SMTP_FROM=TaleemPath AI <your-gmail@gmail.com>
```

#### Option B: Resend API
```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
RESEND_API_KEY=re_xxxxxxxxxxxxx
EMAIL_FROM=TaleemPath AI <verify@yourdomain.com>
```
> Without a verified custom domain, Resend's sandbox sender only delivers to your own Resend account email.

### 4. Start the App
```bash
npm run dev
```
Open **`http://localhost:3000`** (health check: `http://localhost:3000/api/health`).

---

## Quality Gate & Production Build

```bash
npm run lint    # Strict TypeScript check (tsc --noEmit)
npm run build   # Vite production bundle
```

Start the production server:
```bash
# macOS / Linux
NODE_ENV=production npx tsx server.ts

# Windows PowerShell
$env:NODE_ENV="production"; npx tsx server.ts
```
(On **Node.js 22.18+ / 24**, `npm start` runs `node server.ts` directly.)
