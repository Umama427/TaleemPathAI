import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Award,
  BookOpen,
  CheckCircle2,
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
} from './components/PipelineTracker';
import { SidebarControls } from './components/SidebarControls';
import { api, setAuthToken } from './lib/api';
import { downloadRoadmapPdf } from './lib/exportPdf';
import { GOAL_PRESETS, SAMPLE_CV_FILENAME, SAMPLE_CV_TEXT } from './lib/sampleCv';
import type {
  AgentStageStatus,
  AnalysisSummary,
  InterviewRecord,
  PublicUser,
  SavedAnalysis,
  WorkspaceTab,
} from './types';

function safeExternalUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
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
  const [reusedFlags, setReusedFlags] = useState<AgentStageCacheFlags>({});
  const [activeAnalysis, setActiveAnalysis] = useState<SavedAnalysis | null>(null);
  const [regeneratingRoadmap, setRegeneratingRoadmap] = useState(false);
  const [regeneratingQs, setRegeneratingQs] = useState(false);

  // Saved history & feedback
  const [historyList, setHistoryList] = useState<AnalysisSummary[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [bannerError, setBannerError] = useState('');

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
    setReusedFlags({});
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
    try {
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
      setAgent2Status('completed');
      return { ok: true as const };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Verified roadmap generation failed. Please retry.';
      setAgent2Status('error');
      setAgentErrors((prev) => ({ ...prev, agent2: message }));
      return { ok: false as const, message };
    }
  };

  const runAgent3Task = async (analysisId: string, forceRefresh = false) => {
    setAgent3Status('running');
    setAgentErrors((prev) => ({ ...prev, agent3: undefined }));
    try {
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
      setAgent3Status('completed');
      return { ok: true as const };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Could not generate interview questions. Please retry.';
      setAgent3Status('error');
      setAgentErrors((prev) => ({ ...prev, agent3: message }));
      return { ok: false as const, message };
    }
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
    setReusedFlags({});
    setRunningPipeline(true);
    setAgent1Status('running');
    setAgent2Status('pending');
    setAgent3Status('pending');

    try {
      // Agent 1: Google Search grounded CV skill-gap analysis
      const step1 = await api.runSkillGap(
        cvText,
        cvFilename || 'Uploaded_CV.txt',
        finalTargetGoal,
        forceRefresh,
      );
      setActiveAnalysis(step1.analysis);
      setReusedFlags({ agent1: Boolean(step1.reusedFromCache) });
      setAgent1Status('completed');
      setActiveTab('analysis');

      // Run Agent 2 (Roadmap) & Agent 3 (Interview Questions) concurrently
      // and independently so one failure never discards the other's result.
      const [res2, res3] = await Promise.allSettled([
        runAgent2Task(step1.analysisId, forceRefresh),
        runAgent3Task(step1.analysisId, forceRefresh),
      ]);

      const failures: string[] = [];
      if (res2.status === 'fulfilled' && !res2.value.ok) {
        failures.push(`Roadmap: ${res2.value.message}`);
      } else if (res2.status === 'rejected') {
        failures.push('Roadmap generation failed.');
      }
      if (res3.status === 'fulfilled' && !res3.value.ok) {
        failures.push(`Interview prep: ${res3.value.message}`);
      } else if (res3.status === 'rejected') {
        failures.push('Interview question generation failed.');
      }

      if (failures.length > 0) {
        setBannerError(
          `Skill-gap analysis saved. ${failures.join(' · ')} Use "Retry step" on any failed stage above.`,
        );
      }

      await refreshHistory();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Analysis pipeline failed. Please try again.';
      setAgent1Status('error');
      setAgentErrors({ agent1: message });
      setBannerError(message);
    } finally {
      setRunningPipeline(false);
    }
  };

  const handleRetryRoadmap = async (forceRefresh = false) => {
    if (!activeAnalysis || regeneratingRoadmap || runningPipeline) return;
    setBannerError('');
    setRegeneratingRoadmap(true);
    try {
      const result = await runAgent2Task(activeAnalysis.id, forceRefresh);
      if (!result.ok) {
        setBannerError(`Roadmap retry failed: ${result.message}`);
      } else {
        await refreshHistory();
      }
    } finally {
      setRegeneratingRoadmap(false);
    }
  };

  const handleRegenerateQuestions = async (forceRefresh = true) => {
    if (!activeAnalysis || regeneratingQs || runningPipeline) return;
    setBannerError('');
    setRegeneratingQs(true);
    try {
      const result = await runAgent3Task(activeAnalysis.id, forceRefresh);
      if (!result.ok) {
        setBannerError(`Interview prep retry failed: ${result.message}`);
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
            errors={agentErrors}
            reusedCache={reusedFlags}
            disabled={runningPipeline || regeneratingRoadmap || regeneratingQs}
            onRetry={{
              agent1: () => handleRunPipeline(false),
              agent2: activeAnalysis ? () => handleRetryRoadmap(false) : undefined,
              agent3: activeAnalysis ? () => handleRegenerateQuestions(false) : undefined,
            }}
          />

          {/* Error Notice */}
          {bannerError && (
            <div
              role="alert"
              className="rounded-2xl bg-red-50/90 border border-red-200/80 px-4 py-3.5 text-sm text-red-800 flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
              <span className="flex-1">{bannerError}</span>
              <button
                type="button"
                onClick={() => setBannerError('')}
                className="text-xs font-semibold text-red-700 hover:text-red-900 shrink-0"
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
                  <section className="glass-panel-strong rounded-3xl p-6 sm:p-7 flex flex-col md:flex-row md:items-center justify-between gap-6">
                    <div className="space-y-2.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span
                          className={`font-semibold ${
                            activeAnalysis.gapReport.groundingMode === 'standard_ai'
                              ? 'text-amber-700'
                              : 'text-blue-700'
                          }`}
                        >
                          {activeAnalysis.gapReport.groundingMode === 'standard_ai'
                            ? 'Fast AI Analysis'
                            : 'Verified Benchmark'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{activeAnalysis.cvFilename}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {activeAnalysis.gapReport.verifiedSources.length > 0
                            ? `${activeAnalysis.gapReport.verifiedSources.length} web sources cited`
                            : 'Search quota paused'}
                        </span>
                        {reusedFlags.agent1 && (
                          <>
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
                          </>
                        )}
                      </div>
                      <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-900 leading-snug">
                        {activeAnalysis.targetGoal}
                      </h2>
                      <p className="text-sm text-slate-700 leading-relaxed max-w-3xl">
                        {activeAnalysis.gapReport.candidateSummary}
                      </p>
                      <p className="text-xs sm:text-[13px] text-slate-600 leading-relaxed max-w-3xl pt-1 border-t border-slate-200/65">
                        <span className="font-semibold text-slate-800">Market context:</span>{' '}
                        {activeAnalysis.gapReport.marketContext}
                      </p>
                      {activeAnalysis.gapReport.groundingNote && (
                        <p className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-200/70 rounded-xl px-3 py-1.5 inline-block">
                          {activeAnalysis.gapReport.groundingNote}
                        </p>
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
                        )
                      }
                      className="btn-primary px-5 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
                    >
                      <Download className="w-4 h-4" />
                      <span>Download PDF</span>
                    </button>
                  </div>

                  {activeAnalysis.roadmapReport.groundingNote && (
                    <div className="rounded-2xl bg-amber-50/85 border border-amber-200/80 px-4 py-2.5 text-xs text-amber-900">
                      {activeAnalysis.roadmapReport.groundingNote}
                    </div>
                  )}

                  {activeAnalysis.roadmapReport.recommendedCapstoneProject && (
                    <section className="glass-panel-strong rounded-3xl p-5 sm:p-6 space-y-1.5">
                      <div className="text-xs font-semibold text-blue-700">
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

          {/* TAB 4: VERIFIED WEB SOURCES & EXTRACTED CV */}
          {activeTab === 'sources' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="glass-panel rounded-3xl p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <Globe2 className="w-5 h-5 text-blue-700" />
                  <h2 className="font-display text-base font-bold text-slate-900">
                    Verified Web Research Sources ({allSources.length})
                  </h2>
                </div>
                {allSources.length === 0 ? (
                  <p className="text-sm text-slate-600">
                    {activeAnalysis?.gapReport.groundingMode === 'standard_ai'
                      ? 'This analysis ran in fast AI mode because the live Google Search grounding quota is temporarily exhausted on this API key. No web citations or URLs were fabricated. Run a fresh check once search quota is available.'
                      : 'Run an analysis to inspect the live Google Search citations grounding your recommendations.'}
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

              <section className="glass-panel rounded-3xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileText className="w-5 h-5 text-blue-700" />
                    <h2 className="font-display text-base font-bold text-slate-900">
                      Parsed CV Text
                    </h2>
                  </div>
                  {cvFilename && (
                    <span className="text-xs text-slate-500 truncate max-w-[180px]">{cvFilename}</span>
                  )}
                </div>
                {cvText ? (
                  <pre className="whitespace-pre-wrap font-mono text-xs text-slate-700 leading-relaxed bg-white/60 border border-slate-200/70 rounded-2xl p-4 max-h-[420px] overflow-y-auto">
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
                  {historyList.map((item) => (
                    <div
                      key={item.id}
                      className="glass-panel rounded-2xl p-5 flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-3">
                          <span className="font-mono text-sm font-bold text-[#0F3D6E] tabular-nums">
                            {item.matchScore}% match
                          </span>
                          <span className="text-xs text-slate-500">
                            {new Date(item.updatedAt).toLocaleDateString()}
                          </span>
                        </div>
                        <h3 className="font-display text-base font-bold text-slate-900 leading-snug">
                          {item.targetGoal}
                        </h3>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="truncate max-w-[180px]">{item.cvFilename}</span>
                          <span aria-hidden="true">·</span>
                          <span>{item.hasRoadmap ? 'Roadmap saved' : 'Skill gap only'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{item.interviewCount} answers graded</span>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
                        <button
                          type="button"
                          onClick={() => handleLoadSavedAnalysis(item.id)}
                          className="text-xs font-semibold text-blue-700 hover:text-blue-900"
                        >
                          Open analysis
                        </button>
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
                  ))}
                </div>
              )}
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
