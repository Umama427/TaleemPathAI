import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  GapReport,
  GroundedSource,
  InterviewEvaluation,
  RoadmapReport,
} from './types.ts';

// -----------------------------------------------------------------------------
// Shared Server-Side Gemini Clients
// -----------------------------------------------------------------------------
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Audio transcription requires v1beta (SDK 3.0+ defaults to v1).
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Validated Gemini models from current platform catalog:
// - Primary grounded research model: 'gemini-helium'
// - Low-latency, quota-efficient model & fallback: 'gemini-3.5-flash-lite'
// - Audio transcription model (v1beta): 'gemini-3.5-transcribe'
const PRIMARY_GROUNDED_MODEL = 'gemini-helium';
const FAST_LIGHT_MODEL = 'gemini-3.5-flash-lite';
const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';

const REQUEST_TIMEOUT_MS = 45_000;
const MIN_GAP_BETWEEN_REQUESTS_MS = 350;
const MAX_CONCURRENT_GEMINI_CALLS = 2;
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

// -----------------------------------------------------------------------------
// Structured AI Error Type
// -----------------------------------------------------------------------------
export type AiErrorCode =
  | 'MISSING_API_KEY'
  | 'INVALID_API_KEY'
  | 'RATE_LIMITED'
  | 'QUOTA_EXHAUSTED'
  | 'TIMEOUT'
  | 'BAD_RESPONSE'
  | 'UPSTREAM_ERROR';

export class AiServiceError extends Error {
  code: AiErrorCode;
  status: number;
  retryAfterSeconds?: number;
  retryable: boolean;

  constructor(params: {
    message: string;
    code: AiErrorCode;
    status: number;
    retryAfterSeconds?: number;
    retryable?: boolean;
  }) {
    super(params.message);
    this.name = 'AiServiceError';
    this.code = params.code;
    this.status = params.status;
    this.retryAfterSeconds = params.retryAfterSeconds;
    this.retryable = params.retryable ?? false;
  }
}

// -----------------------------------------------------------------------------
// Concurrency Limiter, Rate Pacing & In-Flight Deduplication
// -----------------------------------------------------------------------------
let activeRequests = 0;
let lastRequestStartedAt = 0;
const waitQueue: Array<() => void> = [];
const inFlightRequests = new Map<string, Promise<unknown>>();
const responseCache = new Map<string, { value: unknown; expiresAt: number }>();

async function acquireSlot(): Promise<void> {
  if (activeRequests >= MAX_CONCURRENT_GEMINI_CALLS) {
    await new Promise<void>((resolve) => {
      waitQueue.push(resolve);
    });
  }
  activeRequests += 1;
  const elapsed = Date.now() - lastRequestStartedAt;
  if (elapsed < MIN_GAP_BETWEEN_REQUESTS_MS) {
    await sleep(MIN_GAP_BETWEEN_REQUESTS_MS - elapsed);
  }
  lastRequestStartedAt = Date.now();
}

function releaseSlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
  const next = waitQueue.shift();
  if (next) next();
}

function makeCacheKey(namespace: string, payload: unknown): string {
  return `${namespace}:${crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;
}

function getCachedValue<T>(key: string): T | undefined {
  const entry = responseCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    responseCache.delete(key);
    return undefined;
  }
  return entry.value as T;
}

function setCachedValue<T>(key: string, value: T, ttlMs = CACHE_TTL_MS): void {
  if (responseCache.size > 120) {
    const now = Date.now();
    for (const [k, v] of responseCache.entries()) {
      if (now > v.expiresAt) responseCache.delete(k);
    }
    if (responseCache.size > 120) {
      const oldestKey = responseCache.keys().next().value;
      if (oldestKey) responseCache.delete(oldestKey);
    }
  }
  responseCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

async function runDeduplicated<T>(
  key: string,
  fn: () => Promise<T>,
  options: { useCache?: boolean; ttlMs?: number } = {},
): Promise<T> {
  if (options.useCache) {
    const cached = getCachedValue<T>(key);
    if (cached !== undefined) return cached;
  }
  const existing = inFlightRequests.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }
  const promise = (async () => {
    try {
      const value = await fn();
      if (options.useCache) {
        setCachedValue(key, value, options.ttlMs);
      }
      return value;
    } finally {
      inFlightRequests.delete(key);
    }
  })();
  inFlightRequests.set(key, promise);
  return promise;
}

// -----------------------------------------------------------------------------
// Retry, Retry-After Parsing & Timeout Helpers
// -----------------------------------------------------------------------------
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractRetryAfterSeconds(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') {
    const str = String(err || '');
    const m = str.match(/retry(?:\s+in|\s+after|Delay["']?\s*:\s*["']?)\s*(\d+(?:\.\d+)?)\s*s/i);
    if (m) return Math.min(120, Math.max(1, Math.ceil(Number(m[1]))));
    return undefined;
  }

  const obj = err as {
    message?: string;
    headers?: Headers | Record<string, string | undefined>;
    response?: { headers?: Headers | Record<string, string | undefined> };
  };

  const getHeader = (
    headers: Headers | Record<string, string | undefined> | undefined,
    name: string,
  ): string | undefined => {
    if (!headers) return undefined;
    if (typeof (headers as Headers).get === 'function') {
      return (headers as Headers).get(name) ?? undefined;
    }
    const rec = headers as Record<string, string | undefined>;
    return rec[name] ?? rec[name.toLowerCase()];
  };

  const rawHeader =
    getHeader(obj.headers, 'retry-after') ||
    getHeader(obj.response?.headers, 'retry-after');
  if (rawHeader) {
    const asNum = Number(rawHeader);
    if (Number.isFinite(asNum) && asNum > 0) {
      return Math.min(120, Math.ceil(asNum));
    }
    const asDate = Date.parse(rawHeader);
    if (Number.isFinite(asDate)) {
      const diffSec = Math.ceil((asDate - Date.now()) / 1000);
      if (diffSec > 0) return Math.min(120, diffSec);
    }
  }

  const msg = String(obj.message || err);
  const delayMatch = msg.match(
    /(?:retry(?:\s+in|\s+after)|retryDelay["']?\s*:\s*["']?)\s*(\d+(?:\.\d+)?)\s*s/i,
  );
  if (delayMatch) {
    return Math.min(120, Math.max(1, Math.ceil(Number(delayMatch[1]))));
  }
  return undefined;
}

function classifyGeminiError(err: unknown): AiServiceError {
  if (err instanceof AiServiceError) return err;

  const rawMsg = err instanceof Error ? err.message : String(err || '');
  const lower = rawMsg.toLowerCase();
  const retryAfterSeconds = extractRetryAfterSeconds(err);

  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return new AiServiceError({
      message: 'Gemini API key is invalid or lacks permission. Please verify GEMINI_API_KEY in .env or Settings > Secrets.',
      code: 'INVALID_API_KEY',
      status: 403,
      retryable: false,
    });
  }

  if (lower.includes('timeout') || lower.includes('aborted')) {
    return new AiServiceError({
      message: 'The AI request timed out. Please retry this step.',
      code: 'TIMEOUT',
      status: 504,
      retryable: true,
    });
  }

  const is429 = lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('rate limit');
  if (is429) {
    const isDailyQuota =
      lower.includes('per day') ||
      lower.includes('perday') ||
      lower.includes('daily') ||
      (lower.includes('quota exceeded') && (retryAfterSeconds ?? 0) > 60);

    if (isDailyQuota) {
      return new AiServiceError({
        message:
          'Daily Gemini API quota has been exhausted for the current API key. Upgrade billing in Google AI Studio or retry after your quota resets.',
        code: 'QUOTA_EXHAUSTED',
        status: 429,
        retryAfterSeconds,
        retryable: false,
      });
    }

    return new AiServiceError({
      message: retryAfterSeconds
        ? `Gemini rate limit reached. Please retry in about ${retryAfterSeconds} seconds.`
        : 'Gemini rate limit reached temporarily. Please wait a few seconds and retry this step.',
      code: 'RATE_LIMITED',
      status: 429,
      retryAfterSeconds: retryAfterSeconds ?? 15,
      retryable: true,
    });
  }

  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('502') || lower.includes('500')) {
    return new AiServiceError({
      message: 'Gemini servers are temporarily busy. Please retry this step in a moment.',
      code: 'UPSTREAM_ERROR',
      status: 503,
      retryAfterSeconds: retryAfterSeconds ?? 5,
      retryable: true,
    });
  }

  return new AiServiceError({
    message: rawMsg && rawMsg.length < 220 ? rawMsg : 'AI service request failed. Please retry.',
    code: 'UPSTREAM_ERROR',
    status: 502,
    retryable: true,
  });
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new AiServiceError({
                message: 'The AI request took too long and timed out. Please retry.',
                code: 'TIMEOUT',
                status: 504,
                retryable: true,
              }),
            ),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function ensureApiKey(): void {
  if (!process.env.GEMINI_API_KEY?.trim()) {
    throw new AiServiceError({
      message: 'GEMINI_API_KEY is not configured on the server. Add it to .env or Settings > Secrets.',
      code: 'MISSING_API_KEY',
      status: 500,
      retryable: false,
    });
  }
}

async function callGeminiWithPolicy<T>(params: {
  models: string[];
  invoke: (model: string) => Promise<T>;
  maxRetriesPerModel?: number;
  timeoutMs?: number;
}): Promise<T> {
  ensureApiKey();
  const maxRetries = params.maxRetriesPerModel ?? 1;
  const timeoutMs = params.timeoutMs ?? REQUEST_TIMEOUT_MS;
  let lastError: AiServiceError | null = null;

  for (let mIdx = 0; mIdx < params.models.length; mIdx++) {
    const model = params.models[mIdx];
    const hasFallbackModel = mIdx < params.models.length - 1;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let sleepMs = 0;
      let shouldBreakModel = false;
      await acquireSlot();
      try {
        return await withTimeout(params.invoke(model), timeoutMs);
      } catch (err) {
        const classified = classifyGeminiError(err);
        lastError = classified;

        // Non-retryable key/daily-quota errors fail fast (no wasted retries).
        if (!classified.retryable) {
          throw classified;
        }

        // On rate limit with a fallback model available, switch model immediately
        // instead of stalling on the same rate-limited model.
        if (classified.code === 'RATE_LIMITED' && hasFallbackModel) {
          shouldBreakModel = true;
        } else if (attempt < maxRetries) {
          const serverWaitMs = classified.retryAfterSeconds
            ? Math.min(10_000, classified.retryAfterSeconds * 1000)
            : 0;
          const backoffMs = Math.min(8_000, 1_500 * 2 ** attempt) + Math.floor(Math.random() * 450);
          sleepMs = Math.max(serverWaitMs, backoffMs);
        }
      } finally {
        releaseSlot();
      }

      if (shouldBreakModel) {
        break;
      }
      if (sleepMs > 0) {
        await sleep(sleepMs);
      }
    }
  }

  throw (
    lastError ||
    new AiServiceError({
      message: 'AI service request failed. Please try again.',
      code: 'UPSTREAM_ERROR',
      status: 502,
      retryable: true,
    })
  );
}

// -----------------------------------------------------------------------------
// URL, Grounding Citation & JSON Helpers
// -----------------------------------------------------------------------------
function sanitizeHttpUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function getDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function extractGroundedSources(steps: unknown): GroundedSource[] {
  const byUrl = new Map<string, GroundedSource>();
  if (!Array.isArray(steps)) return [];

  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const s = step as {
      type?: string;
      content?: Array<{
        type?: string;
        annotations?: Array<{ type?: string; url?: string; title?: string }>;
      }>;
    };
    if (s.type !== 'model_output' || !Array.isArray(s.content)) continue;
    for (const block of s.content) {
      if (block.type !== 'text' || !Array.isArray(block.annotations)) continue;
      for (const ann of block.annotations) {
        if (ann.type === 'url_citation' && ann.url) {
          const safeUrl = sanitizeHttpUrl(ann.url);
          if (safeUrl && !byUrl.has(safeUrl)) {
            byUrl.set(safeUrl, {
              title: ann.title?.trim() || getDomain(safeUrl) || 'Verified Source',
              url: safeUrl,
              domain: getDomain(safeUrl),
            });
          }
        }
      }
    }
  }
  return Array.from(byUrl.values()).slice(0, 10);
}

function parseJsonObject<T>(rawText: string): T {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new AiServiceError({
      message: 'The AI returned an unexpected response format. Please retry this step.',
      code: 'BAD_RESPONSE',
      status: 502,
      retryable: true,
    });
  }
  const slice = cleaned.slice(start, end + 1);
  try {
    return JSON.parse(slice) as T;
  } catch {
    // Minimal safe repair for trailing commas before closing braces/brackets
    const repaired = slice.replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(repaired) as T;
    } catch {
      throw new AiServiceError({
        message: 'Could not parse the AI response cleanly. Please retry this step.',
        code: 'BAD_RESPONSE',
        status: 502,
        retryable: true,
      });
    }
  }
}

function compactCv(cvText: string, maxChars: number): string {
  return cvText.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, maxChars);
}

// -----------------------------------------------------------------------------
// Agent 1: Skill-Gap & CV Research Analyst (Google Search Grounded)
// -----------------------------------------------------------------------------
export async function runAgent1SkillGap(params: {
  cvText: string;
  targetGoal: string;
  forceRefresh?: boolean;
}): Promise<GapReport> {
  const trimmedCv = compactCv(params.cvText, 6500);
  const goal = params.targetGoal.trim();
  const cacheKey = makeCacheKey('agent1', { cv: trimmedCv, goal: goal.toLowerCase() });

  return runDeduplicated(
    cacheKey,
    async () => {
      const prompt = `
You are Agent 1 (Career & CV Skill-Gap Research Analyst) in TaleemPath AI.
Use Google Search to verify current eligibility criteria, hiring benchmarks, and core competencies for the Target Goal (especially relevant for Pakistani and international candidates when scholarships or remote roles apply).
Analyze the ACTUAL uploaded CV below strictly against verified real-world criteria. Never fabricate degrees, projects, deadlines, or metrics.

TARGET GOAL:
${goal}

CANDIDATE CV:
${trimmedCv}

Return ONLY a valid JSON object:
{
  "candidateSummary": "2 concise sentences strictly summarizing the candidate's degree, level, and domain from the CV.",
  "matchScore": 72,
  "marketContext": "1-2 concise sentences summarizing verified current requirements or hiring trends from your search.",
  "existingStrengths": ["strength 1 from CV", "strength 2 from CV", "strength 3 from CV"],
  "missingSkills": ["verified missing skill/requirement 1", "missing skill 2", "missing skill 3", "missing skill 4"],
  "cvWeaknesses": ["concrete CV improvement 1", "CV improvement 2", "CV improvement 3"],
  "actionableTip": "One high-impact, realistic next step tailored to this exact candidate."
}`;

      const interaction = await callGeminiWithPolicy({
        models: [PRIMARY_GROUNDED_MODEL, FAST_LIGHT_MODEL],
        maxRetriesPerModel: 1,
        invoke: (model) =>
          ai.interactions.create({
            model,
            input: prompt,
            tools: [{ type: 'google_search' }],
            generation_config: {
              thinking_level: model === FAST_LIGHT_MODEL ? 'minimal' : 'low',
            },
            store: false,
          }),
      });

      const rawText = interaction.output_text || '';
      const verifiedSources = extractGroundedSources(interaction.steps);
      const parsed = parseJsonObject<Partial<GapReport>>(rawText);

      const rawScore = Number(parsed.matchScore);
      const clampedScore = Number.isFinite(rawScore)
        ? Math.max(10, Math.min(98, Math.round(rawScore)))
        : 68;

      return {
        candidateSummary: String(
          parsed.candidateSummary || 'Analyzed candidate profile from the uploaded CV.',
        ),
        matchScore: clampedScore,
        marketContext: String(
          parsed.marketContext ||
            'Benchmarked against current verified industry and scholarship requirements.',
        ),
        existingStrengths: Array.isArray(parsed.existingStrengths)
          ? parsed.existingStrengths.map(String).slice(0, 8)
          : [],
        missingSkills: Array.isArray(parsed.missingSkills)
          ? parsed.missingSkills.map(String).slice(0, 8)
          : [],
        cvWeaknesses: Array.isArray(parsed.cvWeaknesses)
          ? parsed.cvWeaknesses.map(String).slice(0, 6)
          : [],
        actionableTip: String(
          parsed.actionableTip ||
            'Align your top portfolio projects directly with the verified role requirements.',
        ),
        verifiedSources,
      };
    },
    { useCache: !params.forceRefresh },
  );
}

// -----------------------------------------------------------------------------
// Agent 2: Verified 8-Week Roadmap Architect (Google Search Grounded)
// -----------------------------------------------------------------------------
export async function runAgent2Roadmap(params: {
  cvText: string;
  targetGoal: string;
  gapReport: GapReport;
  forceRefresh?: boolean;
}): Promise<RoadmapReport> {
  const goal = params.targetGoal.trim();
  const cvExcerpt = compactCv(params.cvText, 2400);
  const cacheKey = makeCacheKey('agent2', {
    goal: goal.toLowerCase(),
    gaps: params.gapReport.missingSkills,
    weaknesses: params.gapReport.cvWeaknesses,
    cv: cvExcerpt,
  });

  return runDeduplicated(
    cacheKey,
    async () => {
      const existingCitations = params.gapReport.verifiedSources
        .slice(0, 5)
        .map((s) => `- ${s.title}: ${s.url}`)
        .join('\n');

      const prompt = `
You are Agent 2 (Verified Career & Scholarship Roadmap Architect) in TaleemPath AI.
Use Google Search to verify REAL, CURRENT, official learning resources, docs, scholarship portals, and free courses that close this candidate's exact skill gaps.
Only include real URLs returned by Google Search or from the verified sources below. Never fabricate URLs, course titles, or deadlines.

TARGET GOAL:
${goal}

AGENT 1 VERIFIED SKILL-GAP SUMMARY:
- Summary: ${params.gapReport.candidateSummary}
- Strengths: ${params.gapReport.existingStrengths.join('; ')}
- Missing Skills: ${params.gapReport.missingSkills.join('; ')}
- CV Fixes: ${params.gapReport.cvWeaknesses.join('; ')}
- Market Context: ${params.gapReport.marketContext}

VERIFIED SOURCES ALREADY FOUND BY AGENT 1:
${existingCitations || '(None yet — verify official sources via search)'}

CANDIDATE CV EXCERPT:
${cvExcerpt}

Return ONLY a valid JSON object:
{
  "roadmapTitle": "8-Week Action Plan for ...",
  "overview": "2 concise sentences explaining why this sequence fits the candidate.",
  "weeks": [
    {
      "period": "Weeks 1 - 2",
      "focus": "Clear milestone title",
      "tasks": ["Concrete task 1", "Concrete task 2", "Concrete task 3"],
      "freeResource": "Verified resource name",
      "resourceUrl": "https://verified-url",
      "deliverable": "Tangible artifact by end of Week 2",
      "verificationNote": "Brief note on requirement satisfied"
    },
    {
      "period": "Weeks 3 - 4",
      "focus": "Clear milestone title",
      "tasks": ["Concrete task 1", "Concrete task 2", "Concrete task 3"],
      "freeResource": "Verified resource name",
      "resourceUrl": "https://verified-url",
      "deliverable": "Tangible artifact by end of Week 4",
      "verificationNote": "Brief note"
    },
    {
      "period": "Weeks 5 - 6",
      "focus": "Clear milestone title",
      "tasks": ["Concrete task 1", "Concrete task 2", "Concrete task 3"],
      "freeResource": "Verified resource name",
      "resourceUrl": "https://verified-url",
      "deliverable": "Tangible artifact by end of Week 6",
      "verificationNote": "Brief note"
    },
    {
      "period": "Weeks 7 - 8",
      "focus": "Clear milestone title",
      "tasks": ["Concrete task 1", "Concrete task 2", "Concrete task 3"],
      "freeResource": "Verified resource name",
      "resourceUrl": "https://verified-url",
      "deliverable": "Tangible artifact by end of Week 8",
      "verificationNote": "Brief note"
    }
  ],
  "recommendedCapstoneProject": "Concrete portfolio capstone bridging existing skills and target goal.",
  "recommendedCertifications": [
    { "name": "Verified credential or exam", "provider": "Official organization", "url": "https://official-url" }
  ]
}`;

      const interaction = await callGeminiWithPolicy({
        models: [FAST_LIGHT_MODEL, PRIMARY_GROUNDED_MODEL],
        maxRetriesPerModel: 1,
        invoke: (model) =>
          ai.interactions.create({
            model,
            input: prompt,
            tools: [{ type: 'google_search' }],
            generation_config: {
              thinking_level: model === FAST_LIGHT_MODEL ? 'minimal' : 'low',
            },
            store: false,
          }),
      });

      const rawText = interaction.output_text || '';
      const freshSources = extractGroundedSources(interaction.steps);
      const mergedSources = [...freshSources, ...params.gapReport.verifiedSources].filter(
        (src, idx, arr) => arr.findIndex((x) => x.url === src.url) === idx,
      );
      const parsed = parseJsonObject<Partial<RoadmapReport>>(rawText);

      const weeks = Array.isArray(parsed.weeks)
        ? parsed.weeks.slice(0, 6).map((w) => ({
            period: String(w.period || 'Phase'),
            focus: String(w.focus || 'Skill Development'),
            tasks: Array.isArray(w.tasks) ? w.tasks.map(String).slice(0, 5) : [],
            freeResource: String(w.freeResource || 'Official Documentation'),
            resourceUrl: sanitizeHttpUrl(w.resourceUrl),
            deliverable: String(w.deliverable || 'Completed milestone artifact'),
            verificationNote: w.verificationNote ? String(w.verificationNote) : undefined,
          }))
        : [];

      const recommendedCertifications = Array.isArray(parsed.recommendedCertifications)
        ? parsed.recommendedCertifications.slice(0, 5).map((c) => ({
            name: String(c.name || ''),
            provider: String(c.provider || ''),
            url: sanitizeHttpUrl(c.url),
          }))
        : [];

      return {
        roadmapTitle: String(parsed.roadmapTitle || `8-Week Action Plan for ${goal}`),
        overview: String(
          parsed.overview ||
            'Structured 8-week plan prioritized by your largest skill gaps and current strengths.',
        ),
        weeks,
        recommendedCapstoneProject: String(parsed.recommendedCapstoneProject || ''),
        recommendedCertifications,
        verifiedSources: mergedSources.slice(0, 12),
      };
    },
    { useCache: !params.forceRefresh },
  );
}

// -----------------------------------------------------------------------------
// Agent 3A: Generate Tailored Spoken Mock Interview Questions (Quota-Efficient)
// -----------------------------------------------------------------------------
export async function runAgent3GenerateQuestions(params: {
  cvText: string;
  targetGoal: string;
  gapReport: GapReport;
  forceRefresh?: boolean;
}): Promise<Array<{ question: string; category: string; focus: string }>> {
  const cvExcerpt = compactCv(params.cvText, 3600);
  const goal = params.targetGoal.trim();
  const cacheKey = makeCacheKey('agent3q', {
    goal: goal.toLowerCase(),
    gaps: params.gapReport.missingSkills,
    cv: cvExcerpt,
  });

  return runDeduplicated(
    cacheKey,
    async () => {
      const prompt = `
You are Agent 3 (Senior Technical & Scholarship Panel Interviewer) in TaleemPath AI.
Generate 5 realistic, spoken-friendly interview questions tailored specifically to this candidate's actual CV and target goal.
Reference real projects, coursework, experience, or skill gaps from the CV.

TARGET GOAL: ${goal}
CANDIDATE SUMMARY: ${params.gapReport.candidateSummary}
MISSING SKILLS: ${params.gapReport.missingSkills.join(', ')}

CANDIDATE CV:
${cvExcerpt}

Return ONLY valid JSON:
{
  "questions": [
    { "question": "...", "category": "Project Deep Dive", "focus": "Short 2-4 word focus" },
    { "question": "...", "category": "Technical Core", "focus": "Short 2-4 word focus" },
    { "question": "...", "category": "Skill Gap Probe", "focus": "Short 2-4 word focus" },
    { "question": "...", "category": "Problem Solving", "focus": "Short 2-4 word focus" },
    { "question": "...", "category": "Motivation & Fit", "focus": "Short 2-4 word focus" }
  ]
}`;

      const interaction = await callGeminiWithPolicy({
        models: [FAST_LIGHT_MODEL, PRIMARY_GROUNDED_MODEL],
        maxRetriesPerModel: 1,
        invoke: (model) =>
          ai.interactions.create({
            model,
            input: prompt,
            generation_config: {
              thinking_level: model === FAST_LIGHT_MODEL ? 'minimal' : 'low',
            },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: {
                type: 'object',
                properties: {
                  questions: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        question: { type: 'string' },
                        category: { type: 'string' },
                        focus: { type: 'string' },
                      },
                      required: ['question', 'category', 'focus'],
                    },
                  },
                },
                required: ['questions'],
              },
            },
            store: false,
          }),
      });

      const parsed = parseJsonObject<{
        questions?: Array<{ question: string; category: string; focus: string }>;
      }>(interaction.output_text || '{}');

      if (!Array.isArray(parsed.questions) || parsed.questions.length === 0) {
        throw new AiServiceError({
          message: 'Could not generate interview questions. Please retry this step.',
          code: 'BAD_RESPONSE',
          status: 502,
          retryable: true,
        });
      }

      return parsed.questions.slice(0, 5).map((q) => ({
        question: String(q.question),
        category: String(q.category || 'Interview'),
        focus: String(q.focus || 'Core Competency'),
      }));
    },
    { useCache: !params.forceRefresh },
  );
}

// -----------------------------------------------------------------------------
// Agent 3B: Evaluate Spoken Interview Answer (Quota-Efficient)
// -----------------------------------------------------------------------------
export async function runAgent3EvaluateAnswer(params: {
  question: string;
  answer: string;
  targetGoal: string;
  cvText: string;
}): Promise<InterviewEvaluation> {
  const prompt = `
You are Agent 3 (Interview Coach & Evaluator) in TaleemPath AI.
The candidate answered the following question (possibly via live speech-to-text, so ignore minor punctuation or filler artifacts and evaluate substance, clarity, accuracy, and relevance).

TARGET GOAL: ${params.targetGoal}
INTERVIEW QUESTION: ${params.question}
CANDIDATE ANSWER: ${params.answer.slice(0, 4000)}
CANDIDATE CV CONTEXT: ${compactCv(params.cvText, 1800)}

Return ONLY valid JSON:
{
  "score": 8,
  "verdict": "Strong Answer" | "Solid Foundation" | "Needs More Depth" | "Early Draft",
  "strengths": ["Specific thing done well 1", "Specific thing done well 2"],
  "improvements": ["Concrete way to improve 1", "Concrete way to improve 2"],
  "feedback": "2-3 encouraging, honest sentences explaining the score.",
  "sampleBetterAnswer": "A concise, natural, high-scoring spoken answer (STAR format) grounded strictly in this candidate's actual CV."
}`;

  const interaction = await callGeminiWithPolicy({
    models: [FAST_LIGHT_MODEL, PRIMARY_GROUNDED_MODEL],
    maxRetriesPerModel: 1,
    invoke: (model) =>
      ai.interactions.create({
        model,
        input: prompt,
        generation_config: {
          thinking_level: model === FAST_LIGHT_MODEL ? 'minimal' : 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              score: { type: 'integer' },
              verdict: { type: 'string' },
              strengths: { type: 'array', items: { type: 'string' } },
              improvements: { type: 'array', items: { type: 'string' } },
              feedback: { type: 'string' },
              sampleBetterAnswer: { type: 'string' },
            },
            required: [
              'score',
              'verdict',
              'strengths',
              'improvements',
              'feedback',
              'sampleBetterAnswer',
            ],
          },
        },
        store: false,
      }),
  });

  const parsed = parseJsonObject<Partial<InterviewEvaluation>>(interaction.output_text || '{}');
  const num = Number(parsed.score);
  const clamped = Number.isFinite(num) ? Math.max(1, Math.min(10, Math.round(num))) : 7;

  return {
    score: clamped,
    verdict: String(
      parsed.verdict ||
        (clamped >= 8 ? 'Strong Answer' : clamped >= 6 ? 'Solid Foundation' : 'Needs More Depth'),
    ),
    strengths: Array.isArray(parsed.strengths) ? parsed.strengths.map(String).slice(0, 4) : [],
    improvements: Array.isArray(parsed.improvements)
      ? parsed.improvements.map(String).slice(0, 4)
      : [],
    feedback: String(
      parsed.feedback ||
        'Good effort—add specific tools and measurable outcomes to strengthen your answer.',
    ),
    sampleBetterAnswer: String(parsed.sampleBetterAnswer || ''),
  };
}

// -----------------------------------------------------------------------------
// Audio Transcription Fallback (v1beta gemini-3.5-transcribe)
// -----------------------------------------------------------------------------
export async function transcribeAudioClip(base64Audio: string, mimeType: string): Promise<string> {
  const safeMime = mimeType.split(';')[0].trim() || 'audio/webm';
  const interaction = await callGeminiWithPolicy({
    models: [TRANSCRIBE_MODEL],
    maxRetriesPerModel: 1,
    timeoutMs: 35_000,
    invoke: (model) =>
      audioAi.interactions.create({
        model,
        input: [
          {
            type: 'audio',
            data: base64Audio,
            mime_type: safeMime,
          },
          {
            type: 'text',
            text: 'Transcribe this spoken interview answer accurately into clean English text. Return only the transcript.',
          },
        ],
        store: false,
      }),
  });
  return (interaction.output_text || '').trim();
}
