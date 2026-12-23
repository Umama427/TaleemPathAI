import type {
  AnalysisSummary,
  GapReport,
  InterviewQuestion,
  InterviewRecord,
  PublicUser,
  RoadmapReport,
  SavedAnalysis,
} from '../types';

// Keep auth token strictly in JS memory (never localStorage/sessionStorage).
let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  retryAfterSeconds?: number;
  retryable?: boolean;
  data: Record<string, unknown>;

  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.code = typeof data.code === 'string' ? data.code : undefined;
    this.retryAfterSeconds =
      typeof data.retryAfterSeconds === 'number' && Number.isFinite(data.retryAfterSeconds)
        ? data.retryAfterSeconds
        : undefined;
    this.retryable = typeof data.retryable === 'boolean' ? data.retryable : undefined;
  }
}

interface RequestOptions extends RequestInit {
  timeoutMs?: number;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { timeoutMs = 20_000, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers || {});
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (!(fetchOptions.body instanceof FormData) && fetchOptions.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetch(path, {
      ...fetchOptions,
      headers,
      signal: fetchOptions.signal || controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError('The request timed out. Please retry this step.', 504, {
        code: 'TIMEOUT',
        retryable: true,
      });
    }
    throw new ApiError(
      err instanceof Error ? err.message : 'Network error. Please check your connection and retry.',
      0,
      { code: 'NETWORK_ERROR', retryable: true },
    );
  } finally {
    window.clearTimeout(timeoutId);
  }

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? ((await response.json()) as Record<string, unknown>)
    : {};

  if (!response.ok) {
    const headerRetryAfter = response.headers.get('retry-after');
    if (headerRetryAfter && typeof data.retryAfterSeconds !== 'number') {
      const parsed = Number(headerRetryAfter);
      if (Number.isFinite(parsed) && parsed > 0) {
        data.retryAfterSeconds = Math.ceil(parsed);
      }
    }
    throw new ApiError(
      typeof data.error === 'string' ? data.error : `Request failed (${response.status}).`,
      response.status,
      data,
    );
  }
  return data as T;
}

export interface VerificationDispatchResponse {
  message: string;
  email?: string;
  deliveryMode: 'email' | 'error';
  expiresInSeconds?: number;
}

export const api = {
  health: () =>
    request<{ ok: boolean; geminiConfigured?: boolean; emailDeliveryConfigured: boolean }>(
      '/api/health',
    ),

  signup: (fullName: string, email: string, password: string) =>
    request<VerificationDispatchResponse>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ fullName, email, password }),
    }),

  verifyEmail: (email: string, code: string) =>
    request<{ token: string; user: PublicUser; message?: string }>('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    }),

  resendVerification: (email: string) =>
    request<VerificationDispatchResponse>('/api/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  login: (email: string, password: string) =>
    request<{ token: string; user: PublicUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  forgotPassword: (email: string) =>
    request<VerificationDispatchResponse>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  resetPassword: (email: string, code: string, newPassword: string) =>
    request<{ message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email, code, newPassword }),
    }),

  me: () => request<{ user: PublicUser }>('/api/auth/me'),

  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  extractCv: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ filename: string; text: string; charCount: number }>('/api/cv/extract', {
      method: 'POST',
      body: form,
      timeoutMs: 30_000,
    });
  },

  runSkillGap: (
    cvText: string,
    cvFilename: string,
    targetGoal: string,
    forceRefresh = false,
    upgradeAnalysisId?: string,
  ) =>
    request<{
      analysisId: string;
      gapReport: GapReport;
      analysis: SavedAnalysis;
      reusedFromCache?: boolean;
      upgraded?: boolean;
      retryAfterSeconds?: number;
      groundingFallbackReason?: string;
      groundingNote?: string;
    }>('/api/pipeline/analyze', {
      method: 'POST',
      body: JSON.stringify({ cvText, cvFilename, targetGoal, forceRefresh, upgradeAnalysisId }),
      timeoutMs: 60_000,
    }),

  runRoadmap: (analysisId: string, forceRefresh = false) =>
    request<{
      roadmapReport: RoadmapReport;
      analysis: SavedAnalysis;
      reusedFromCache?: boolean;
    }>('/api/pipeline/roadmap', {
      method: 'POST',
      body: JSON.stringify({ analysisId, forceRefresh }),
      timeoutMs: 60_000,
    }),

  generateInterviewQuestions: (analysisId: string, forceRefresh = false) =>
    request<{
      questions: InterviewQuestion[];
      analysis: SavedAnalysis;
      reusedFromCache?: boolean;
    }>('/api/interview/questions', {
      method: 'POST',
      body: JSON.stringify({ analysisId, forceRefresh }),
      timeoutMs: 55_000,
    }),

  evaluateAnswer: (payload: {
    analysisId: string;
    qNum: number;
    question: string;
    category: string;
    answer: string;
  }) =>
    request<{ entry: InterviewRecord; analysis: SavedAnalysis }>('/api/interview/evaluate', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 55_000,
    }),

  resetInterview: (analysisId: string) =>
    request<{ ok: boolean; analysis: SavedAnalysis }>('/api/interview/reset', {
      method: 'POST',
      body: JSON.stringify({ analysisId }),
    }),

  transcribeAudio: (audioBlob: Blob) => {
    const form = new FormData();
    form.append('audio', audioBlob, 'answer.webm');
    return request<{ transcript: string }>('/api/interview/transcribe', {
      method: 'POST',
      body: form,
      timeoutMs: 45_000,
    });
  },

  listAnalyses: () => request<{ analyses: AnalysisSummary[] }>('/api/analyses'),

  getAnalysis: (id: string) => request<{ analysis: SavedAnalysis }>(`/api/analyses/${id}`),

  deleteAnalysis: (id: string) =>
    request<{ ok: boolean }>(`/api/analyses/${id}`, { method: 'DELETE' }),
};
