# TaleemPath AI — Career & Scholarship Intelligence Platform

A full-stack SaaS web application built with **React 19, Vite, Tailwind CSS v4, Express, TypeScript, and the Google Gemini API** (`@google/genai`).

## Features
- **Secure Authentication:** Sign Up, Sign In, 6-digit email verification codes on registration, Forgot Password & Reset Password with 6-digit OTP verification, salted `scrypt` password hashing, and session management.
- **Automatic Email Delivery:** Automatically sends branded HTML verification and password reset emails to each user's registered email address using either **Gmail SMTP** (free, delivers to any email immediately) or **Resend**.
- **Resilient Multi-Agent AI Pipeline:**
  - **Agent 1 (Skill-Gap Research):** Google Search–grounded CV benchmark analysis (`gemini-helium` with `gemini-3.5-flash-lite` fallback).
  - **Agent 2 (Verified 8-Week Roadmap)** & **Agent 3 (Mock Interview Prep):** Execute **concurrently** (`Promise.allSettled`) after Agent 1 finishes, with atomic per-field persistence so one failed agent never overwrites or breaks the other.
  - **Quota & Rate-Limit Protection:** Concurrency limiter (max 2 parallel Gemini calls), request pacing, in-flight deduplication, 1-hour response cache, 6-hour matching CV+goal reuse, `Retry-After`-aware exponential backoff with jitter, daily quota fail-fast detection, and per-agent Retry buttons.
- **Personalized 8-Week Roadmap & PDF Export:** Generates milestone plans with verified courses/portals and exports a formatted PDF report.
- **Live Voice Mock Interview Studio:** Real-time microphone speech-to-text transcription, animated live audio waveform, optional spoken question read-aloud, audio-recording fallback transcription (`gemini-3.5-transcribe`), instant coaching scores (`/10`), and rate-limit cooldown guidance with retry controls.
- **Saved History:** Stores each user's CV analyses, roadmaps, and mock interview evaluations privately on the server (`.data/taleempath-store.json`).

---

## Run Locally (Step-by-Step)

### 1. Prerequisites
- **Node.js 20, 22 LTS, or 24** from [nodejs.org](https://nodejs.org/)
- A **Gemini API Key** from [Google AI Studio](https://aistudio.google.com/)

### 2. Install Dependencies
```bash
npm install
```
> The project specifies `"esbuild": "^0.28.0"` to match `vite@8.x` cleanly without peer dependency conflicts. If you are updating an older local clone whose lockfile still references `esbuild@0.25.x`, delete `node_modules` and `package-lock.json` first, or run `npm install --legacy-peer-deps`.

### 3. Configure Environment Variables
Copy `.env.example` to `.env`:
```bash
# macOS / Linux
cp .env.example .env

# Windows PowerShell
Copy-Item .env.example .env
```

Open `.env` and fill in:
```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
```

### 4. Enable Automatic Emails to Every User's Inbox
Choose **Option A (Easiest — works for ANY recipient email for free)** or **Option B (Resend)**:

#### Option A: Gmail SMTP (Recommended for free testing & demos)
1. Go to your Google Account → **Security** → enable **2-Step Verification**.
2. Search for **App passwords**, create one (e.g., `TaleemPath AI`), and copy the 16-character password (spaces optional).
3. Add these exact keys to `.env` (or **Settings → Secrets** in AI Studio):
```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=your-gmail@gmail.com
SMTP_PASS=your-16-char-app-password
SMTP_FROM=TaleemPath AI <your-gmail@gmail.com>
```

#### Option B: Resend API
1. Sign up at [resend.com](https://resend.com/) and create an API key.
2. Add to `.env`:
```env
RESEND_API_KEY=re_xxxxxxxxxxxxx
EMAIL_FROM=TaleemPath AI <verify@yourdomain.com>
```
> **Note:** Without a verified custom domain, Resend's default sender (`onboarding@resend.dev`) only delivers to the email address registered on your Resend account. Use **Gmail SMTP** or verify your domain in Resend to send emails to every user.

### 5. Start the App
```bash
npm run dev
```
Open **`http://localhost:3000`** in your browser.

---

## Production Build
```bash
npm run build
NODE_ENV=production npx tsx server.ts
```
On Windows PowerShell:
```powershell
npm run build
$env:NODE_ENV="production"; npx tsx server.ts
```
(On **Node.js 22.18+ / 24**, `npm start` runs `node server.ts` directly.)

---

## Common Troubleshooting
- **Gemini `429` / Rate Limit errors:**
  - *Temporary per-minute rate limit:* Wait for the displayed cooldown seconds and click **Retry step** on the failed stage—already-completed agents are preserved.
  - *Daily quota exhausted:* Free-tier Gemini API keys have low daily caps. Upgrade billing on your Google AI Studio project or wait for the daily quota reset. TaleemPath AI detects daily exhaustion immediately and stops wasting retries.
  - *Avoid duplicate calls:* Re-running the same CV and target goal within 6 hours automatically reuses your saved analysis. Use **Run fresh check** only when you want new web research.
- **Health check:** Visit `http://localhost:3000/api/health` to confirm `ok: true`, `geminiConfigured`, and `emailDeliveryConfigured`.
- **Microphone not working:** Use Chrome or Edge on `http://localhost:3000` or HTTPS and click **Allow** when prompted for microphone access.
- **Port 3000 already in use:** Set `PORT=3001` in `.env` and restart.
- **Resend 403 error:** Verify a custom domain in Resend and set `EMAIL_FROM`, or use **Option A (Gmail SMTP)** to deliver to any user's email address.
- **TypeScript check:** Run `npm run lint` to verify there are zero type errors.
