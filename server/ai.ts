import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  GapReport,
  GroundedSource,
  GroundingFallbackReason,
  GroundingStatus,
  InterviewEvaluation,
  RoadmapReport,
} from './types.ts';

// -----------------------------------------------------------------------------
// Shared Server-Side Gemini Clients
// -----------------------------------------------------------------------------
// IMPORTANT: Disable hidden SDK-level retries (maxRetries: 0) on every call.
// By default @google/genai silently retries 429s for ~32s PER MODEL before
// throwing, which causes 65s+ browser timeouts instead of fast failover/errors.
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

// Validated Gemini models from the current platform catalog (deprecated 2.0/2.5
// models are intentionally excluded to avoid 404 errors on new API keys):
// - Primary fast & quota-friendly model: 'gemini-3.5-flash-lite' (minimal thinking)
// - Secondary fallback: 'gemini-helium' (minimal thinking)
// - Tertiary fallback: 'gemini-4-hydrogen' (low thinking; 'minimal' returns 400)
// - Audio transcription model (v1beta): 'gemini-3.5-transcribe'
export interface ModelCandidate {
  model: string;
  thinkingLevel?: 'minimal' | 'low';
}

const TEXT_FALLBACK_MODELS: ModelCandidate[] = [
  { model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal' },
  { model: 'gemini-helium', thinkingLevel: 'minimal' },
  { model: 'gemini-4-hydrogen', thinkingLevel: 'low' },
];
const GROUNDED_SEARCH_MODELS: ModelCandidate[] = [
  { model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal' },
  { model: 'gemini-helium', thinkingLevel: 'minimal' },
];
const TRANSCRIBE_MODELS: ModelCandidate[] = [{ model: 'gemini-3.5-transcribe' }];

const PER_ATTEMPT_TIMEOUT_MS = 18_000;
const TOTAL_REQUEST_BUDGET_MS = 45_000;
const SEARCH_ATTEMPT_TIMEOUT_MS = 9_000;
const RETRY_BACKOFF_MS = [2_500, 5_500, 9_000];
const MIN_GAP_BETWEEN_REQUESTS_MS = 800;
const MAX_CONCURRENT_GEMINI_CALLS = 1;
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const SEARCH_COOLDOWN_MS = 2 * 60 * 1000; // 2 minutes when search-grounding quota hits 429

const SEARCH_QUOTA_NOTE =
  'Google Search grounding quota is exhausted on this API key right now. Generated in fast AI fallback mode with zero fabricated URLs.';
const SEARCH_RATE_LIMIT_NOTE =
  'Google Search grounding hit a temporary per-minute rate limit. Generated in fast AI fallback mode with zero fabricated URLs.';
const SEARCH_UNAVAILABLE_NOTE =
  'Live Google Search grounding was temporarily unavailable. Generated in fast AI fallback mode with zero fabricated URLs.';
const NO_CITATIONS_NOTE =
  'Search completed without verifiable web citations. Links were withheld so no unverified URLs are shown.';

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
// Concurrency Limiter, Cooldowns, Rate Pacing & In-Flight Deduplication
// -----------------------------------------------------------------------------
let activeRequests = 0;
let lastRequestStartedAt = 0;
let searchGroundingCooldownUntil = 0;
const modelCooldownUntil = new Map<string, number>();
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

function isSearchGroundingAvailable(): boolean {
  return Date.now() >= searchGroundingCooldownUntil;
}

function markSearchGroundingCooldown(seconds?: number): void {
  const durationMs = seconds ? Math.min(5 * 60_000, Math.max(30_000, seconds * 1000)) : SEARCH_COOLDOWN_MS;
  searchGroundingCooldownUntil = Math.max(searchGroundingCooldownUntil, Date.now() + durationMs);
}

function markModelCooldown(model: string, seconds?: number): void {
  const durationMs = seconds ? Math.min(120_000, Math.max(15_000, seconds * 1000)) : 20_000;
  modelCooldownUntil.set(model, Date.now() + durationMs);
}

function clearModelCooldown(model: string): void {
  modelCooldownUntil.delete(model);
}

function getOrderedCandidates(preferred: ModelCandidate[]): ModelCandidate[] {
  const now = Date.now();
  const ready = preferred.filter((c) => (modelCooldownUntil.get(c.model) ?? 0) <= now);
  const cooling = preferred
    .filter((c) => (modelCooldownUntil.get(c.model) ?? 0) > now)
    .sort((a, b) => (modelCooldownUntil.get(a.model) ?? 0) - (modelCooldownUntil.get(b.model) ?? 0));
  return [...ready, ...cooling];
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
    message: 'The AI service encountered a temporary error. Please retry this step.',
    code: 'UPSTREAM_ERROR',
    status: 502,
    retryable: true,
  });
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

/**
 * Shared multi-model fallback + retry helper used by Agent 1, Agent 2, Agent 3,
 * and audio transcription.
 * - Passes `maxRetries: 0` at SDK level (prevents hidden 32s SDK hangs)
 * - Rotates cleanly across healthy (non-cooling) models in the fallback chain
 * - Uses wider jittered exponential backoff on repeated 503/429 bursts
 * - Clears model cooldown on HTTP 200 and logs ONLY sanitized status/model/latency
 */
async function generateWithFallback<T>(params: {
  agentLabel: string;
  candidates: ModelCandidate[];
  invoke: (
    candidate: ModelCandidate,
    requestOptions: { timeout: number; maxRetries: number },
  ) => Promise<T>;
  backoffDelaysMs?: number[];
  perAttemptTimeoutMs?: number;
  totalBudgetMs?: number;
  trackModelCooldown?: boolean;
  maxAttempts?: number;
}): Promise<T> {
  ensureApiKey();
  const perAttemptMs = params.perAttemptTimeoutMs ?? PER_ATTEMPT_TIMEOUT_MS;
  const deadline = Date.now() + (params.totalBudgetMs ?? TOTAL_REQUEST_BUDGET_MS);
  const delays = params.backoffDelaysMs ?? RETRY_BACKOFF_MS;
  const maxAttempts =
    params.maxAttempts ??
    Math.max(params.candidates.length, Math.min(params.candidates.length + delays.length, 6));

  let lastError: AiServiceError | null = null;
  let lastFailedModel: string | null = null;
  let consecutiveBurstErrors = 0;
  let retryIndex = 0;
  const triedInPass = new Set<string>();

  const pickNextCandidate = (): ModelCandidate => {
    const ordered = getOrderedCandidates(params.candidates);
    const untriedReady = ordered.find(
      (c) =>
        !triedInPass.has(c.model) &&
        c.model !== lastFailedModel &&
        (modelCooldownUntil.get(c.model) ?? 0) <= Date.now(),
    );
    if (untriedReady) return untriedReady;

    const untriedAny = ordered.find((c) => !triedInPass.has(c.model) && c.model !== lastFailedModel);
    if (untriedAny) return untriedAny;

    // Full pass exhausted — reset pass tracking and pick the healthiest/soonest-ready model
    triedInPass.clear();
    const alternate = ordered.find((c) => c.model !== lastFailedModel);
    return alternate ?? ordered[0];
  };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidate = pickNextCandidate();
    triedInPass.add(candidate.model);

    const remainingMs = deadline - Date.now();
    if (remainingMs < 2_500) {
      throw (
        lastError ||
        new AiServiceError({
          message: 'The AI request took too long and timed out. Please retry this step.',
          code: 'TIMEOUT',
          status: 504,
          retryable: true,
        })
      );
    }

    const timeout = Math.min(perAttemptMs, remainingMs);
    let sleepMs = 0;
    const attemptStart = Date.now();

    await acquireSlot();
    try {
      const result = await params.invoke(candidate, { timeout, maxRetries: 0 });
      clearModelCooldown(candidate.model);
      console.log(
        `[AI] ${params.agentLabel} OK via ${candidate.model} (HTTP 200, ${Date.now() - attemptStart}ms)`,
      );
      return result;
    } catch (err) {
      const classified = classifyGeminiError(err);
      lastError = classified;
      lastFailedModel = candidate.model;
      console.warn(
        `[AI] ${params.agentLabel} WARN ${candidate.model} failed (HTTP ${classified.status}, ${classified.code}, attempt ${attempt + 1}/${maxAttempts}, ${Date.now() - attemptStart}ms)`,
      );

      if (!classified.retryable) {
        throw classified;
      }

      const isBurstError = classified.code === 'RATE_LIMITED' || classified.code === 'UPSTREAM_ERROR';
      if (isBurstError) {
        consecutiveBurstErrors += 1;
      } else {
        consecutiveBurstErrors = 0;
      }

      if (params.trackModelCooldown !== false) {
        if (classified.code === 'RATE_LIMITED') {
          markModelCooldown(candidate.model, classified.retryAfterSeconds);
        } else if (classified.code === 'UPSTREAM_ERROR') {
          // Escalate cooldown slightly on repeated 503 bursts so healthy models stay preferred
          const cooldownSec = Math.min(60, 20 + consecutiveBurstErrors * 10);
          markModelCooldown(candidate.model, cooldownSec);
        }
      }

      const hasMoreAttempts = attempt < maxAttempts - 1;
      if (hasMoreAttempts && delays.length > 0) {
        const now = Date.now();
        const hasFreshHealthyModel = params.candidates.some(
          (c) =>
            c.model !== candidate.model &&
            !triedInPass.has(c.model) &&
            (modelCooldownUntil.get(c.model) ?? 0) <= now,
        );

        // Immediately switch to a healthy untried model on the first error;
        // on repeated 503/429 bursts or after cycling models, apply wider jittered backoff.
        const shouldBackoff = !hasFreshHealthyModel || consecutiveBurstErrors >= 2;
        if (shouldBackoff) {
          const baseWait = delays[Math.min(retryIndex, delays.length - 1)] ?? 2_500;
          retryIndex += 1;
          const jitterMs = Math.floor(Math.random() * 1_200);
          const burstBonusMs = !hasFreshHealthyModel && consecutiveBurstErrors >= 2 ? 1_000 : 0;
          const targetWaitMs =
            classified.code === 'RATE_LIMITED' && !hasFreshHealthyModel && classified.retryAfterSeconds
              ? Math.max(baseWait, Math.min(10_000, classified.retryAfterSeconds * 1000))
              : baseWait + burstBonusMs;
          const maxSafeWait = Math.max(0, deadline - Date.now() - 3_500);
          sleepMs = Math.min(targetWaitMs + jitterMs, maxSafeWait);
        }
      }
    } finally {
      releaseSlot();
    }

    if (sleepMs > 0) {
      await sleep(sleepMs);
    }
  }

  throw (
    lastError ||
    new AiServiceError({
      message: 'All available Gemini models are temporarily busy. Please retry this step shortly.',
      code: 'UPSTREAM_ERROR',
      status: 503,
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
// Agent 1: Skill-Gap & CV Research Analyst
// Tries live Google Search grounding first (fail-fast in ~115ms on 429).
// If search-grounding quota is temporarily exhausted on this API key, honestly
// falls back to fast structured Gemini analysis with NO fabricated URLs.
// -----------------------------------------------------------------------------
export async function runAgent1SkillGap(params: {
  cvText: string;
  targetGoal: string;
  forceRefresh?: boolean;
}): Promise<GapReport> {
  const trimmedCv = compactCv(params.cvText, 4800);
  const goal = params.targetGoal.trim();
  const cacheKey = makeCacheKey('agent1', { cv: trimmedCv, goal: goal.toLowerCase() });

  return runDeduplicated(
    cacheKey,
    async () => {
      const groundedPrompt = `
You are Agent 1 (Career & CV Skill-Gap Research Analyst) in TaleemPath AI.
Use Google Search to verify current hiring benchmarks and eligibility criteria for the Target Goal.
Analyze the ACTUAL CV below strictly against verified criteria. Never fabricate degrees, projects, deadlines, or metrics.

TARGET GOAL: ${goal}

CANDIDATE CV:
${trimmedCv}

Return ONLY valid JSON:
{
  "candidateSummary": "2 concise sentences strictly summarizing the candidate's degree, level, and domain.",
  "matchScore": 72,
  "marketContext": "1-2 concise sentences summarizing verified current requirements from your search.",
  "existingStrengths": ["strength 1 from CV", "strength 2 from CV", "strength 3 from CV"],
  "missingSkills": ["missing skill 1", "missing skill 2", "missing skill 3", "missing skill 4"],
  "cvWeaknesses": ["concrete CV improvement 1", "CV improvement 2", "CV improvement 3"],
  "actionableTip": "One high-impact realistic next step tailored to this exact candidate."
}`;

      let rawText = '';
      let verifiedSources: GroundedSource[] = [];
      let groundingMode: 'google_search' | 'standard_ai' = 'google_search';
      let groundingFallbackReason: GroundingFallbackReason | undefined;
      let groundingNote: string | undefined;
      let groundingRetryAfterSeconds: number | undefined;
      const agent1Start = Date.now();

      // Attempt 1: Live Google Search grounding (fast fail if quota is exhausted)
      if (isSearchGroundingAvailable()) {
        try {
          const interaction = await generateWithFallback({
            agentLabel: 'Agent1:Grounded',
            candidates: GROUNDED_SEARCH_MODELS,
            perAttemptTimeoutMs: SEARCH_ATTEMPT_TIMEOUT_MS,
            totalBudgetMs: SEARCH_ATTEMPT_TIMEOUT_MS + 1_500,
            backoffDelaysMs: [], // Fail fast into non-grounded fallback if search is overloaded/429
            trackModelCooldown: false, // 429 may be search-tool quota, not model quota!
            invoke: (candidate, reqOpts) =>
              ai.interactions.create(
                {
                  model: candidate.model,
                  input: groundedPrompt,
                  tools: [{ type: 'google_search' }],
                  generation_config: { thinking_level: candidate.thinkingLevel ?? 'minimal' },
                  store: false,
                },
                reqOpts,
              ),
          });
          rawText = interaction.output_text || '';
          verifiedSources = extractGroundedSources(interaction.steps);
          if (rawText && verifiedSources.length === 0) {
            groundingFallbackReason = 'no_citations_returned';
            groundingNote = NO_CITATIONS_NOTE;
          }
        } catch (err) {
          const classified = classifyGeminiError(err);
          if (classified.code === 'QUOTA_EXHAUSTED') {
            markSearchGroundingCooldown(classified.retryAfterSeconds);
            groundingMode = 'standard_ai';
            groundingFallbackReason = 'search_quota_exhausted';
            groundingNote = SEARCH_QUOTA_NOTE;
          } else if (classified.code === 'RATE_LIMITED') {
            markSearchGroundingCooldown(classified.retryAfterSeconds);
            groundingMode = 'standard_ai';
            groundingFallbackReason = 'search_rate_limited';
            groundingRetryAfterSeconds = classified.retryAfterSeconds;
            groundingNote = SEARCH_RATE_LIMIT_NOTE;
          } else if (classified.code === 'INVALID_API_KEY' || classified.code === 'MISSING_API_KEY') {
            throw classified;
          } else {
            markSearchGroundingCooldown(60);
            groundingMode = 'standard_ai';
            groundingFallbackReason = 'search_unavailable';
            groundingNote = SEARCH_UNAVAILABLE_NOTE;
          }
        }
      } else {
        groundingMode = 'standard_ai';
        groundingFallbackReason = 'search_rate_limited';
        groundingRetryAfterSeconds = Math.max(
          1,
          Math.ceil((searchGroundingCooldownUntil - Date.now()) / 1000),
        );
        groundingNote = SEARCH_RATE_LIMIT_NOTE;
      }

      // Attempt 2 (only if search grounding was throttled/unavailable): Fast structured AI analysis
      if (!rawText) {
        const standardPrompt = `
You are Agent 1 (Career & CV Skill-Gap Analyst) in TaleemPath AI.
Analyze the ACTUAL uploaded CV below carefully against well-established industry/scholarship standards for the Target Goal.
Strict honesty rules: never fabricate degrees, projects, live job deadlines, URLs, or fake citations.

TARGET GOAL: ${goal}

CANDIDATE CV:
${trimmedCv}

Return ONLY valid JSON matching the schema.`;

        const remainingAgent1BudgetMs = Math.max(15_000, TOTAL_REQUEST_BUDGET_MS - (Date.now() - agent1Start));
        const interaction = await generateWithFallback({
          agentLabel: 'Agent1:Fallback',
          candidates: TEXT_FALLBACK_MODELS,
          perAttemptTimeoutMs: PER_ATTEMPT_TIMEOUT_MS,
          totalBudgetMs: remainingAgent1BudgetMs,
          invoke: (candidate, reqOpts) =>
            ai.interactions.create(
              {
                model: candidate.model,
                input: standardPrompt,
                generation_config: { thinking_level: candidate.thinkingLevel ?? 'minimal' },
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: {
                    type: 'object',
                    properties: {
                      candidateSummary: { type: 'string' },
                      matchScore: { type: 'integer' },
                      marketContext: { type: 'string' },
                      existingStrengths: { type: 'array', items: { type: 'string' } },
                      missingSkills: { type: 'array', items: { type: 'string' } },
                      cvWeaknesses: { type: 'array', items: { type: 'string' } },
                      actionableTip: { type: 'string' },
                    },
                    required: [
                      'candidateSummary',
                      'matchScore',
                      'marketContext',
                      'existingStrengths',
                      'missingSkills',
                      'cvWeaknesses',
                      'actionableTip',
                    ],
                  },
                },
                store: false,
              },
              reqOpts,
            ),
        });
        rawText = interaction.output_text || '';
        verifiedSources = [];
        groundingMode = 'standard_ai';
        groundingFallbackReason = groundingFallbackReason || 'search_unavailable';
        groundingNote = groundingNote || SEARCH_UNAVAILABLE_NOTE;
      }

      const groundingStatus: GroundingStatus =
        groundingMode === 'google_search' && verifiedSources.length > 0
          ? 'live_grounded'
          : 'fallback_no_search';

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
            'Evaluated against standard industry and scholarship competencies for this target.',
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
            'Align your top portfolio projects directly with the core role requirements.',
        ),
        verifiedSources,
        groundingMode,
        groundingStatus,
        groundingFallbackReason,
        groundingNote,
        retryAfterSeconds: groundingRetryAfterSeconds,
      };
    },
    { useCache: !params.forceRefresh },
  );
}

// -----------------------------------------------------------------------------
// Agent 2: Verified 8-Week Roadmap Architect
// Tries Google Search grounding when quota is available; falls back honestly
// without fabricating URLs if search-grounding quota is temporarily exhausted.
// -----------------------------------------------------------------------------
export async function runAgent2Roadmap(params: {
  cvText: string;
  targetGoal: string;
  gapReport: GapReport;
  forceRefresh?: boolean;
}): Promise<RoadmapReport> {
  const goal = params.targetGoal.trim();
  const cvExcerpt = compactCv(params.cvText, 1800);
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

      const baseContext = `
TARGET GOAL: ${goal}
CANDIDATE SUMMARY: ${params.gapReport.candidateSummary}
STRENGTHS: ${params.gapReport.existingStrengths.join('; ')}
MISSING SKILLS: ${params.gapReport.missingSkills.join('; ')}
CV FIXES: ${params.gapReport.cvWeaknesses.join('; ')}
CV EXCERPT: ${cvExcerpt}`;

      let rawText = '';
      let freshSources: GroundedSource[] = [];
      let groundingMode: 'google_search' | 'standard_ai' = 'google_search';
      let groundingFallbackReason: GroundingFallbackReason | undefined;
      let groundingNote: string | undefined;
      let groundingRetryAfterSeconds: number | undefined;
      const agent2Start = Date.now();

      if (isSearchGroundingAvailable()) {
        const groundedPrompt = `
You are Agent 2 (Verified Career & Scholarship Roadmap Architect) in TaleemPath AI.
Use Google Search to find REAL, CURRENT official learning docs, scholarship portals, and free courses for this candidate.
Only include URLs returned by Google Search or from the verified sources below. Never fabricate URLs or deadlines.
${baseContext}
VERIFIED SOURCES ALREADY FOUND:
${existingCitations || '(Search for official sources)'}

Return ONLY valid JSON:
{
  "roadmapTitle": "8-Week Action Plan for ...",
  "overview": "2 concise sentences.",
  "weeks": [
    { "period": "Weeks 1 - 2", "focus": "Milestone", "tasks": ["task 1", "task 2", "task 3"], "freeResource": "Verified resource", "resourceUrl": "https://verified-url", "deliverable": "Tangible artifact" },
    { "period": "Weeks 3 - 4", "focus": "Milestone", "tasks": ["task 1", "task 2", "task 3"], "freeResource": "Verified resource", "resourceUrl": "https://verified-url", "deliverable": "Tangible artifact" },
    { "period": "Weeks 5 - 6", "focus": "Milestone", "tasks": ["task 1", "task 2", "task 3"], "freeResource": "Verified resource", "resourceUrl": "https://verified-url", "deliverable": "Tangible artifact" },
    { "period": "Weeks 7 - 8", "focus": "Milestone", "tasks": ["task 1", "task 2", "task 3"], "freeResource": "Verified resource", "resourceUrl": "https://verified-url", "deliverable": "Tangible artifact" }
  ],
  "recommendedCapstoneProject": "Concrete portfolio capstone.",
  "recommendedCertifications": [{ "name": "Credential name", "provider": "Official organization", "url": "https://official-url" }]
}`;

        try {
          const interaction = await generateWithFallback({
            agentLabel: 'Agent2:Grounded',
            candidates: GROUNDED_SEARCH_MODELS,
            perAttemptTimeoutMs: SEARCH_ATTEMPT_TIMEOUT_MS,
            totalBudgetMs: SEARCH_ATTEMPT_TIMEOUT_MS + 1_500,
            backoffDelaysMs: [],
            trackModelCooldown: false,
            invoke: (candidate, reqOpts) =>
              ai.interactions.create(
                {
                  model: candidate.model,
                  input: groundedPrompt,
                  tools: [{ type: 'google_search' }],
                  generation_config: { thinking_level: candidate.thinkingLevel ?? 'minimal' },
                  store: false,
                },
                reqOpts,
              ),
          });
          rawText = interaction.output_text || '';
          freshSources = extractGroundedSources(interaction.steps);
          if (rawText && freshSources.length === 0 && params.gapReport.verifiedSources.length === 0) {
            groundingFallbackReason = 'no_citations_returned';
            groundingNote = NO_CITATIONS_NOTE;
          }
        } catch (err) {
          const classified = classifyGeminiError(err);
          if (classified.code === 'QUOTA_EXHAUSTED') {
            markSearchGroundingCooldown(classified.retryAfterSeconds);
            groundingFallbackReason = 'search_quota_exhausted';
            groundingNote = SEARCH_QUOTA_NOTE;
          } else if (classified.code === 'RATE_LIMITED') {
            markSearchGroundingCooldown(classified.retryAfterSeconds);
            groundingFallbackReason = 'search_rate_limited';
            groundingRetryAfterSeconds = classified.retryAfterSeconds;
            groundingNote = SEARCH_RATE_LIMIT_NOTE;
          } else if (classified.code === 'INVALID_API_KEY' || classified.code === 'MISSING_API_KEY') {
            throw classified;
          } else {
            markSearchGroundingCooldown(60);
            groundingFallbackReason = 'search_unavailable';
            groundingNote = SEARCH_UNAVAILABLE_NOTE;
          }
          groundingMode = 'standard_ai';
        }
      } else {
        groundingMode = 'standard_ai';
        groundingFallbackReason = 'search_rate_limited';
        groundingRetryAfterSeconds = Math.max(
          1,
          Math.ceil((searchGroundingCooldownUntil - Date.now()) / 1000),
        );
        groundingNote = SEARCH_RATE_LIMIT_NOTE;
      }

      if (!rawText) {
        const standardPrompt = `
You are Agent 2 (Career & Scholarship Roadmap Architect) in TaleemPath AI.
Build a practical, realistic 8-week learning and portfolio roadmap (4 two-week phases, 3 concise tasks per phase) closing the candidate's exact skill gaps.
Strict honesty rule: live web search is temporarily unavailable, so DO NOT invent any URLs. Set resourceUrl and url to "" (empty string) and name real well-known topics/platforms (e.g., Official Python Documentation, FastAPI Tutorial, Docker Docs) without fabricating links or deadlines.
${baseContext}

Return ONLY valid JSON matching the schema.`;

        const remainingAgent2BudgetMs = Math.max(15_000, TOTAL_REQUEST_BUDGET_MS - (Date.now() - agent2Start));
        const interaction = await generateWithFallback({
          agentLabel: 'Agent2:Roadmap',
          candidates: TEXT_FALLBACK_MODELS,
          perAttemptTimeoutMs: PER_ATTEMPT_TIMEOUT_MS,
          totalBudgetMs: remainingAgent2BudgetMs,
          invoke: (candidate, reqOpts) =>
            ai.interactions.create(
              {
                model: candidate.model,
                input: standardPrompt,
                generation_config: { thinking_level: candidate.thinkingLevel ?? 'minimal' },
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: {
                    type: 'object',
                    properties: {
                      roadmapTitle: { type: 'string' },
                      overview: { type: 'string' },
                      weeks: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            period: { type: 'string' },
                            focus: { type: 'string' },
                            tasks: { type: 'array', items: { type: 'string' } },
                            freeResource: { type: 'string' },
                            resourceUrl: { type: 'string' },
                            deliverable: { type: 'string' },
                          },
                          required: ['period', 'focus', 'tasks', 'freeResource', 'deliverable'],
                        },
                      },
                      recommendedCapstoneProject: { type: 'string' },
                      recommendedCertifications: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            name: { type: 'string' },
                            provider: { type: 'string' },
                            url: { type: 'string' },
                          },
                          required: ['name', 'provider'],
                        },
                      },
                    },
                    required: [
                      'roadmapTitle',
                      'overview',
                      'weeks',
                      'recommendedCapstoneProject',
                      'recommendedCertifications',
                    ],
                  },
                },
                store: false,
              },
              reqOpts,
            ),
        });
        rawText = interaction.output_text || '';
        groundingMode = 'standard_ai';
        groundingFallbackReason = groundingFallbackReason || 'search_unavailable';
        groundingNote = groundingNote || SEARCH_UNAVAILABLE_NOTE;
      }

      const mergedSources = [...freshSources, ...params.gapReport.verifiedSources].filter(
        (src, idx, arr) => arr.findIndex((x) => x.url === src.url) === idx,
      );
      const parsed = parseJsonObject<Partial<RoadmapReport>>(rawText);

      // In standard_ai fallback mode, drop any URLs to guarantee zero fabricated links.
      const allowUrls = groundingMode === 'google_search' && mergedSources.length > 0;
      const groundingStatus: GroundingStatus = allowUrls ? 'live_grounded' : 'fallback_no_search';

      const weeks = Array.isArray(parsed.weeks)
        ? parsed.weeks.slice(0, 6).map((w) => ({
            period: String(w.period || 'Phase'),
            focus: String(w.focus || 'Skill Development'),
            tasks: Array.isArray(w.tasks) ? w.tasks.map(String).slice(0, 5) : [],
            freeResource: String(w.freeResource || 'Official Documentation'),
            resourceUrl: allowUrls ? sanitizeHttpUrl(w.resourceUrl) : undefined,
            deliverable: String(w.deliverable || 'Completed milestone artifact'),
            verificationNote: w.verificationNote ? String(w.verificationNote) : undefined,
          }))
        : [];

      const recommendedCertifications = Array.isArray(parsed.recommendedCertifications)
        ? parsed.recommendedCertifications.slice(0, 5).map((c) => ({
            name: String(c.name || ''),
            provider: String(c.provider || ''),
            url: allowUrls ? sanitizeHttpUrl(c.url) : undefined,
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
        groundingMode,
        groundingStatus,
        groundingFallbackReason,
        groundingNote,
        retryAfterSeconds: groundingRetryAfterSeconds,
      };
    },
    { useCache: !params.forceRefresh },
  );
}

// -----------------------------------------------------------------------------
// Agent 3A: Generate Tailored Spoken Mock Interview Questions
// -----------------------------------------------------------------------------
export async function runAgent3GenerateQuestions(params: {
  cvText: string;
  targetGoal: string;
  gapReport: GapReport;
  forceRefresh?: boolean;
}): Promise<Array<{ question: string; category: string; focus: string }>> {
  const cvExcerpt = compactCv(params.cvText, 2600);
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

      const interaction = await generateWithFallback({
        agentLabel: 'Agent3:Questions',
        candidates: TEXT_FALLBACK_MODELS,
        perAttemptTimeoutMs: PER_ATTEMPT_TIMEOUT_MS,
        totalBudgetMs: TOTAL_REQUEST_BUDGET_MS,
        backoffDelaysMs: [2_500, 5_500, 9_000],
        maxAttempts: 6,
        invoke: (candidate, reqOpts) =>
          ai.interactions.create(
            {
              model: candidate.model,
              input: prompt,
              generation_config: { thinking_level: candidate.thinkingLevel ?? 'minimal' },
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
            },
            reqOpts,
          ),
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
// Agent 3B: Evaluate Spoken Interview Answer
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
CANDIDATE ANSWER: ${params.answer.slice(0, 3500)}
CANDIDATE CV CONTEXT: ${compactCv(params.cvText, 1500)}

Return ONLY valid JSON:
{
  "score": 8,
  "verdict": "Strong Answer" | "Solid Foundation" | "Needs More Depth" | "Early Draft",
  "strengths": ["Specific thing done well 1", "Specific thing done well 2"],
  "improvements": ["Concrete way to improve 1", "Concrete way to improve 2"],
  "feedback": "2-3 encouraging, honest sentences explaining the score.",
  "sampleBetterAnswer": "A concise, natural, high-scoring spoken answer (STAR format) grounded strictly in this candidate's actual CV."
}`;

  const interaction = await generateWithFallback({
    agentLabel: 'Agent3:Evaluate',
    candidates: TEXT_FALLBACK_MODELS,
    perAttemptTimeoutMs: PER_ATTEMPT_TIMEOUT_MS,
    totalBudgetMs: TOTAL_REQUEST_BUDGET_MS,
    invoke: (candidate, reqOpts) =>
      ai.interactions.create(
        {
          model: candidate.model,
          input: prompt,
          generation_config: { thinking_level: candidate.thinkingLevel ?? 'minimal' },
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
        },
        reqOpts,
      ),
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
  const interaction = await generateWithFallback({
    agentLabel: 'Audio:Transcribe',
    candidates: TRANSCRIBE_MODELS,
    perAttemptTimeoutMs: 25_000,
    totalBudgetMs: 35_000,
    backoffDelaysMs: [2_000],
    invoke: (candidate, reqOpts) =>
      audioAi.interactions.create(
        {
          model: candidate.model,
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
        },
        reqOpts,
      ),
  });
  return (interaction.output_text || '').trim();
}
