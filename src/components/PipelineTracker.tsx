import { CheckCircle2, Loader2, AlertCircle, RotateCcw } from 'lucide-react';
import type { AgentStageStatus } from '../types';

export interface AgentStageErrors {
  agent1?: string;
  agent2?: string;
  agent3?: string;
}

export interface AgentStageRetryHandlers {
  agent1?: () => void;
  agent2?: () => void;
  agent3?: () => void;
}

export interface AgentStageCacheFlags {
  agent1?: boolean;
  agent2?: boolean;
  agent3?: boolean;
}

export interface AgentStageNotes {
  agent1?: string;
  agent2?: string;
  agent3?: string;
}

interface PipelineTrackerProps {
  agent1: AgentStageStatus;
  agent2: AgentStageStatus;
  agent3: AgentStageStatus;
  matchScore?: number | null;
  verifiedSourceCount?: number;
  errors?: AgentStageErrors;
  onRetry?: AgentStageRetryHandlers;
  reusedCache?: AgentStageCacheFlags;
  stageNotes?: AgentStageNotes;
  disabled?: boolean;
}

export function PipelineTracker({
  agent1,
  agent2,
  agent3,
  matchScore,
  verifiedSourceCount,
  errors,
  onRetry,
  reusedCache,
  stageNotes,
  disabled,
}: PipelineTrackerProps) {
  const stages = [
    {
      key: 'agent1' as const,
      index: '01',
      title: 'Skill-Gap Research',
      detail: 'Checks live web requirements against your CV',
      status: agent1,
      error: errors?.agent1,
      note: stageNotes?.agent1,
      retry: onRetry?.agent1,
      cached: Boolean(reusedCache?.agent1),
      meta: typeof matchScore === 'number' && agent1 === 'completed' ? `${matchScore}% fit` : null,
    },
    {
      key: 'agent2' as const,
      index: '02',
      title: 'Verified 8-Week Roadmap',
      detail: 'Curates real courses, portals, and milestones',
      status: agent2,
      error: errors?.agent2,
      note: stageNotes?.agent2,
      retry: onRetry?.agent2,
      cached: Boolean(reusedCache?.agent2),
      meta:
        agent2 === 'completed'
          ? (verifiedSourceCount ?? 0) > 0
            ? `${verifiedSourceCount} sources cited`
            : 'Standard AI mode'
          : null,
    },
    {
      key: 'agent3' as const,
      index: '03',
      title: 'Voice Mock Interview',
      detail: 'Tailored Q&A with live mic transcription',
      status: agent3,
      error: errors?.agent3,
      note: stageNotes?.agent3,
      retry: onRetry?.agent3,
      cached: Boolean(reusedCache?.agent3),
      meta: agent3 === 'completed' ? '5 questions ready' : null,
    },
  ];

  const statusMeta = (status: AgentStageStatus) => {
    switch (status) {
      case 'completed':
        return {
          label: 'Ready',
          cls: 'text-emerald-700',
          icon: <CheckCircle2 className="w-4 h-4 text-emerald-600" />,
        };
      case 'running':
        return {
          label: 'Running',
          cls: 'text-blue-700',
          icon: <Loader2 className="w-4 h-4 text-blue-600 animate-spin" />,
        };
      case 'error':
        return {
          label: 'Retry needed',
          cls: 'text-red-700',
          icon: <AlertCircle className="w-4 h-4 text-red-600" />,
        };
      default:
        return { label: 'Waiting', cls: 'text-slate-500', icon: null };
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
      {stages.map((stage) => {
        const st = statusMeta(stage.status);
        const activeRing =
          stage.status === 'running'
            ? 'ring-2 ring-blue-500/25'
            : stage.status === 'error'
              ? 'ring-1 ring-red-400/45 bg-red-50/35'
              : stage.status === 'completed'
                ? 'bg-white/82'
                : '';
        return (
          <div
            key={stage.index}
            className={`glass-panel rounded-2xl p-4 transition-all duration-200 flex flex-col ${activeRing}`}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono text-xs font-medium text-slate-400 tabular-nums">
                {stage.index}
              </span>
              <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${st.cls}`}>
                {st.icon}
                <span>{st.label}</span>
              </span>
            </div>
            <div className="mt-2.5 flex items-baseline justify-between gap-2">
              <h3 className="font-display text-[15px] font-semibold text-slate-900 leading-snug">
                {stage.title}
              </h3>
              {stage.meta && (
                <span className="font-mono text-xs font-medium text-slate-600 tabular-nums whitespace-nowrap shrink-0">
                  {stage.meta}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              {stage.status === 'error' && stage.error
                ? stage.error
                : stage.status === 'running' && stage.note
                  ? stage.note
                  : stage.detail}
            </p>
            {stage.status === 'completed' && stage.cached && (
              <p className="text-[11px] font-medium text-blue-700/85 mt-1.5">
                Cached result (saved within 6h)
              </p>
            )}
            {stage.status === 'error' && stage.retry && (
              <button
                type="button"
                onClick={stage.retry}
                disabled={disabled}
                className="mt-3 self-start inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/85 hover:bg-white border border-red-200 text-xs font-semibold text-red-700 hover:text-red-900 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Retry step</span>
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
