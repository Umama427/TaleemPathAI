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
  data: Record<string, unknown>;

  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (!(options.body instanceof FormData) && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, { ...options, headers });
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? ((await response.json()) as Record<string, unknown>)
    : {};

  if (!response.ok) {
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
  deliveryMode: 'email' | 'preview';
  previewCode?: string;
  notice?: string;
  expiresInSeconds?: number;
}

export const api = {
  health: () => request<{ ok: boolean; emailDeliveryConfigured: boolean }>('/api/health'),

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
    });
  },

  runSkillGap: (cvText: string, cvFilename: string, targetGoal: string) =>
    request<{ analysisId: string; gapReport: GapReport; analysis: SavedAnalysis }>(
      '/api/pipeline/analyze',
      {
        method: 'POST',
        body: JSON.stringify({ cvText, cvFilename, targetGoal }),
      },
    ),

  runRoadmap: (analysisId: string) =>
    request<{ roadmapReport: RoadmapReport; analysis: SavedAnalysis }>('/api/pipeline/roadmap', {
      method: 'POST',
      body: JSON.stringify({ analysisId }),
    }),

  generateInterviewQuestions: (analysisId: string) =>
    request<{ questions: InterviewQuestion[]; analysis: SavedAnalysis }>(
      '/api/interview/questions',
      {
        method: 'POST',
        body: JSON.stringify({ analysisId }),
      },
    ),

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
    });
  },

  listAnalyses: () => request<{ analyses: AnalysisSummary[] }>('/api/analyses'),

  getAnalysis: (id: string) => request<{ analysis: SavedAnalysis }>(`/api/analyses/${id}`),

  deleteAnalysis: (id: string) =>
    request<{ ok: boolean }>(`/api/analyses/${id}`, { method: 'DELETE' }),
};
