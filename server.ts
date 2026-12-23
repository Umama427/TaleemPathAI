import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Response } from 'express';
import multer from 'multer';
import {
  AiServiceError,
  runAgent1SkillGap,
  runAgent2Roadmap,
  runAgent3EvaluateAnswer,
  runAgent3GenerateQuestions,
  transcribeAudioClip,
} from './server/ai.ts';
import {
  createVerificationChallenge,
  hashPassword,
  issueSessionToken,
  MAX_CODE_ATTEMPTS,
  requireAuth,
  RESEND_COOLDOWN_MS,
  toPublicUser,
  validateEmail,
  validatePassword,
  verifyChallengeCode,
  verifyPassword,
  type AuthenticatedRequest,
} from './server/auth.ts';
import { extractTextFromUpload } from './server/cv.ts';
import { isLiveEmailConfigured, sendVerificationCodeEmail } from './server/email.ts';
import {
  deleteAnalysisForUser,
  deleteSessionByTokenHash,
  deleteSessionsForUser,
  findAnalysisForUser,
  findRecentMatchingAnalysis,
  findUserByEmail,
  listAnalysesForUser,
  normalizeEmail,
  patchAnalysisForUser,
  upsertAnalysis,
  upsertUser,
} from './server/store.ts';
import type { GroundingStatus, InterviewRecord, SavedAnalysis, StoredUser } from './server/types.ts';

function deriveGroundingStatus(analysis: SavedAnalysis): GroundingStatus {
  if (analysis.groundingStatus) return analysis.groundingStatus;
  if (analysis.gapReport.groundingStatus) return analysis.gapReport.groundingStatus;
  return analysis.gapReport.groundingMode === 'google_search' &&
    analysis.gapReport.verifiedSources.length > 0
    ? 'live_grounded'
    : 'fallback_no_search';
}

function getAllVerifiedSourceCount(analysis: SavedAnalysis): number {
  const urls = new Set<string>();
  for (const s of analysis.gapReport.verifiedSources || []) {
    if (s.url) urls.add(s.url);
  }
  for (const s of analysis.roadmapReport?.verifiedSources || []) {
    if (s.url) urls.add(s.url);
  }
  return urls.size;
}

function safeLogError(label: string, err: unknown): void {
  if (err instanceof AiServiceError) {
    console.error(`${label}: ${err.code} (${err.status}) - ${err.message}`);
    return;
  }
  if (err instanceof Error) {
    console.error(`${label}: ${err.name}`);
    return;
  }
  console.error(`${label}: unexpected error`);
}

const PORT = Number(process.env.PORT || '3000');
const isProd = process.env.NODE_ENV === 'production';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(express.json({ limit: '10mb' }));

// Basic security headers safe for iframe preview
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Bounded in-memory rate limiter for auth endpoints (auto-prunes expired buckets)
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  if (rateBuckets.size > 500) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now > v.resetAt) rateBuckets.delete(k);
    }
  }
  const bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxRequests) return false;
  bucket.count += 1;
  return true;
}

const uploadCv = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['.pdf', '.docx', '.txt', '.md'];
    const lower = file.originalname.toLowerCase();
    if (allowed.some((ext) => lower.endsWith(ext))) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF, DOCX, TXT, or MD files are supported.'));
    }
  },
});

const uploadAudio = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
});

function sendAiError(res: Response, err: unknown, fallback: string): void {
  if (err instanceof AiServiceError) {
    if (err.retryAfterSeconds) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
    }
    res.status(err.status).json({
      error: err.message,
      code: err.code,
      retryAfterSeconds: err.retryAfterSeconds,
      retryable: err.retryable,
    });
    return;
  }

  const msg = err instanceof Error ? err.message : String(err || '');
  if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
    res.status(403).json({
      error: 'Gemini API key issue detected. Please verify GEMINI_API_KEY in .env or Settings > Secrets.',
      code: 'INVALID_API_KEY',
      retryable: false,
    });
    return;
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    res.setHeader('Retry-After', '15');
    res.status(429).json({
      error: 'Gemini rate limit reached temporarily. Please wait a few seconds and retry.',
      code: 'RATE_LIMITED',
      retryAfterSeconds: 15,
      retryable: true,
    });
    return;
  }
  if (msg.includes('GEMINI_API_KEY is not configured')) {
    res.status(500).json({
      error: 'GEMINI_API_KEY is not configured on the server yet.',
      code: 'MISSING_API_KEY',
      retryable: false,
    });
    return;
  }

  res.status(502).json({
    error: fallback,
    code: 'UPSTREAM_ERROR',
    retryable: true,
  });
}

// -----------------------------------------------------------------------------
// Health & Email Config Status
// -----------------------------------------------------------------------------
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    emailDeliveryConfigured: isLiveEmailConfigured(),
  });
});

// -----------------------------------------------------------------------------
// Authentication Routes (Signup + Verify Email + Login + Forgot/Reset Password)
// -----------------------------------------------------------------------------
app.post('/api/auth/signup', async (req, res) => {
  try {
    const ipKey = `signup:${req.ip || 'unknown'}`;
    if (!checkRateLimit(ipKey, 12, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many signup attempts. Please try again shortly.' });
      return;
    }

    const fullName = String(req.body?.fullName || '').trim();
    const email = normalizeEmail(String(req.body?.email || ''));
    const password = String(req.body?.password || '');

    if (fullName.length < 2 || fullName.length > 80) {
      res.status(400).json({ error: 'Please enter your full name (2–80 characters).' });
      return;
    }
    if (!validateEmail(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    const pwErr = validatePassword(password);
    if (pwErr) {
      res.status(400).json({ error: pwErr });
      return;
    }

    const existing = findUserByEmail(email);
    if (existing && existing.emailVerified) {
      res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      return;
    }

    if (existing?.pendingSignupCode && Date.now() - existing.pendingSignupCode.lastSentAt < RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil(
        (RESEND_COOLDOWN_MS - (Date.now() - existing.pendingSignupCode.lastSentAt)) / 1000,
      );
      res.status(429).json({ error: `Please wait ${waitSec}s before requesting another code.` });
      return;
    }

    const { hash, salt } = hashPassword(password);
    const { code, challenge } = createVerificationChallenge('signup');

    const userRecord: StoredUser = existing
      ? {
          ...existing,
          fullName,
          passwordHash: hash,
          passwordSalt: salt,
          pendingSignupCode: challenge,
        }
      : {
          id: crypto.randomUUID(),
          fullName,
          email,
          passwordHash: hash,
          passwordSalt: salt,
          emailVerified: false,
          createdAt: new Date().toISOString(),
          pendingSignupCode: challenge,
          pendingResetCode: null,
        };

    upsertUser(userRecord);

    const delivery = await sendVerificationCodeEmail({
      to: email,
      recipientName: fullName,
      code,
      purpose: 'signup',
    });

    if (delivery.deliveryMode === 'error') {
      res.status(502).json({ error: delivery.error || 'Failed to send verification email.' });
      return;
    }

    res.status(201).json({
      message: `We sent a 6-digit verification code to ${email}.`,
      email,
      deliveryMode: delivery.deliveryMode,
      expiresInSeconds: 600,
    });
  } catch (err) {
    safeLogError('Signup error', err);
    res.status(500).json({ error: 'Unable to create account right now. Please try again.' });
  }
});

app.post('/api/auth/verify-email', (req, res) => {
  try {
    const email = normalizeEmail(String(req.body?.email || ''));
    const code = String(req.body?.code || '');

    if (!validateEmail(email)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    const user = findUserByEmail(email);
    if (!user) {
      res.status(404).json({ error: 'No pending account found for this email.' });
      return;
    }
    if (user.emailVerified) {
      const token = issueSessionToken(user.id);
      res.json({ token, user: toPublicUser(user) });
      return;
    }

    const result = verifyChallengeCode(user.pendingSignupCode, code);
    if (!result.ok) {
      if (user.pendingSignupCode) {
        user.pendingSignupCode.attempts = Math.min(
          MAX_CODE_ATTEMPTS,
          user.pendingSignupCode.attempts + 1,
        );
        upsertUser(user);
      }
      res.status(400).json({ error: result.error, locked: result.locked });
      return;
    }

    user.emailVerified = true;
    user.pendingSignupCode = null;
    upsertUser(user);

    const token = issueSessionToken(user.id);
    res.json({
      token,
      user: toPublicUser(user),
      message: 'Email verified successfully. Welcome to TaleemPath AI.',
    });
  } catch (err) {
    safeLogError('Verify email error', err);
    res.status(500).json({ error: 'Unable to verify code right now.' });
  }
});

app.post('/api/auth/resend-verification', async (req, res) => {
  try {
    const email = normalizeEmail(String(req.body?.email || ''));
    const user = findUserByEmail(email);
    if (!user || user.emailVerified) {
      res.json({
        message: 'If this email has a pending signup, a new verification code has been sent.',
        deliveryMode: isLiveEmailConfigured() ? 'email' : 'error',
      });
      return;
    }

    if (user.pendingSignupCode && Date.now() - user.pendingSignupCode.lastSentAt < RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil(
        (RESEND_COOLDOWN_MS - (Date.now() - user.pendingSignupCode.lastSentAt)) / 1000,
      );
      res.status(429).json({ error: `Please wait ${waitSec}s before requesting a new code.` });
      return;
    }

    const { code, challenge } = createVerificationChallenge('signup');
    user.pendingSignupCode = challenge;
    upsertUser(user);

    const delivery = await sendVerificationCodeEmail({
      to: user.email,
      recipientName: user.fullName,
      code,
      purpose: 'signup',
    });

    if (delivery.deliveryMode === 'error') {
      res.status(502).json({ error: delivery.error || 'Failed to resend verification email.' });
      return;
    }

    res.json({
      message: `A new 6-digit code was sent to ${user.email}.`,
      deliveryMode: delivery.deliveryMode,
      expiresInSeconds: 600,
    });
  } catch (err) {
    safeLogError('Resend verification error', err);
    res.status(500).json({ error: 'Unable to resend verification code.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const ipKey = `login:${req.ip || 'unknown'}`;
    if (!checkRateLimit(ipKey, 20, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait a few minutes.' });
      return;
    }

    const email = normalizeEmail(String(req.body?.email || ''));
    const password = String(req.body?.password || '');

    if (!validateEmail(email) || !password) {
      res.status(400).json({ error: 'Please enter both your email and password.' });
      return;
    }

    const user = findUserByEmail(email);
    if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (!user.emailVerified) {
      const { code, challenge } = createVerificationChallenge('signup');
      user.pendingSignupCode = challenge;
      upsertUser(user);
      const delivery = await sendVerificationCodeEmail({
        to: user.email,
        recipientName: user.fullName,
        code,
        purpose: 'signup',
      });
      if (delivery.deliveryMode === 'error') {
        res.status(502).json({ error: delivery.error || 'Failed to send verification email.' });
        return;
      }
      res.status(403).json({
        error: 'Please verify your email address before signing in.',
        requiresVerification: true,
        email: user.email,
        deliveryMode: delivery.deliveryMode,
      });
      return;
    }

    const token = issueSessionToken(user.id);
    res.json({
      token,
      user: toPublicUser(user),
    });
  } catch (err) {
    safeLogError('Login error', err);
    res.status(500).json({ error: 'Unable to sign in right now. Please try again.' });
  }
});

app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const ipKey = `forgot:${req.ip || 'unknown'}`;
    if (!checkRateLimit(ipKey, 10, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many password reset requests. Please try again later.' });
      return;
    }

    const email = normalizeEmail(String(req.body?.email || ''));
    if (!validateEmail(email)) {
      res.status(400).json({ error: 'Please enter a valid registered email address.' });
      return;
    }

    const user = findUserByEmail(email);
    if (!user || !user.emailVerified) {
      res.json({
        message: 'If an account matches this email, we have sent a 6-digit password reset code.',
        deliveryMode: isLiveEmailConfigured() ? 'email' : 'error',
        email,
      });
      return;
    }

    if (user.pendingResetCode && Date.now() - user.pendingResetCode.lastSentAt < RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil(
        (RESEND_COOLDOWN_MS - (Date.now() - user.pendingResetCode.lastSentAt)) / 1000,
      );
      res.status(429).json({ error: `Please wait ${waitSec}s before requesting another reset code.` });
      return;
    }

    const { code, challenge } = createVerificationChallenge('reset');
    user.pendingResetCode = challenge;
    upsertUser(user);

    const delivery = await sendVerificationCodeEmail({
      to: user.email,
      recipientName: user.fullName,
      code,
      purpose: 'reset',
    });

    if (delivery.deliveryMode === 'error') {
      res.status(502).json({ error: delivery.error || 'Failed to send password reset email.' });
      return;
    }

    res.json({
      message: `We sent a 6-digit password reset code to ${user.email}.`,
      email: user.email,
      deliveryMode: delivery.deliveryMode,
      expiresInSeconds: 600,
    });
  } catch (err) {
    safeLogError('Forgot password error', err);
    res.status(500).json({ error: 'Unable to send reset code right now.' });
  }
});

app.post('/api/auth/reset-password', (req, res) => {
  try {
    const email = normalizeEmail(String(req.body?.email || ''));
    const code = String(req.body?.code || '');
    const newPassword = String(req.body?.newPassword || '');

    if (!validateEmail(email)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }
    const pwErr = validatePassword(newPassword);
    if (pwErr) {
      res.status(400).json({ error: pwErr });
      return;
    }

    const user = findUserByEmail(email);
    if (!user || !user.emailVerified) {
      res.status(400).json({ error: 'Invalid or expired password reset request.' });
      return;
    }

    const result = verifyChallengeCode(user.pendingResetCode, code);
    if (!result.ok) {
      if (user.pendingResetCode) {
        user.pendingResetCode.attempts = Math.min(
          MAX_CODE_ATTEMPTS,
          user.pendingResetCode.attempts + 1,
        );
        upsertUser(user);
      }
      res.status(400).json({ error: result.error, locked: result.locked });
      return;
    }

    const { hash, salt } = hashPassword(newPassword);
    user.passwordHash = hash;
    user.passwordSalt = salt;
    user.pendingResetCode = null;
    upsertUser(user);

    // Revoke all existing sessions so old tokens cannot be reused after password reset
    deleteSessionsForUser(user.id);

    res.json({
      message: 'Your password has been reset successfully. Please sign in with your new password.',
    });
  } catch (err) {
    safeLogError('Reset password error', err);
    res.status(500).json({ error: 'Unable to reset password right now.' });
  }
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: toPublicUser(req.authUser!) });
});

app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.authTokenHash) {
    deleteSessionByTokenHash(req.authTokenHash);
  }
  res.json({ ok: true });
});

// -----------------------------------------------------------------------------
// Protected CV Extraction & Multi-Agent Grounded AI Routes
// -----------------------------------------------------------------------------
app.post('/api/cv/extract', requireAuth, (req, res) => {
  uploadCv.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      res.status(400).json({ error: uploadErr instanceof Error ? uploadErr.message : 'File upload failed.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'Please select a PDF, DOCX, or TXT file.' });
      return;
    }
    try {
      const text = (await extractTextFromUpload(req.file)).replace(/\0/g, '').trim();
      if (!text || text.length < 30) {
        res.status(400).json({
          error:
            'Could not extract enough readable text from this file. Please try another PDF/DOCX or paste your CV text.',
        });
        return;
      }
      res.json({
        filename: req.file.originalname,
        text: text.slice(0, 20000),
        charCount: text.length,
      });
    } catch (err) {
      safeLogError('CV extract error', err);
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to parse this CV file.',
      });
    }
  });
});

app.post('/api/pipeline/analyze', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const cvText = String(req.body?.cvText || '').trim();
    const cvFilename = String(req.body?.cvFilename || 'Uploaded_CV.txt').trim().slice(0, 120);
    const targetGoal = String(req.body?.targetGoal || '').trim().slice(0, 200);
    const forceRefresh = Boolean(req.body?.forceRefresh);

    if (cvText.length < 40) {
      res.status(400).json({ error: 'Please upload or load a CV before running the analysis.' });
      return;
    }
    if (targetGoal.length < 3) {
      res.status(400).json({ error: 'Please select or enter a target career or scholarship goal.' });
      return;
    }

    // Reuse an identical recent analysis for this user to avoid duplicate Gemini calls
    if (!forceRefresh) {
      const cached = findRecentMatchingAnalysis({
        userId: req.authUser!.id,
        cvText,
        targetGoal,
      });
      if (cached) {
        const cachedAnalysis: SavedAnalysis = {
          ...cached,
          groundingStatus: 'cached',
        };
        res.json({
          analysisId: cached.id,
          gapReport: cached.gapReport,
          analysis: cachedAnalysis,
          reusedFromCache: true,
        });
        return;
      }
    }

    const upgradeAnalysisId = String(req.body?.upgradeAnalysisId || '').trim();
    const gapReport = await runAgent1SkillGap({ cvText, targetGoal, forceRefresh });
    const groundingStatus: GroundingStatus =
      gapReport.groundingStatus ||
      (gapReport.groundingMode === 'google_search' && gapReport.verifiedSources.length > 0
        ? 'live_grounded'
        : 'fallback_no_search');

    // When retrying live search for an existing saved analysis, never overwrite or wipe
    // the user's current Role Fit report unless live Google Search actually succeeded.
    if (upgradeAnalysisId) {
      const existingRecord = findAnalysisForUser(upgradeAnalysisId, req.authUser!.id);
      if (existingRecord) {
        if (groundingStatus !== 'live_grounded') {
          res.json({
            analysisId: existingRecord.id,
            gapReport: existingRecord.gapReport,
            analysis: existingRecord,
            reusedFromCache: false,
            upgraded: false,
            retryAfterSeconds: gapReport.retryAfterSeconds ?? 60,
            groundingFallbackReason: gapReport.groundingFallbackReason,
            groundingNote: gapReport.groundingNote,
          });
          return;
        }
        const upgradedRecord = patchAnalysisForUser(
          upgradeAnalysisId,
          req.authUser!.id,
          (curr) => ({
            ...curr,
            gapReport: { ...gapReport, groundingStatus: 'live_grounded' },
            groundingStatus: 'live_grounded',
          }),
        );
        res.json({
          analysisId: existingRecord.id,
          gapReport: { ...gapReport, groundingStatus: 'live_grounded' },
          analysis: upgradedRecord || {
            ...existingRecord,
            gapReport: { ...gapReport, groundingStatus: 'live_grounded' },
            groundingStatus: 'live_grounded',
          },
          reusedFromCache: false,
          upgraded: true,
        });
        return;
      }
    }

    const now = new Date().toISOString();
    const analysisId = crypto.randomUUID();
    const record: SavedAnalysis = {
      id: analysisId,
      userId: req.authUser!.id,
      title: targetGoal,
      targetGoal,
      cvFilename,
      cvText: cvText.slice(0, 15000),
      gapReport: { ...gapReport, groundingStatus },
      roadmapReport: null,
      interviewQuestions: [],
      interviewHistory: [],
      groundingStatus,
      createdAt: now,
      updatedAt: now,
    };
    upsertAnalysis(record);

    res.json({
      analysisId,
      gapReport: record.gapReport,
      analysis: record,
      reusedFromCache: false,
      upgraded: true,
    });
  } catch (err) {
    safeLogError('Agent 1 error', err);
    sendAiError(res, err, 'Skill-gap research failed. Please try again.');
  }
});

app.post('/api/pipeline/roadmap', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const analysisId = String(req.body?.analysisId || '').trim();
    const forceRefresh = Boolean(req.body?.forceRefresh);
    const record = findAnalysisForUser(analysisId, req.authUser!.id);
    if (!record) {
      res.status(404).json({ error: 'Analysis session not found. Please run Agent 1 first.' });
      return;
    }

    if (!forceRefresh && record.roadmapReport && record.roadmapReport.weeks.length > 0) {
      res.json({
        roadmapReport: record.roadmapReport,
        analysis: record,
        reusedFromCache: true,
      });
      return;
    }

    const roadmapReport = await runAgent2Roadmap({
      cvText: record.cvText,
      targetGoal: record.targetGoal,
      gapReport: record.gapReport,
      forceRefresh,
    });

    const updated = patchAnalysisForUser(analysisId, req.authUser!.id, (curr) => {
      const hasVerifiedLinks =
        curr.gapReport.verifiedSources.length > 0 || roadmapReport.verifiedSources.length > 0;
      const nextStatus: GroundingStatus =
        roadmapReport.groundingStatus === 'live_grounded' ||
        (curr.gapReport.groundingStatus === 'live_grounded' && hasVerifiedLinks)
          ? 'live_grounded'
          : 'fallback_no_search';
      return {
        ...curr,
        roadmapReport,
        groundingStatus: nextStatus,
      };
    });

    res.json({
      roadmapReport,
      analysis: updated || { ...record, roadmapReport },
      reusedFromCache: false,
    });
  } catch (err) {
    safeLogError('Agent 2 error', err);
    sendAiError(res, err, 'Verified roadmap generation failed. Please retry.');
  }
});

app.post('/api/interview/questions', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const analysisId = String(req.body?.analysisId || '').trim();
    const forceRefresh = Boolean(req.body?.forceRefresh);
    const record = findAnalysisForUser(analysisId, req.authUser!.id);
    if (!record) {
      res.status(404).json({ error: 'Analysis session not found. Please run Agent 1 first.' });
      return;
    }

    if (!forceRefresh && record.interviewQuestions.length > 0) {
      res.json({
        questions: record.interviewQuestions,
        analysis: record,
        reusedFromCache: true,
      });
      return;
    }

    const questions = await runAgent3GenerateQuestions({
      cvText: record.cvText,
      targetGoal: record.targetGoal,
      gapReport: record.gapReport,
      forceRefresh,
    });

    const updated = patchAnalysisForUser(analysisId, req.authUser!.id, (curr) => ({
      ...curr,
      interviewQuestions: questions,
      interviewHistory: forceRefresh ? [] : curr.interviewHistory,
    }));

    res.json({
      questions,
      analysis: updated || { ...record, interviewQuestions: questions },
      reusedFromCache: false,
    });
  } catch (err) {
    safeLogError('Agent 3 questions error', err);
    sendAiError(res, err, 'Could not generate interview questions.');
  }
});

app.post('/api/interview/evaluate', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const analysisId = String(req.body?.analysisId || '').trim();
    const qNum = Number(req.body?.qNum || 1);
    const question = String(req.body?.question || '').trim();
    const category = String(req.body?.category || 'Interview').trim();
    const answer = String(req.body?.answer || '').trim();

    const record = findAnalysisForUser(analysisId, req.authUser!.id);
    if (!record) {
      res.status(404).json({ error: 'Analysis session not found.' });
      return;
    }
    if (!question || answer.length < 5) {
      res.status(400).json({ error: 'Please speak or enter a complete answer before submitting.' });
      return;
    }

    const evaluation = await runAgent3EvaluateAnswer({
      question,
      answer,
      targetGoal: record.targetGoal,
      cvText: record.cvText,
    });

    const entry: InterviewRecord = {
      id: crypto.randomUUID(),
      qNum,
      question,
      category,
      answer,
      evaluation,
      createdAt: new Date().toISOString(),
    };

    const updated = patchAnalysisForUser(analysisId, req.authUser!.id, (curr) => ({
      ...curr,
      interviewHistory: [...curr.interviewHistory, entry],
    }));

    res.json({ entry, analysis: updated || { ...record, interviewHistory: [...record.interviewHistory, entry] } });
  } catch (err) {
    safeLogError('Agent 3 evaluate error', err);
    sendAiError(res, err, 'Could not evaluate your answer.');
  }
});

app.post('/api/interview/reset', requireAuth, (req: AuthenticatedRequest, res) => {
  const analysisId = String(req.body?.analysisId || '').trim();
  const updated = patchAnalysisForUser(analysisId, req.authUser!.id, (curr) => ({
    ...curr,
    interviewHistory: [],
  }));
  if (!updated) {
    res.status(404).json({ error: 'Analysis session not found.' });
    return;
  }
  res.json({ ok: true, analysis: updated });
});

app.post('/api/interview/transcribe', requireAuth, (req, res) => {
  uploadAudio.single('audio')(req, res, async (uploadErr) => {
    if (uploadErr) {
      res.status(400).json({ error: 'Audio upload failed or exceeded size limit.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'No audio recording provided.' });
      return;
    }
    try {
      const base64Audio = req.file.buffer.toString('base64');
      const transcript = await transcribeAudioClip(base64Audio, req.file.mimetype || 'audio/webm');
      res.json({ transcript });
    } catch (err) {
      safeLogError('Audio transcription error', err);
      sendAiError(res, err, 'Could not transcribe audio clip.');
    }
  });
});

// Saved Analyses History Routes
app.get('/api/analyses', requireAuth, (req: AuthenticatedRequest, res) => {
  const items = listAnalysesForUser(req.authUser!.id).map((a) => {
    const verifiedSourceCount = getAllVerifiedSourceCount(a);
    const groundingStatus = deriveGroundingStatus(a);
    return {
      id: a.id,
      title: a.title,
      targetGoal: a.targetGoal,
      cvFilename: a.cvFilename,
      matchScore: a.gapReport.matchScore,
      hasRoadmap: Boolean(a.roadmapReport),
      interviewCount: a.interviewHistory.length,
      groundingStatus,
      verifiedSourceCount,
      linksVerified: verifiedSourceCount > 0 && groundingStatus !== 'fallback_no_search',
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    };
  });
  res.json({ analyses: items });
});

app.get('/api/analyses/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const record = findAnalysisForUser(String(req.params.id), req.authUser!.id);
  if (!record) {
    res.status(404).json({ error: 'Saved analysis not found.' });
    return;
  }
  res.json({ analysis: record });
});

app.delete('/api/analyses/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const deleted = deleteAnalysisForUser(String(req.params.id), req.authUser!.id);
  if (!deleted) {
    res.status(404).json({ error: 'Saved analysis not found.' });
    return;
  }
  res.json({ ok: true });
});

// -----------------------------------------------------------------------------
// Vite Dev Middleware / Production Static Serving
// -----------------------------------------------------------------------------
async function startServer() {
  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TaleemPath AI server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
