import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Award,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  Globe2,
  History,
  Lightbulb,
  Loader2,
  LogOut,
  Menu,
  Mic,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { BrandMark } from './components/BrandMark';
import { MockInterviewStudio } from './components/MockInterviewStudio';
import {
  PipelineTracker,
  type AgentStageCacheFlags,
  type AgentStageErrors,
  type AgentStageNotes,
} from './components/PipelineTracker';
import { SidebarControls } from './components/SidebarControls';
import { api, ApiError, setAuthToken } from './lib/api';
import { downloadRoadmapPdf } from './lib/exportPdf';
import { GOAL_PRESETS, SAMPLE_CV_FILENAME, SAMPLE_CV_TEXT } from './lib/sampleCv';
import type {
  AgentStageStatus,
  AnalysisSummary,
  GroundingStatus,
  InterviewRecord,
  PublicUser,
  SavedAnalysis,
  WorkspaceTab,
} from './types';

interface ActiveAlert {
  kind: 'quota_exhausted' | 'rate_limited' | 'error';
  message: string;
  retryStage?: 'agent1' | 'agent2' | 'agent3';
}

function getEffectiveGroundingStatus(
  analysis: SavedAnalysis | null,
  reusedAgent1?: boolean,
): GroundingStatus {
  if (!analysis) return 'fallback_no_search';
  if (reusedAgent1 || analysis.groundingStatus === 'cached') return 'cached';
  if (analysis.groundingStatus) return analysis.groundingStatus;
  if (analysis.gapReport.groundingStatus) return analysis.gapReport.groundingStatus;
  return analysis.gapReport.groundingMode === 'google_search' &&
    analysis.gapReport.verifiedSources.length > 0
    ? 'live_grounded'
    : 'fallback_no_search';
}

function getFallbackReasonHeading(reason?: string): string {
  switch (reason) {
    case 'search_quota_exhausted':
      return 'Google Search grounding quota exhausted — fallback mode active';
    case 'search_rate_limited':
      return 'Google Search grounding rate-limited — fallback mode active';
    case 'no_citations_returned':
      return 'No verifiable web citations returned';
    default:
      return 'Google Search grounding unavailable — fallback mode active';
  }
}

function getHistoryStatusLabel(item: AnalysisSummary): {
  label: string;
  detail: string;
  className: string;
} {
  if (item.groundingStatus === 'cached') {
    return item.linksVerified
      ? {
          label: 'Cached · verified',
          detail: `${item.verifiedSourceCount} verified links`,
          className: 'text-blue-700',
        }
      : {
          label: 'Cached · unverified',
          detail: 'No verified links',
          className: 'text-amber-700',
        };
  }
  if (item.groundingStatus === 'live_grounded' && item.linksVerified) {
    return {
      label: 'Live grounded',
      detail: `${item.verifiedSourceCount} verified links`,
      className: 'text-emerald-700',
    };
  }
  return {
    label: 'Fallback (no search)',
    detail: 'No verified links',
    className: 'text-amber-700',
  };
}

function safeExternalUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

const AGENT1_RETRY_DELAYS_MS = [2_000];
const AGENT2_RETRY_DELAYS_MS = [2_000, 5_000];
const AGENT3_RETRY_DELAYS_MS = [2_500, 6_000];

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isRetryableAgentError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  if (err.code === 'QUOTA_EXHAUSTED' || err.code === 'INVALID_API_KEY' || err.code === 'MISSING_API_KEY') {
    return false;
  }
  if (err.status === 400 || err.status === 401 || err.status === 403 || err.status === 404) {
    return false;
  }
  return (
    err.status === 503 ||
    err.status === 429 ||
    err.status === 502 ||
    err.status === 504 ||
    err.code === 'UPSTREAM_ERROR' ||
    err.code === 'RATE_LIMITED' ||
    err.code === 'TIMEOUT'
  );
}

export default function App() {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('analysis');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // CV & Goal state
  const [cvText, setCvText] = useState('');
  const [cvFilename, setCvFilename] = useState('');
  const [uploadingCv, setUploadingCv] = useState(false);
  const [goalPreset, setGoalPreset] = useState(GOAL_PRESETS[0]);
  const [customGoal, setCustomGoal] = useState('');

  // Pipeline state
  const [runningPipeline, setRunningPipeline] = useState(false);
  const [agent1Status, setAgent1Status] = useState<AgentStageStatus>('pending');
  const [agent2Status, setAgent2Status] = useState<AgentStageStatus>('pending');
  const [agent3Status, setAgent3Status] = useState<AgentStageStatus>('pending');
  const [agentErrors, setAgentErrors] = useState<AgentStageErrors>({});
  const [agentNotes, setAgentNotes] = useState<AgentStageNotes>({});
  const [reusedFlags, setReusedFlags] = useState<AgentStageCacheFlags>({});
  const [activeAnalysis, setActiveAnalysis] = useState<SavedAnalysis | null>(null);
  const [regeneratingRoadmap, setRegeneratingRoadmap] = useState(false);
  const [regeneratingQs, setRegeneratingQs] = useState(false);
  const [groundingDetailsOpen, setGroundingDetailsOpen] = useState(false);
  const [retryingLiveSearch, setRetryingLiveSearch] = useState(false);
  const [searchCooldownSec, setSearchCooldownSec] = useState(0);
  const [searchRetryFeedback, setSearchRetryFeedback] = useState('');

  // Saved history & feedback
  const [historyList, setHistoryList] = useState<AnalysisSummary[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [bannerAlert, setBannerAlert] = useState<ActiveAlert | null>(null);
  const [retryCountdown, setRetryCountdown] = useState(0);

  const setBannerError = (message: string) => {
    setBannerAlert(message ? { kind: 'error', message } : null);
    if (!message) setRetryCountdown(0);
  };

  const setBannerFromError = (err: unknown, fallback: string, retryStage?: 'agent1' | 'agent2' | 'agent3') => {
    if (err instanceof ApiError && err.code === 'QUOTA_EXHAUSTED') {
      setRetryCountdown(0);
      setBannerAlert({
        kind: 'quota_exhausted',
        message: err.message,
      });
      return;
    }
    if (err instanceof ApiError && (err.code === 'RATE_LIMITED' || err.status === 429)) {
      const waitSec = Math.max(1, Math.min(120, Math.ceil(err.retryAfterSeconds ?? 15)));
      setRetryCountdown(waitSec);
      setBannerAlert({
        kind: 'rate_limited',
        message: err.message,
        retryStage,
      });
      return;
    }
    setRetryCountdown(0);
    setBannerAlert({
      kind: 'error',
      message: err instanceof Error ? err.message : fallback,
      retryStage,
    });
  };

  useEffect(() => {
    if (retryCountdown <= 0) return;
    const timer = window.setInterval(() => {
      setRetryCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryCountdown]);

  useEffect(() => {
    if (searchCooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setSearchCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [searchCooldownSec]);

  const finalTargetGoal =
    goalPreset === 'Custom Target'
      ? customGoal.trim() || 'Custom Career Goal'
      : customGoal.trim()
        ? `${goalPreset} — ${customGoal.trim()}`
        : goalPreset;

  const refreshHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const res = await api.listAnalyses();
      setHistoryList(res.analyses);
    } catch {
      // Non-blocking history fetch
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    if (user) {
      refreshHistory();
    }
  }, [user, refreshHistory]);

  const handleSignOut = async () => {
    try {
      await api.logout();
    } catch {
      // Clear local session regardless
    }
    setAuthToken(null);
    setUser(null);
    setActiveAnalysis(null);
    setHistoryList([]);
    setAgent1Status('pending');
    setAgent2Status('pending');
    setAgent3Status('pending');
    setAgentErrors({});
    setAgentNotes({});
    setReusedFlags({});
    setSearchRetryFeedback('');
    setSearchCooldownSec(0);
    setBannerError('');
  };

  const handleCvUpload = async (file: File) => {
    setBannerError('');
    setUploadingCv(true);
    try {
      const res = await api.extractCv(file);
      setCvText(res.text);
      setCvFilename(res.filename);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to extract text from this file.');
    } finally {
      setUploadingCv(false);
    }
  };

  const handleLoadSampleCv = () => {
    setBannerError('');
    setCvText(SAMPLE_CV_TEXT);
    setCvFilename(SAMPLE_CV_FILENAME);
  };

  const runAgent2Task = async (analysisId: string, forceRefresh = false) => {
    setAgent2Status('running');
    setAgentErrors((prev) => ({ ...prev, agent2: undefined }));
    setAgentNotes((prev) => ({ ...prev, agent2: 'Building your personalized 8-week roadmap...' }));

    const maxAutoRetries = AGENT2_RETRY_DELAYS_MS.length;
    let lastErr: unknown = null;

    for (let attempt = 0; attempt <= maxAutoRetries; attempt++) {
      try {
        if (attempt > 0) {
          setAgentNotes((prev) => ({
            ...prev,
            agent2: `Retrying roadmap automatically (${attempt}/${maxAutoRetries})...`,
          }));
        }
        const step2 = await api.runRoadmap(analysisId, forceRefresh);
        setActiveAnalysis((prev) =>
          prev && prev.id === analysisId
            ? {
                ...prev,
                roadmapReport: step2.roadmapReport,
                updatedAt: step2.analysis.updatedAt,
              }
            : step2.analysis,
        );
        setReusedFlags((prev) => ({ ...prev, agent2: Boolean(step2.reusedFromCache) }));
        setAgentNotes((prev) => ({ ...prev, agent2: undefined }));
        setAgent2Status('completed');
        if (step2.roadmapReport.groundingStatus === 'fallback_no_search' && step2.roadmapReport.retryAfterSeconds) {
          setSearchCooldownSec((prev) => Math.max(prev, Math.min(120, Math.ceil(step2.roadmapReport.retryAfterSeconds || 0))));
        }
        return { ok: true as const };
      } catch (err) {
        lastErr = err;
        const canRetry = attempt < maxAutoRetries && isRetryableAgentError(err);
        if (!canRetry) break;

        const baseDelay = AGENT2_RETRY_DELAYS_MS[attempt];
        const serverRetryMs =
          err instanceof ApiError && err.code === 'RATE_LIMITED' && err.retryAfterSeconds
            ? Math.min(20_000, Math.max(baseDelay, err.retryAfterSeconds * 1000))
            : baseDelay;
        const jitterMs = Math.floor(Math.random() * 600);
        const totalWaitMs = serverRetryMs + jitterMs;
        const waitSec = Math.max(1, Math.ceil(totalWaitMs / 1000));

        setAgentNotes((prev) => ({
          ...prev,
          agent2: `Gemini is busy — retrying automatically in ${waitSec}s (${attempt + 1}/${maxAutoRetries})...`,
        }));
        await sleepMs(totalWaitMs);
      }
    }

    const message =
      lastErr instanceof ApiError
        ? lastErr.message
        : 'Roadmap generation hit a temporary issue. Please retry this step.';
    setAgentNotes((prev) => ({ ...prev, agent2: undefined }));
    setAgent2Status('error');
    setAgentErrors((prev) => ({ ...prev, agent2: message }));
    return { ok: false as const, message, error: lastErr };
  };

  const runAgent3Task = async (analysisId: string, forceRefresh = false) => {
    setAgent3Status('running');
    setAgentErrors((prev) => ({ ...prev, agent3: undefined }));
    setAgentNotes((prev) => ({ ...prev, agent3: 'Preparing tailored interview questions...' }));

    const maxAutoRetries = AGENT3_RETRY_DELAYS_MS.length;
    let lastErr: unknown = null;

    for (let attempt = 0; attempt <= maxAutoRetries; attempt++) {
      try {
        if (attempt > 0) {
          setAgentNotes((prev) => ({
            ...prev,
            agent3: `Retrying interview prep automatically (${attempt}/${maxAutoRetries})...`,
          }));
        }
        const step3 = await api.generateInterviewQuestions(analysisId, forceRefresh);
        setActiveAnalysis((prev) =>
          prev && prev.id === analysisId
            ? {
                ...prev,
                interviewQuestions: step3.questions,
                interviewHistory: forceRefresh ? [] : prev.interviewHistory,
                updatedAt: step3.analysis.updatedAt,
              }
            : step3.analysis,
        );
        setReusedFlags((prev) => ({ ...prev, agent3: Boolean(step3.reusedFromCache) }));
        setAgentNotes((prev) => ({ ...prev, agent3: undefined }));
        setAgent3Status('completed');
        return { ok: true as const };
      } catch (err) {
        lastErr = err;
        const canRetry = attempt < maxAutoRetries && isRetryableAgentError(err);
        if (!canRetry) break;

        const baseDelay = AGENT3_RETRY_DELAYS_MS[attempt];
        const serverRetryMs =
          err instanceof ApiError && err.code === 'RATE_LIMITED' && err.retryAfterSeconds
            ? Math.min(15_000, Math.max(baseDelay, err.retryAfterSeconds * 1000))
            : baseDelay;
        const totalWaitMs = serverRetryMs + Math.floor(Math.random() * 500);
        const waitSec = Math.max(1, Math.ceil(totalWaitMs / 1000));
        setAgentNotes((prev) => ({
          ...prev,
          agent3: `Gemini is busy — retrying automatically in ${waitSec}s...`,
        }));
        await sleepMs(totalWaitMs);
      }
    }

    const message =
      lastErr instanceof Error ? lastErr.message : 'Could not generate interview questions. Please retry.';
    setAgentNotes((prev) => ({ ...prev, agent3: undefined }));
    setAgent3Status('error');
    setAgentErrors((prev) => ({ ...prev, agent3: message }));
    return { ok: false as const, message, error: lastErr };
  };

  const handleRunPipeline = async (forceRefresh = false) => {
    if (runningPipeline) return;
    if (!cvText.trim()) {
      setBannerError('Please upload a CV or load the sample CS student CV first.');
      return;
    }
    if (goalPreset === 'Custom Target' && !customGoal.trim()) {
      setBannerError('Please enter your custom target career or scholarship goal.');
      return;
    }

    setMobileMenuOpen(false);
    setBannerError('');
    setAgentErrors({});
    setAgentNotes({});
    setReusedFlags({});
    setSearchRetryFeedback('');
    setGroundingDetailsOpen(false);
    setRunningPipeline(true);
    setAgent1Status('running');
    setAgent2Status('pending');
    setAgent3Status('pending');

    try {
      // Agent 1: Google Search grounded CV skill-gap analysis (with automatic retry)
      setAgentNotes({ agent1: 'Analyzing your CV and target requirements...' });
      const maxAgent1Retries = AGENT1_RETRY_DELAYS_MS.length;
      let step1: Awaited<ReturnType<typeof api.runSkillGap>> | null = null;
      let agent1Err: unknown = null;

      for (let attempt = 0; attempt <= maxAgent1Retries; attempt++) {
        try {
          if (attempt > 0) {
            setAgentNotes((prev) => ({
              ...prev,
              agent1: `Retrying skill-gap research automatically (${attempt}/${maxAgent1Retries})...`,
            }));
          }
          step1 = await api.runSkillGap(
            cvText,
            cvFilename || 'Uploaded_CV.txt',
            finalTargetGoal,
            forceRefresh,
          );
          break;
        } catch (err) {
          agent1Err = err;
          const canRetry = attempt < maxAgent1Retries && isRetryableAgentError(err);
          if (!canRetry) break;

          const baseDelay = AGENT1_RETRY_DELAYS_MS[attempt];
          const serverRetryMs =
            err instanceof ApiError && err.code === 'RATE_LIMITED' && err.retryAfterSeconds
              ? Math.min(15_000, Math.max(baseDelay, err.retryAfterSeconds * 1000))
              : baseDelay;
          const totalWaitMs = serverRetryMs + Math.floor(Math.random() * 500);
          const waitSec = Math.max(1, Math.ceil(totalWaitMs / 1000));
          setAgentNotes((prev) => ({
            ...prev,
            agent1: `Gemini is busy — retrying automatically in ${waitSec}s...`,
          }));
          await sleepMs(totalWaitMs);
        }
      }

      if (!step1) {
        throw agent1Err ?? new Error('Analysis pipeline failed. Please try again.');
      }

      setAgentNotes((prev) => ({ ...prev, agent1: undefined }));
      setActiveAnalysis(step1.analysis);
      setReusedFlags({ agent1: Boolean(step1.reusedFromCache) });
      setAgent1Status('completed');
      setActiveTab('analysis');
      if (step1.gapReport.groundingStatus === 'fallback_no_search' && step1.gapReport.retryAfterSeconds) {
        setSearchCooldownSec(Math.min(120, Math.ceil(step1.gapReport.retryAfterSeconds)));
      }

      // Run Agent 2 (Roadmap) & Agent 3 (Interview Questions) concurrently
      // and independently so one failure never discards the other's result.
      const [res2, res3] = await Promise.allSettled([
        runAgent2Task(step1.analysisId, forceRefresh),
        runAgent3Task(step1.analysisId, forceRefresh),
      ]);

      const failures: string[] = [];
      let prioritizedErr: { err: unknown; stage: 'agent2' | 'agent3' } | null = null;
      if (res2.status === 'fulfilled' && !res2.value.ok) {
        failures.push(`Roadmap: ${res2.value.message}`);
        prioritizedErr = { err: res2.value.error, stage: 'agent2' };
      } else if (res2.status === 'rejected') {
        failures.push('Roadmap generation failed.');
      }
      if (res3.status === 'fulfilled' && !res3.value.ok) {
        failures.push(`Interview prep: ${res3.value.message}`);
        if (!prioritizedErr) prioritizedErr = { err: res3.value.error, stage: 'agent3' };
      } else if (res3.status === 'rejected') {
        failures.push('Interview question generation failed.');
      }

      if (prioritizedErr && prioritizedErr.err instanceof ApiError && (prioritizedErr.err.code === 'QUOTA_EXHAUSTED' || prioritizedErr.err.code === 'RATE_LIMITED')) {
        setBannerFromError(prioritizedErr.err, failures.join(' · '), prioritizedErr.stage);
      } else if (failures.length > 0) {
        setBannerError(
          `Skill-gap analysis saved. ${failures.join(' · ')} Use "Retry step" on any failed stage above.`,
        );
      }

      await refreshHistory();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Analysis pipeline failed. Please try again.';
      setAgentNotes((prev) => ({ ...prev, agent1: undefined }));
      setAgent1Status('error');
      setAgentErrors({ agent1: message });
      setBannerFromError(err, message, 'agent1');
    } finally {
      setRunningPipeline(false);
    }
  };

  // Retries ONLY Agent 2 using the already-saved Agent 1 analysis (never re-calls Agent 1 or 3).
  const handleRetryRoadmap = async (forceRefresh = false) => {
    if (!activeAnalysis || regeneratingRoadmap || runningPipeline) return;
    setBannerError('');
    setRegeneratingRoadmap(true);
    try {
      const result = await runAgent2Task(activeAnalysis.id, forceRefresh);
      if (!result.ok) {
        setBannerFromError(result.error, `Roadmap retry failed: ${result.message}`, 'agent2');
      } else {
        await refreshHistory();
      }
    } finally {
      setRegeneratingRoadmap(false);
    }
  };

  // Retries live Google Search grounding without wiping the existing Role Fit analysis.
  const handleRetryLiveSearch = async () => {
    if (!activeAnalysis || retryingLiveSearch || runningPipeline || searchCooldownSec > 0) return;
    setSearchRetryFeedback('');
    setRetryingLiveSearch(true);
    try {
      const res = await api.runSkillGap(
        activeAnalysis.cvText,
        activeAnalysis.cvFilename,
        activeAnalysis.targetGoal,
        true,
        activeAnalysis.id,
      );
      if (res.upgraded && res.gapReport.groundingStatus === 'live_grounded') {
        setActiveAnalysis((prev) =>
          prev && prev.id === activeAnalysis.id
            ? {
                ...prev,
                gapReport: res.gapReport,
                groundingStatus: 'live_grounded',
                updatedAt: res.analysis.updatedAt,
              }
            : res.analysis,
        );
        setReusedFlags((prev) => ({ ...prev, agent1: false }));
        setGroundingDetailsOpen(false);
        setSearchRetryFeedback('Live web sources verified and added to your analysis.');
        await refreshHistory();
      } else {
        const waitSec = Math.max(15, Math.min(120, Math.ceil(res.retryAfterSeconds ?? 60)));
        setSearchCooldownSec(waitSec);
        setSearchRetryFeedback(
          'Live web search is still temporarily limited. Your existing analysis was kept intact.',
        );
      }
    } catch {
      setSearchCooldownSec(30);
      setSearchRetryFeedback(
        'Could not reach live web search right now. Your existing analysis was kept intact.',
      );
    } finally {
      setRetryingLiveSearch(false);
    }
  };

  const handleRegenerateQuestions = async (forceRefresh = true) => {
    if (!activeAnalysis || regeneratingQs || runningPipeline) return;
    setBannerError('');
    setRegeneratingQs(true);
    try {
      const result = await runAgent3Task(activeAnalysis.id, forceRefresh);
      if (!result.ok) {
        setBannerFromError(result.error, `Interview prep retry failed: ${result.message}`, 'agent3');
      } else {
        await refreshHistory();
      }
    } finally {
      setRegeneratingQs(false);
    }
  };

  const handleLoadSavedAnalysis = async (id: string) => {
    setBannerError('');
    setAgentErrors({});
    setReusedFlags({});
    try {
      const res = await api.getAnalysis(id);
      const a = res.analysis;
      setActiveAnalysis(a);
      setCvText(a.cvText);
      setCvFilename(a.cvFilename);
      setAgent1Status('completed');
      setAgent2Status(a.roadmapReport ? 'completed' : 'pending');
      setAgent3Status(a.interviewQuestions.length > 0 ? 'completed' : 'pending');
      setActiveTab('analysis');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Could not load saved analysis.');
    }
  };

  const handleDeleteSavedAnalysis = async (id: string) => {
    try {
      await api.deleteAnalysis(id);
      setHistoryList((prev) => prev.filter((item) => item.id !== id));
      if (activeAnalysis?.id === id) {
        setActiveAnalysis(null);
        setAgent1Status('pending');
        setAgent2Status('pending');
        setAgent3Status('pending');
        setAgentErrors({});
        setReusedFlags({});
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Could not delete analysis.');
    }
  };

  const handleInterviewHistoryUpdated = (next: InterviewRecord[]) => {
    setActiveAnalysis((prev) => (prev ? { ...prev, interviewHistory: next } : prev));
    refreshHistory();
  };

  if (!user) {
    return <AuthScreen onAuthenticated={(u) => setUser(u)} />;
  }

  const allSources = activeAnalysis
    ? [...(activeAnalysis.roadmapReport?.verifiedSources || []), ...(activeAnalysis.gapReport.verifiedSources || [])].filter(
        (src, idx, arr) => arr.findIndex((x) => x.url === src.url) === idx,
      )
    : [];

  const effectiveGroundingStatus = getEffectiveGroundingStatus(activeAnalysis, reusedFlags.agent1);
  const isFallbackNoSearch =
    Boolean(activeAnalysis) &&
    (activeAnalysis?.gapReport.groundingStatus === 'fallback_no_search' ||
      activeAnalysis?.gapReport.groundingMode === 'standard_ai' ||
      allSources.length === 0);
  const activeFallbackNote =
    activeAnalysis?.roadmapReport?.groundingNote || activeAnalysis?.gapReport.groundingNote;
  const activeFallbackReason =
    activeAnalysis?.roadmapReport?.groundingFallbackReason ||
    activeAnalysis?.gapReport.groundingFallbackReason;
  const isCachedResult = effectiveGroundingStatus === 'cached';

  const navItems: Array<{ id: WorkspaceTab; label: string }> = [
    { id: 'analysis', label: 'Skill Gaps' },
    { id: 'roadmap', label: 'Roadmap' },
    { id: 'interview', label: 'Interview' },
    { id: 'sources', label: 'Sources' },
    { id: 'history', label: 'History' },
  ];

  const userInitials = user.fullName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');

  return (
    <div className="glass-canvas min-h-screen w-full flex flex-col">
      {/* Top Bar Contract: Single Row, 3 Zones */}
      <header className="glass-nav sticky top-0 z-30 h-16 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-6">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open CV and target setup"
            className="lg:hidden p-2 -ml-1 rounded-xl text-slate-700 hover:bg-white/60 transition-colors shrink-0"
          >
            <Menu className="w-5 h-5" />
          </button>
          <BrandMark className="w-8 h-8" />
          <span className="font-display text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            TaleemPath AI
          </span>
        </div>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600" aria-label="Workspace sections">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative py-1 transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'text-slate-950 font-semibold' : 'hover:text-slate-900'
                }`}
              >
                {item.label}
                {active && (
                  <span className="absolute left-0 right-0 -bottom-[19px] h-[2px] rounded-full bg-blue-700" />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden sm:flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#0F3D6E] to-[#1D4ED8] text-white text-xs font-bold flex items-center justify-center shrink-0">
              {userInitials || 'U'}
            </div>
            <span className="text-xs font-semibold text-slate-800 max-w-[120px] truncate hidden xl:block">
              {user.fullName}
            </span>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-700 hover:text-slate-950 hover:bg-white/65 border border-slate-200/70 transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      {/* Mobile Slide-Over Sidebar Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/25 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-[310px] max-w-[88vw] h-full glass-panel-strong p-5 overflow-y-auto z-10 shadow-2xl">
            <SidebarControls
              cvFilename={cvFilename}
              cvText={cvText}
              uploadingCv={uploadingCv}
              onFileSelected={handleCvUpload}
              onLoadSampleCv={handleLoadSampleCv}
              onClearCv={() => {
                setCvText('');
                setCvFilename('');
              }}
              goalPreset={goalPreset}
              onGoalPresetChange={setGoalPreset}
              customGoal={customGoal}
              onCustomGoalChange={setCustomGoal}
              onRunAnalysis={() => handleRunPipeline(false)}
              runningPipeline={runningPipeline}
              matchScore={activeAnalysis?.gapReport.matchScore ?? null}
              onCloseMobile={() => setMobileMenuOpen(false)}
            />
          </aside>
        </div>
      )}

      {/* Main Workspace Shell */}
      <div className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6 grid grid-cols-1 lg:grid-cols-[296px_minmax(0,1fr)] gap-6 items-start">
        {/* Desktop Persistent Glass Sidebar */}
        <aside className="hidden lg:flex flex-col glass-panel rounded-3xl p-5 sticky top-22 min-h-[calc(100vh-116px)]">
          <SidebarControls
            cvFilename={cvFilename}
            cvText={cvText}
            uploadingCv={uploadingCv}
            onFileSelected={handleCvUpload}
            onLoadSampleCv={handleLoadSampleCv}
            onClearCv={() => {
              setCvText('');
              setCvFilename('');
            }}
            goalPreset={goalPreset}
            onGoalPresetChange={setGoalPreset}
            customGoal={customGoal}
            onCustomGoalChange={setCustomGoal}
            onRunAnalysis={() => handleRunPipeline(false)}
            runningPipeline={runningPipeline}
            matchScore={activeAnalysis?.gapReport.matchScore ?? null}
          />
        </aside>

        {/* Main Viewport */}
        <main className="min-w-0 space-y-6 pb-12">
          {/* Mobile Setup CTA + Scrollable Tab Strip */}
          <div className="flex flex-col gap-3 md:hidden">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="glass-panel w-full py-2.5 px-4 rounded-2xl text-xs font-semibold text-slate-800 inline-flex items-center justify-between"
            >
              <span className="inline-flex items-center gap-2 truncate">
                <SlidersHorizontal className="w-4 h-4 text-blue-700 shrink-0" />
                <span className="truncate">
                  {cvFilename ? `${cvFilename} · ${finalTargetGoal}` : 'Upload CV & Select Target Goal'}
                </span>
              </span>
              <span className="text-blue-700 shrink-0 ml-2">Configure</span>
            </button>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-all ${
                      active
                        ? 'bg-[#0F3D6E] text-white shadow-sm'
                        : 'glass-panel text-slate-700'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Pipeline Tracker */}
          <PipelineTracker
            agent1={agent1Status}
            agent2={agent2Status}
            agent3={agent3Status}
            matchScore={activeAnalysis?.gapReport.matchScore ?? null}
            verifiedSourceCount={allSources.length}
            errors={agentErrors}
            stageNotes={agentNotes}
            reusedCache={reusedFlags}
            disabled={runningPipeline || regeneratingRoadmap || regeneratingQs}
            onRetry={{
              agent1: () => handleRunPipeline(false),
              agent2: activeAnalysis ? () => handleRetryRoadmap(false) : undefined,
              agent3: activeAnalysis ? () => handleRegenerateQuestions(false) : undefined,
            }}
          />

          {/* Distinct Quota / Rate-Limit / Error Banner */}
          {bannerAlert && (
            <div
              role="alert"
              className={`rounded-2xl border px-4 py-3.5 text-sm flex items-start gap-2.5 ${
                bannerAlert.kind === 'rate_limited'
                  ? 'bg-amber-50/95 border-amber-300/80 text-amber-950'
                  : 'bg-red-50/95 border-red-200/85 text-red-900'
              }`}
            >
              <AlertCircle
                className={`w-4 h-4 mt-0.5 shrink-0 ${
                  bannerAlert.kind === 'rate_limited' ? 'text-amber-600' : 'text-red-600'
                }`}
              />
              <div className="flex-1 space-y-1">
                <div className="font-semibold">
                  {bannerAlert.kind === 'quota_exhausted'
                    ? 'Daily Gemini quota exhausted'
                    : bannerAlert.kind === 'rate_limited'
                      ? 'Temporary per-minute rate limit (HTTP 429)'
                      : 'Request paused'}
                </div>
                <p className="text-xs sm:text-[13px] leading-relaxed">{bannerAlert.message}</p>
                {bannerAlert.kind === 'quota_exhausted' && (
                  <p className="text-xs text-red-800/90">
                    Automatic retries are stopped to protect your quota. Upgrade billing in Google AI Studio or retry after the daily reset.
                  </p>
                )}
                {bannerAlert.kind === 'rate_limited' && (
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <span className="font-mono text-xs font-semibold tabular-nums text-amber-800">
                      {retryCountdown > 0 ? `Retry available in ${retryCountdown}s` : 'Ready to retry now'}
                    </span>
                    {bannerAlert.retryStage && (
                      <button
                        type="button"
                        disabled={retryCountdown > 0 || runningPipeline || regeneratingRoadmap || regeneratingQs}
                        onClick={() => {
                          if (bannerAlert.retryStage === 'agent1') handleRunPipeline(false);
                          else if (bannerAlert.retryStage === 'agent2') handleRetryRoadmap(false);
                          else handleRegenerateQuestions(false);
                        }}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-amber-900 bg-white/85 hover:bg-white border border-amber-300 rounded-lg px-2.5 py-1 disabled:opacity-50 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Retry step</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setBannerError('')}
                className={`text-xs font-semibold shrink-0 ${
                  bannerAlert.kind === 'rate_limited'
                    ? 'text-amber-800 hover:text-amber-950'
                    : 'text-red-700 hover:text-red-900'
                }`}
              >
                Dismiss
              </button>
            </div>
          )}

          {/* TAB 1: CV & SKILL GAP ANALYSIS */}
          {activeTab === 'analysis' && (
            <>
              {!activeAnalysis ? (
                <section className="glass-panel-strong rounded-3xl p-8 sm:p-12 text-center space-y-6">
                  <div className="max-w-xl mx-auto space-y-3">
                    <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
                      Welcome, {user.fullName.split(' ')[0]}. Start with your CV.
                    </h1>
                    <p className="text-sm sm:text-[15px] text-slate-600 leading-relaxed">
                      Upload any student or graduate CV (PDF, DOCX, or TXT), choose your career or scholarship target,
                      and run the verified 3-stage analysis powered by live Google Search research.
                    </p>
                  </div>
                  <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        handleLoadSampleCv();
                        setMobileMenuOpen(false);
                      }}
                      className="btn-primary px-6 py-2.5 rounded-xl text-sm font-semibold whitespace-nowrap"
                    >
                      Try With Sample CS CV
                    </button>
                    <button
                      type="button"
                      onClick={() => setMobileMenuOpen(true)}
                      className="glass-panel lg:hidden px-6 py-2.5 rounded-xl text-sm font-semibold text-slate-800 whitespace-nowrap"
                    >
                      Upload My Own CV
                    </button>
                  </div>
                </section>
              ) : (
                <div className="space-y-5">
                  {/* Executive Summary Card */}
                  <section className="glass-panel-strong print-card rounded-3xl p-6 sm:p-7 flex flex-col md:flex-row md:items-center justify-between gap-6">
                    <div className="space-y-2.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span
                          className={`font-semibold ${
                            isFallbackNoSearch
                              ? 'text-amber-700'
                              : isCachedResult
                                ? 'text-blue-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {isCachedResult
                            ? allSources.length > 0
                              ? 'Cached result · Verified links'
                              : 'Cached result · Unverified fallback'
                            : isFallbackNoSearch
                              ? 'Fallback mode (no live search)'
                              : 'Live Google Search grounded'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{activeAnalysis.cvFilename}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {allSources.length > 0
                            ? `${allSources.length} web sources cited`
                            : '0 verified web links'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => handleRunPipeline(true)}
                          disabled={runningPipeline}
                          className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:text-blue-900 cursor-pointer disabled:opacity-50"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Run fresh check</span>
                        </button>
                      </div>
                      <h2 className="font-display print-heading text-xl sm:text-2xl font-bold text-slate-900 leading-snug">
                        {activeAnalysis.targetGoal}
                      </h2>
                      <p className="text-sm text-slate-700 leading-relaxed max-w-3xl">
                        {activeAnalysis.gapReport.candidateSummary}
                      </p>
                      <p className="text-xs sm:text-[13px] text-slate-600 leading-relaxed max-w-3xl pt-1 border-t border-slate-200/65">
                        <span className="font-semibold text-slate-800">Market context:</span>{' '}
                        {activeAnalysis.gapReport.marketContext}
                      </p>
                      {isFallbackNoSearch && (activeFallbackNote || activeAnalysis.gapReport.groundingNote) && (
                        <div className="rounded-xl bg-amber-50/75 border border-amber-200/70 px-3 py-2 text-xs text-amber-900 max-w-3xl">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium">
                              Standard AI Mode · Live web search temporarily limited
                            </span>
                            <div className="flex items-center gap-3 shrink-0">
                              <button
                                type="button"
                                onClick={handleRetryLiveSearch}
                                disabled={retryingLiveSearch || runningPipeline || searchCooldownSec > 0}
                                className="inline-flex items-center gap-1 font-semibold text-amber-900 hover:text-amber-950 disabled:opacity-55 cursor-pointer disabled:cursor-not-allowed"
                              >
                                {retryingLiveSearch ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <RotateCcw className="w-3 h-3" />
                                )}
                                <span>
                                  {retryingLiveSearch
                                    ? 'Checking search...'
                                    : searchCooldownSec > 0
                                      ? `Retry in ${searchCooldownSec}s`
                                      : 'Retry with live search'}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setGroundingDetailsOpen((prev) => !prev)}
                                className="inline-flex items-center gap-0.5 text-amber-800/85 hover:text-amber-950 font-medium cursor-pointer"
                              >
                                <span>{groundingDetailsOpen ? 'Hide' : 'Details'}</span>
                                {groundingDetailsOpen ? (
                                  <ChevronUp className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </div>
                          {groundingDetailsOpen && (
                            <p className="mt-2 pt-2 border-t border-amber-200/60 text-[11px] leading-relaxed text-amber-900/90">
                              {activeAnalysis.gapReport.groundingNote || activeFallbackNote}{' '}
                              Your {activeAnalysis.gapReport.matchScore}% Role Fit analysis stays saved if live search is still unavailable.
                            </p>
                          )}
                          {searchRetryFeedback && (
                            <p className="mt-1.5 text-[11px] text-amber-800/90">{searchRetryFeedback}</p>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="shrink-0 flex md:flex-col items-center gap-2 md:pl-6 md:border-l md:border-slate-200/70">
                      <div className="relative w-20 h-20 flex items-center justify-center">
                        <svg viewBox="0 0 100 100" className="w-20 h-20 -rotate-90">
                          <circle cx="50" cy="50" r="42" fill="none" stroke="rgba(148,163,184,0.25)" strokeWidth="9" />
                          <circle
                            cx="50"
                            cy="50"
                            r="42"
                            fill="none"
                            stroke="#1D4ED8"
                            strokeWidth="9"
                            strokeLinecap="round"
                            strokeDasharray={`${(activeAnalysis.gapReport.matchScore / 100) * 264} 264`}
                          />
                        </svg>
                        <span className="absolute font-mono text-lg font-bold text-slate-900 tabular-nums">
                          {activeAnalysis.gapReport.matchScore}%
                        </span>
                      </div>
                      <span className="text-xs font-semibold text-slate-600 whitespace-nowrap">
                        Role Fit
                      </span>
                    </div>
                  </section>

                  {/* Strengths & Gaps Two-Column Grid */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-stretch">
                    <section className="glass-panel rounded-3xl p-6 space-y-4">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                        <h3 className="font-display text-base font-bold text-slate-900">
                          Verified strengths in your CV
                        </h3>
                      </div>
                      <ul className="space-y-2.5 text-sm text-slate-700">
                        {activeAnalysis.gapReport.existingStrengths.map((item, idx) => (
                          <li key={idx} className="flex items-start gap-2.5 leading-relaxed">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-2 shrink-0" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </section>

                    <section className="glass-panel rounded-3xl p-6 space-y-4">
                      <div className="flex items-center gap-2">
                        <XCircle className="w-5 h-5 text-red-600" />
                        <h3 className="font-display text-base font-bold text-slate-900">
                          Priority skill &amp; eligibility gaps
                        </h3>
                      </div>
                      <ul className="space-y-2.5 text-sm text-slate-700">
                        {activeAnalysis.gapReport.missingSkills.map((item, idx) => (
                          <li key={idx} className="flex items-start gap-2.5 leading-relaxed">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-500 mt-2 shrink-0" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  </div>

                  {/* CV Fixes & Strategy Tip */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-stretch">
                    <section className="md:col-span-7 glass-panel rounded-3xl p-6 space-y-4">
                      <div className="flex items-center gap-2">
                        <FileText className="w-5 h-5 text-blue-700" />
                        <h3 className="font-display text-base font-bold text-slate-900">
                          Recommended CV improvements
                        </h3>
                      </div>
                      <ol className="space-y-3 text-sm text-slate-700">
                        {activeAnalysis.gapReport.cvWeaknesses.map((item, idx) => (
                          <li key={idx} className="flex items-start gap-3 leading-relaxed">
                            <span className="font-mono text-xs font-semibold text-blue-700 pt-0.5 tabular-nums shrink-0">
                              0{idx + 1}
                            </span>
                            <span>{item}</span>
                          </li>
                        ))}
                      </ol>
                    </section>

                    <section className="md:col-span-5 glass-panel rounded-3xl p-6 flex flex-col justify-between gap-4">
                      <div className="space-y-3">
                        <div className="flex items-center gap-2">
                          <Lightbulb className="w-5 h-5 text-amber-600" />
                          <h3 className="font-display text-base font-bold text-slate-900">
                            Highest-impact next move
                          </h3>
                        </div>
                        <p className="text-sm text-slate-700 leading-relaxed">
                          {activeAnalysis.gapReport.actionableTip}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2 pt-2">
                        <button
                          type="button"
                          onClick={() => setActiveTab('roadmap')}
                          className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap"
                        >
                          Open 8-Week Roadmap
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('interview')}
                          className="glass-panel px-4 py-2 rounded-xl text-xs font-semibold text-slate-800 whitespace-nowrap"
                        >
                          Start Voice Interview
                        </button>
                      </div>
                    </section>
                  </div>
                </div>
              )}
            </>
          )}

          {/* TAB 2: PERSONALIZED 8-WEEK ROADMAP */}
          {activeTab === 'roadmap' && (
            <>
              {!activeAnalysis?.roadmapReport ? (
                <div className="glass-panel rounded-3xl p-10 text-center space-y-4">
                  {agent2Status === 'running' || regeneratingRoadmap ? (
                    <>
                      <Loader2 className="w-6 h-6 text-blue-700 animate-spin mx-auto" />
                      <h3 className="font-display text-lg font-bold text-slate-900">
                        Researching verified courses &amp; scholarship portals...
                      </h3>
                      <p className="text-sm text-slate-600 max-w-md mx-auto">
                        We are confirming current, reputable resources via Google Search before building your 8-week schedule.
                      </p>
                    </>
                  ) : agent2Status === 'error' && activeAnalysis ? (
                    <>
                      <AlertCircle className="w-6 h-6 text-red-600 mx-auto" />
                      <h3 className="font-display text-lg font-bold text-slate-900">
                        Roadmap generation paused
                      </h3>
                      <p className="text-sm text-slate-600 max-w-md mx-auto">
                        {agentErrors.agent2 ||
                          'Your skill-gap analysis is saved. Retry this step to generate your verified 8-week roadmap.'}
                      </p>
                      <button
                        type="button"
                        onClick={() => handleRetryRoadmap(false)}
                        disabled={regeneratingRoadmap || runningPipeline}
                        className="btn-primary px-5 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                      >
                        <RotateCcw className="w-4 h-4" />
                        <span>Retry Roadmap</span>
                      </button>
                    </>
                  ) : activeAnalysis ? (
                    <>
                      <BookOpen className="w-6 h-6 text-blue-700 mx-auto" />
                      <h3 className="font-display text-lg font-bold text-slate-900">
                        Generate your 8-week roadmap
                      </h3>
                      <p className="text-sm text-slate-600 max-w-md mx-auto">
                        Build a verified, source-cited 8-week schedule using your completed skill-gap report.
                      </p>
                      <button
                        type="button"
                        onClick={() => handleRetryRoadmap(false)}
                        disabled={regeneratingRoadmap || runningPipeline}
                        className="btn-primary px-5 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                      >
                        <BookOpen className="w-4 h-4" />
                        <span>Generate Roadmap</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <BookOpen className="w-6 h-6 text-slate-400 mx-auto" />
                      <h3 className="font-display text-lg font-bold text-slate-900">
                        No roadmap generated yet
                      </h3>
                      <p className="text-sm text-slate-600 max-w-md mx-auto">
                        Run the verified analysis on your CV to generate a source-cited 8-week learning and application roadmap.
                      </p>
                    </>
                  )}
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-900">
                        {activeAnalysis.roadmapReport.roadmapTitle}
                      </h2>
                      <p className="text-sm text-slate-600 mt-1 max-w-2xl leading-relaxed">
                        {activeAnalysis.roadmapReport.overview}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        downloadRoadmapPdf(
                          activeAnalysis.targetGoal,
                          activeAnalysis.gapReport,
                          activeAnalysis.roadmapReport!,
                          effectiveGroundingStatus,
                        )
                      }
                      className="btn-primary px-5 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
                    >
                      <Download className="w-4 h-4" />
                      <span>Download PDF</span>
                    </button>
                  </div>

                  {activeAnalysis.roadmapReport.groundingStatus !== 'live_grounded' &&
                    activeAnalysis.roadmapReport.groundingNote && (
                      <div className="rounded-xl bg-amber-50/75 border border-amber-200/70 px-3.5 py-2 text-xs text-amber-900">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">
                            Standard AI Mode · Live web search temporarily limited
                          </span>
                          <div className="flex items-center gap-3 shrink-0">
                            <button
                              type="button"
                              onClick={handleRetryLiveSearch}
                              disabled={retryingLiveSearch || runningPipeline || searchCooldownSec > 0}
                              className="inline-flex items-center gap-1 font-semibold text-amber-900 hover:text-amber-950 disabled:opacity-55 cursor-pointer disabled:cursor-not-allowed"
                            >
                              {retryingLiveSearch ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <RotateCcw className="w-3 h-3" />
                              )}
                              <span>
                                {retryingLiveSearch
                                  ? 'Checking search...'
                                  : searchCooldownSec > 0
                                    ? `Retry in ${searchCooldownSec}s`
                                    : 'Retry with live search'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setGroundingDetailsOpen((prev) => !prev)}
                              className="inline-flex items-center gap-0.5 text-amber-800/85 hover:text-amber-950 font-medium cursor-pointer"
                            >
                              <span>{groundingDetailsOpen ? 'Hide' : 'Details'}</span>
                              {groundingDetailsOpen ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                        {groundingDetailsOpen && (
                          <p className="mt-2 pt-2 border-t border-amber-200/60 text-[11px] leading-relaxed text-amber-900/90">
                            {activeAnalysis.roadmapReport.groundingNote} Your existing analysis and roadmap remain saved.
                          </p>
                        )}
                      </div>
                    )}

                  {activeAnalysis.roadmapReport.recommendedCapstoneProject && (
                    <section
                      id="recommended-capstone"
                      className="glass-panel-strong print-card rounded-3xl p-5 sm:p-6 space-y-1.5"
                    >
                      <div className="print-heading text-xs font-semibold text-blue-700">
                        Recommended Portfolio Capstone
                      </div>
                      <p className="text-sm sm:text-[15px] text-slate-800 leading-relaxed">
                        {activeAnalysis.roadmapReport.recommendedCapstoneProject}
                      </p>
                    </section>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                    {activeAnalysis.roadmapReport.weeks.map((week, idx) => {
                      const safeResourceUrl = safeExternalUrl(week.resourceUrl);
                      return (
                        <article key={idx} className="glass-panel rounded-3xl p-6 flex flex-col gap-4">
                          <div className="space-y-1">
                            <span className="font-mono text-xs font-semibold text-blue-700">
                              {week.period}
                            </span>
                            <h3 className="font-display text-lg font-bold text-slate-900 leading-snug">
                              {week.focus}
                            </h3>
                          </div>

                          <ul className="space-y-2 text-sm text-slate-700 flex-1">
                            {week.tasks.map((task, tIdx) => (
                              <li key={tIdx} className="flex items-start gap-2.5 leading-relaxed">
                                <span className="w-1.5 h-1.5 rounded-full bg-slate-400 mt-2 shrink-0" />
                                <span>{task}</span>
                              </li>
                            ))}
                          </ul>

                          <div className="pt-3 border-t border-slate-200/70 space-y-2 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-slate-500">
                                {safeResourceUrl ? 'Verified resource' : 'Suggested topic / resource'}
                              </span>
                              {safeResourceUrl ? (
                                <a
                                  href={safeResourceUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:text-blue-900 hover:underline"
                                >
                                  <span>{week.freeResource}</span>
                                  <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                                </a>
                              ) : (
                                <span className="font-semibold text-slate-800">{week.freeResource}</span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <span className="font-semibold text-slate-500">Deliverable</span>
                              <span className="text-emerald-800 font-medium text-right">
                                {week.deliverable}
                              </span>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>

                  {activeAnalysis.roadmapReport.recommendedCertifications.length > 0 && (
                    <section className="glass-panel rounded-3xl p-6 space-y-4">
                      <div className="flex items-center gap-2">
                        <Award className="w-5 h-5 text-blue-700" />
                        <h3 className="font-display text-base font-bold text-slate-900">
                          Recommended Credentials &amp; Official Exams
                        </h3>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                        {activeAnalysis.roadmapReport.recommendedCertifications.map((cert, cIdx) => {
                          const safeUrl = safeExternalUrl(cert.url);
                          return (
                            <div
                              key={cIdx}
                              className="rounded-2xl bg-white/65 border border-slate-200/70 p-4 flex flex-col justify-between gap-2"
                            >
                              <div>
                                <div className="text-sm font-semibold text-slate-900 leading-snug">
                                  {cert.name}
                                </div>
                                <div className="text-xs text-slate-500 mt-0.5">{cert.provider}</div>
                              </div>
                              {safeUrl && (
                                <a
                                  href={safeUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline mt-1"
                                >
                                  <span>Visit official page</span>
                                  <ArrowUpRight className="w-3.5 h-3.5" />
                                </a>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </div>
              )}
            </>
          )}

          {/* TAB 3: LIVE VOICE MOCK INTERVIEW */}
          {activeTab === 'interview' && (
            <>
              {!activeAnalysis ? (
                <div className="glass-panel rounded-3xl p-10 text-center space-y-3">
                  <Mic className="w-6 h-6 text-slate-400 mx-auto" />
                  <h3 className="font-display text-lg font-bold text-slate-900">
                    Run CV analysis to unlock your live mock interview
                  </h3>
                  <p className="text-sm text-slate-600 max-w-md mx-auto">
                    Your interviewer crafts 5 spoken questions specifically around your projects, strengths, and skill gaps.
                  </p>
                </div>
              ) : (
                <MockInterviewStudio
                  analysisId={activeAnalysis.id}
                  targetGoal={activeAnalysis.targetGoal}
                  questions={activeAnalysis.interviewQuestions}
                  history={activeAnalysis.interviewHistory}
                  onHistoryUpdated={handleInterviewHistoryUpdated}
                  onRegenerateQuestions={() =>
                    handleRegenerateQuestions(activeAnalysis.interviewQuestions.length > 0)
                  }
                  regenerating={regeneratingQs}
                />
              )}
            </>
          )}

          {/* TAB 4: SEPARATED VERIFIED CITATIONS, FALLBACK NOTES & PARSED CV */}
          {activeTab === 'sources' && (
            <div className="space-y-5">
              {/* Grounding & Cache Summary Header */}
              <section className="glass-panel-strong rounded-3xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Research Provenance
                  </div>
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    {!activeAnalysis
                      ? 'No analysis loaded yet'
                      : isCachedResult
                        ? allSources.length > 0
                          ? 'Cached Result · Verified Citations'
                          : 'Cached Result · Unverified Fallback'
                        : allSources.length > 0
                          ? 'Live Google Search Grounded'
                          : 'Fallback Mode · Search Unavailable'}
                  </h2>
                  <p className="text-xs text-slate-600">
                    {!activeAnalysis
                      ? 'Run an analysis to inspect whether recommendations come from live Google Search citations or fallback mode.'
                      : isCachedResult
                        ? 'Loaded from your saved recent analysis to save Gemini API quota. Run a fresh check to query Google Search again.'
                        : allSources.length > 0
                          ? 'All external URLs below were returned directly by Google Search grounding during this run.'
                          : 'This run did not receive verified Google Search citations; URLs are strictly omitted.'}
                  </p>
                </div>
                {activeAnalysis && (
                  <button
                    type="button"
                    onClick={() => handleRunPipeline(true)}
                    disabled={runningPipeline}
                    className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Run fresh check</span>
                  </button>
                )}
              </section>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* 1. Verified Web Citations */}
                <section className="glass-panel rounded-3xl p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Globe2 className="w-5 h-5 text-emerald-700" />
                      <h3 className="font-display text-base font-bold text-slate-900">
                        Verified Web Citations ({allSources.length})
                      </h3>
                    </div>
                    {allSources.length > 0 && (
                      <span className="text-[11px] font-semibold text-emerald-700">
                        Live-verified links
                      </span>
                    )}
                  </div>
                  {allSources.length === 0 ? (
                    <p className="text-sm text-slate-600 leading-relaxed">
                      No verified web URLs are attached to this analysis. External links are shown here only when returned directly by live Google Search grounding.
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-200/70">
                      {allSources.map((src, i) => (
                        <li key={i} className="py-3 first:pt-0 last:pb-0">
                          <a
                            href={src.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="group flex items-start justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-slate-900 group-hover:text-blue-700 transition-colors truncate">
                                {src.title}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                                {src.domain || src.url}
                              </div>
                            </div>
                            <ArrowUpRight className="w-4 h-4 text-slate-400 group-hover:text-blue-700 shrink-0 mt-0.5" />
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {/* 2. Unverified Fallback Notes */}
                <section className="glass-panel rounded-3xl p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {isFallbackNoSearch ? (
                        <AlertCircle className="w-5 h-5 text-amber-600" />
                      ) : (
                        <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                      )}
                      <h3 className="font-display text-base font-bold text-slate-900">
                        Fallback Notes &amp; Verification Status
                      </h3>
                    </div>
                  </div>
                  {!activeAnalysis ? (
                    <p className="text-sm text-slate-600">
                      Any grounding fallbacks or search quota notices will appear separately here—never mixed with verified citations.
                    </p>
                  ) : isFallbackNoSearch ? (
                    <div className="rounded-2xl bg-amber-50/90 border border-amber-200/80 p-4 space-y-1.5 text-sm text-amber-950">
                      <div className="font-semibold text-xs uppercase tracking-wide text-amber-800">
                        {getFallbackReasonHeading(activeFallbackReason)}
                      </div>
                      <p className="text-xs sm:text-[13px] leading-relaxed">
                        {activeFallbackNote ||
                          'Live Google Search grounding was unavailable during this analysis. Guidance was generated using standard AI reasoning with zero fabricated URLs or deadlines.'}
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-2xl bg-emerald-50/85 border border-emerald-200/80 p-4 text-xs sm:text-[13px] text-emerald-900 leading-relaxed">
                      No fallback occurred for this analysis. Your recommendations and roadmap links are grounded in the verified web citations listed on the left.
                    </div>
                  )}
                </section>
              </div>

              {/* 3. Parsed Resume Text */}
              <section className="glass-panel rounded-3xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileText className="w-5 h-5 text-blue-700" />
                    <h3 className="font-display text-base font-bold text-slate-900">
                      Parsed Resume Text
                    </h3>
                  </div>
                  {cvFilename && (
                    <span className="text-xs text-slate-500 truncate max-w-[220px]">
                      {cvFilename} {cvText ? `· ${cvText.length.toLocaleString()} chars` : ''}
                    </span>
                  )}
                </div>
                {cvText ? (
                  <pre className="whitespace-pre-wrap font-mono text-xs text-slate-700 leading-relaxed bg-white/60 border border-slate-200/70 rounded-2xl p-4 max-h-[380px] overflow-y-auto">
                    {cvText}
                  </pre>
                ) : (
                  <p className="text-sm text-slate-600">
                    No CV uploaded yet. Upload a PDF, DOCX, or TXT file in the setup panel.
                  </p>
                )}
              </section>
            </div>
          )}

          {/* TAB 5: SAVED HISTORY */}
          {activeTab === 'history' && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-xl font-bold text-slate-900">
                  Saved Career Analyses
                </h2>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {historyList.length} saved
                </span>
              </div>

              {loadingHistory ? (
                <div className="glass-panel rounded-3xl p-8 text-center">
                  <Loader2 className="w-5 h-5 animate-spin text-blue-700 mx-auto" />
                </div>
              ) : historyList.length === 0 ? (
                <div className="glass-panel rounded-3xl p-10 text-center space-y-2">
                  <History className="w-6 h-6 text-slate-400 mx-auto" />
                  <h3 className="font-display text-base font-bold text-slate-900">
                    No saved analyses yet
                  </h3>
                  <p className="text-sm text-slate-600">
                    Completed analyses, verified roadmaps, and mock interview scores are saved privately to your account.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {historyList.map((item) => {
                    const statusMeta = getHistoryStatusLabel(item);
                    return (
                      <div
                        key={item.id}
                        className="glass-panel rounded-2xl p-5 flex flex-col justify-between gap-4"
                      >
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-3">
                            <span className="font-mono text-sm font-bold text-[#0F3D6E] tabular-nums">
                              {item.matchScore}% match
                            </span>
                            <span className={`text-[11px] font-semibold ${statusMeta.className}`}>
                              {statusMeta.label}
                            </span>
                          </div>
                          <h3 className="font-display text-base font-bold text-slate-900 leading-snug">
                            {item.targetGoal}
                          </h3>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span className="truncate max-w-[160px]">{item.cvFilename}</span>
                            <span aria-hidden="true">·</span>
                            <span>{statusMeta.detail}</span>
                            <span aria-hidden="true">·</span>
                            <span>{item.hasRoadmap ? 'Roadmap saved' : 'Skill gap only'}</span>
                            <span aria-hidden="true">·</span>
                            <span>{item.interviewCount} answers graded</span>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => handleLoadSavedAnalysis(item.id)}
                              className="text-xs font-semibold text-blue-700 hover:text-blue-900 cursor-pointer"
                            >
                              Open analysis
                            </button>
                            <span className="text-[11px] text-slate-400">
                              {new Date(item.updatedAt).toLocaleDateString()}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteSavedAnalysis(item.id)}
                            aria-label={`Delete ${item.targetGoal}`}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50/70 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
