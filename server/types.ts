export type GroundingStatus = 'live_grounded' | 'cached' | 'fallback_no_search';

export type GroundingFallbackReason =
  | 'search_quota_exhausted'
  | 'search_rate_limited'
  | 'search_unavailable'
  | 'no_citations_returned';

export interface GroundedSource {
  title: string;
  url: string;
  domain?: string;
}

export interface GapReport {
  candidateSummary: string;
  matchScore: number;
  existingStrengths: string[];
  missingSkills: string[];
  cvWeaknesses: string[];
  actionableTip: string;
  marketContext: string;
  verifiedSources: GroundedSource[];
  groundingMode?: 'google_search' | 'standard_ai';
  groundingStatus?: GroundingStatus;
  groundingFallbackReason?: GroundingFallbackReason;
  groundingNote?: string;
  retryAfterSeconds?: number;
}

export interface RoadmapWeek {
  period: string;
  focus: string;
  tasks: string[];
  freeResource: string;
  resourceUrl?: string;
  deliverable: string;
  verificationNote?: string;
}

export interface RoadmapReport {
  roadmapTitle: string;
  overview: string;
  weeks: RoadmapWeek[];
  recommendedCapstoneProject: string;
  recommendedCertifications: Array<{ name: string; provider: string; url?: string }>;
  verifiedSources: GroundedSource[];
  groundingMode?: 'google_search' | 'standard_ai';
  groundingStatus?: GroundingStatus;
  groundingFallbackReason?: GroundingFallbackReason;
  groundingNote?: string;
  retryAfterSeconds?: number;
}

export interface InterviewEvaluation {
  score: number;
  verdict: string;
  strengths: string[];
  improvements: string[];
  feedback: string;
  sampleBetterAnswer: string;
}

export interface InterviewRecord {
  id: string;
  qNum: number;
  question: string;
  category: string;
  answer: string;
  evaluation: InterviewEvaluation;
  createdAt: string;
}

export interface SavedAnalysis {
  id: string;
  userId: string;
  title: string;
  targetGoal: string;
  cvFilename: string;
  cvText: string;
  gapReport: GapReport;
  roadmapReport: RoadmapReport | null;
  interviewQuestions: Array<{ question: string; category: string; focus: string }>;
  interviewHistory: InterviewRecord[];
  groundingStatus?: GroundingStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PublicUser {
  id: string;
  fullName: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
}

export interface VerificationChallenge {
  purpose: 'signup' | 'reset';
  codeHash: string;
  salt: string;
  expiresAt: number;
  attempts: number;
  lastSentAt: number;
}

export interface StoredUser {
  id: string;
  fullName: string;
  email: string;
  passwordHash: string;
  passwordSalt: string;
  emailVerified: boolean;
  createdAt: string;
  pendingSignupCode?: VerificationChallenge | null;
  pendingResetCode?: VerificationChallenge | null;
}

export interface StoredSession {
  tokenHash: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
}

export interface StoreSchema {
  users: StoredUser[];
  sessions: StoredSession[];
  analyses: SavedAnalysis[];
}
