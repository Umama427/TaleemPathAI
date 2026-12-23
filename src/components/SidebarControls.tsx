import { useRef, useState, type DragEvent } from 'react';
import {
  FileText,
  Loader2,
  Rocket,
  Target,
  Upload,
  X,
} from 'lucide-react';
import { GOAL_PRESETS } from '../lib/sampleCv';

interface SidebarControlsProps {
  cvFilename: string;
  cvText: string;
  uploadingCv: boolean;
  onFileSelected: (file: File) => void;
  onLoadSampleCv: () => void;
  onClearCv: () => void;
  goalPreset: string;
  onGoalPresetChange: (value: string) => void;
  customGoal: string;
  onCustomGoalChange: (value: string) => void;
  onRunAnalysis: () => void;
  runningPipeline: boolean;
  matchScore: number | null;
  onCloseMobile?: () => void;
}

export function SidebarControls({
  cvFilename,
  cvText,
  uploadingCv,
  onFileSelected,
  onLoadSampleCv,
  onClearCv,
  goalPreset,
  onGoalPresetChange,
  customGoal,
  onCustomGoalChange,
  onRunAnalysis,
  runningPipeline,
  matchScore,
  onCloseMobile,
}: SidebarControlsProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onFileSelected(file);
  };

  return (
    <div className="flex flex-col h-full gap-5">
      {onCloseMobile && (
        <div className="flex items-center justify-between lg:hidden pb-2 border-b border-slate-200/70">
          <span className="font-display text-sm font-bold text-slate-900">
            CV &amp; Target Setup
          </span>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close setup panel"
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* CV Upload Card */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <FileText className="w-4 h-4 text-blue-700" />
          <span>Candidate CV</span>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx,.txt,.md"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onFileSelected(file);
            e.target.value = '';
          }}
        />

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => !uploadingCv && fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`rounded-2xl border border-dashed p-4 text-center cursor-pointer transition-all ${
            dragging
              ? 'border-blue-500 bg-blue-50/70'
              : 'border-slate-300/80 bg-white/55 hover:bg-white/80 hover:border-blue-400'
          }`}
        >
          {uploadingCv ? (
            <div className="py-2 flex flex-col items-center gap-2 text-blue-700">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-xs font-medium">Extracting CV text...</span>
            </div>
          ) : (
            <div className="space-y-1.5 py-1">
              <div className="w-9 h-9 rounded-xl bg-blue-600/10 text-blue-700 flex items-center justify-center mx-auto">
                <Upload className="w-4 h-4" />
              </div>
              <div className="text-xs font-semibold text-slate-800">
                Upload PDF, DOCX, or TXT
              </div>
              <div className="text-[11px] text-slate-500">Drag &amp; drop or click to browse</div>
            </div>
          )}
        </div>

        {cvText ? (
          <div className="rounded-xl bg-emerald-50/75 border border-emerald-200/70 px-3 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-emerald-900 truncate">{cvFilename}</div>
              <div className="font-mono text-[11px] text-emerald-700 tabular-nums">
                {cvText.length.toLocaleString()} characters parsed
              </div>
            </div>
            <button
              type="button"
              onClick={onClearCv}
              aria-label="Remove loaded CV"
              className="text-emerald-700 hover:text-emerald-900 p-1 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onLoadSampleCv}
            className="w-full py-2 px-3 rounded-xl text-xs font-semibold text-slate-700 bg-white/70 hover:bg-white border border-slate-200/80 transition-colors"
          >
            Load Sample CS Student CV
          </button>
        )}
      </div>

      <div className="h-px bg-slate-200/70" />

      {/* Target Goal Selector */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <Target className="w-4 h-4 text-blue-700" />
          <span>Target Goal</span>
        </div>

        <div className="space-y-2.5">
          <div>
            <label htmlFor="goal-preset" className="block text-[11px] font-medium text-slate-500 mb-1">
              Career or scholarship track
            </label>
            <select
              id="goal-preset"
              value={goalPreset}
              onChange={(e) => onGoalPresetChange(e.target.value)}
              className="glass-input w-full h-10 rounded-xl px-3 text-xs sm:text-[13px] font-medium text-slate-800"
            >
              {GOAL_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {preset}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="goal-custom" className="block text-[11px] font-medium text-slate-500 mb-1">
              {goalPreset === 'Custom Target' ? 'Enter your target goal' : 'Optional refinement'}
            </label>
            <input
              id="goal-custom"
              type="text"
              value={customGoal}
              onChange={(e) => onCustomGoalChange(e.target.value)}
              placeholder="e.g. Junior React Engineer, UK Chevening..."
              className="glass-input w-full h-10 rounded-xl px-3 text-xs sm:text-[13px] text-slate-900 placeholder:text-slate-400"
            />
          </div>
        </div>
      </div>

      {/* Primary Action */}
      <button
        type="button"
        onClick={onRunAnalysis}
        disabled={runningPipeline || !cvText.trim()}
        className="btn-primary w-full h-11 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 mt-1"
      >
        {runningPipeline ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Researching &amp; Analyzing...</span>
          </>
        ) : (
          <>
            <Rocket className="w-4 h-4" />
            <span>Run Verified Analysis</span>
          </>
        )}
      </button>

      {/* Readiness Score Meter */}
      {typeof matchScore === 'number' && (
        <div className="mt-auto pt-4 border-t border-slate-200/70 space-y-2.5">
          <div className="flex items-baseline justify-between">
            <span className="text-xs font-semibold text-slate-600">CV Readiness Score</span>
            <span className="font-mono text-2xl font-bold text-[#0F3D6E] tabular-nums">
              {matchScore}%
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-200/80 overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-500 bg-gradient-to-r from-[#0F3D6E] via-[#1D4ED8] to-[#0EA5E9]"
              style={{ width: `${matchScore}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            Benchmarked against verified current web criteria.
          </p>
        </div>
      )}
    </div>
  );
}
