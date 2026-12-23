import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Square,
  Volume2,
  VolumeX,
  AlertCircle,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { InterviewQuestion, InterviewRecord } from '../types';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

interface MockInterviewStudioProps {
  analysisId: string;
  targetGoal: string;
  questions: InterviewQuestion[];
  history: InterviewRecord[];
  onHistoryUpdated: (next: InterviewRecord[]) => void;
  onRegenerateQuestions: () => Promise<void>;
  regenerating: boolean;
}

export function MockInterviewStudio({
  analysisId,
  targetGoal,
  questions,
  history,
  onHistoryUpdated,
  onRegenerateQuestions,
  regenerating,
}: MockInterviewStudioProps) {
  const [answerText, setAnswerText] = useState('');
  const [interimText, setInterimText] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [micMode, setMicMode] = useState<'speech' | 'recorder'>('speech');
  const [micError, setMicError] = useState('');
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [retryCooldown, setRetryCooldown] = useState(0);
  const [canRetrySubmit, setCanRetrySubmit] = useState(false);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const manualStopRef = useRef(false);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timerRef = useRef<number | null>(null);

  const currentIdx = history.length;
  const totalQuestions = questions.length;
  const currentQuestion = currentIdx < totalQuestions ? questions[currentIdx] : null;
  const completed = totalQuestions > 0 && currentIdx >= totalQuestions;

  useEffect(() => {
    setMicMode(getSpeechRecognitionCtor() ? 'speech' : 'recorder');
  }, []);

  const stopWaveformAndStream = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopListening = useCallback(() => {
    manualStopRef.current = true;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors if already ended
      }
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current = null;
    } else {
      stopWaveformAndStream();
    }
    setIsListening(false);
    setInterimText('');
  }, [stopWaveformAndStream]);

  useEffect(() => {
    return () => {
      stopListening();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [stopListening]);

  const speakQuestion = useCallback((text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.0;
    utter.pitch = 1.0;
    utter.lang = 'en-US';
    utter.onstart = () => setIsSpeaking(true);
    utter.onend = () => setIsSpeaking(false);
    utter.onerror = () => setIsSpeaking(false);
    window.speechSynthesis.speak(utter);
  }, []);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  }, []);

  // Stop audio & clear draft state whenever switching to a different saved analysis
  useEffect(() => {
    stopListening();
    stopSpeaking();
    setAnswerText('');
    setInterimText('');
    setMicError('');
    setRetryCooldown(0);
    setCanRetrySubmit(false);
    setExpandedId(null);
  }, [analysisId, stopListening, stopSpeaking]);

  // Countdown timer for rate-limit Retry-After guidance
  useEffect(() => {
    if (retryCooldown <= 0) return;
    const id = window.setTimeout(() => {
      setRetryCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(id);
  }, [retryCooldown]);

  // Auto-read the next question aloud when advancing
  useEffect(() => {
    if (autoSpeak && currentQuestion) {
      speakQuestion(currentQuestion.question);
    }
    return () => {
      stopSpeaking();
    };
  }, [currentQuestion?.question, autoSpeak, speakQuestion, stopSpeaking]);

  const startWaveform = (stream: MediaStream) => {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const draw = () => {
        const canvas = canvasRef.current;
        if (!canvas) {
          rafRef.current = requestAnimationFrame(draw);
          return;
        }
        const g = canvas.getContext('2d');
        if (!g) return;
        analyser.getByteFrequencyData(data);
        const w = canvas.width;
        const h = canvas.height;
        g.clearRect(0, 0, w, h);

        const bars = 28;
        const gap = 4;
        const barW = Math.max(3, (w - gap * (bars - 1)) / bars);
        for (let i = 0; i < bars; i++) {
          const val = data[i % data.length] || 0;
          const barH = Math.max(4, (val / 255) * (h - 6));
          const x = i * (barW + gap);
          const y = (h - barH) / 2;
          const grad = g.createLinearGradient(0, y, 0, y + barH);
          grad.addColorStop(0, '#1D4ED8');
          grad.addColorStop(1, '#0EA5E9');
          g.fillStyle = grad;
          g.beginPath();
          g.roundRect(x, y, barW, barH, 3);
          g.fill();
        }
        rafRef.current = requestAnimationFrame(draw);
      };
      draw();
    } catch {
      // Waveform visualization is optional enhancement
    }
  };

  const startListening = async () => {
    setMicError('');
    stopSpeaking();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMicError('Microphone access is not available in this browser context. You can still type your response below.');
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setMicError(
          'Microphone permission was denied. Please allow microphone access in your browser address bar to answer by voice.',
        );
      } else {
        setMicError('Could not detect a working microphone. Check your audio device or type your answer below.');
      }
      return;
    }

    mediaStreamRef.current = stream;
    manualStopRef.current = false;
    setRecordingSeconds(0);
    setIsListening(true);
    startWaveform(stream);

    timerRef.current = window.setInterval(() => {
      setRecordingSeconds((s) => s + 1);
    }, 1000);

    const SpeechCtor = getSpeechRecognitionCtor();
    if (SpeechCtor) {
      setMicMode('speech');
      const startRecognition = () => {
        if (manualStopRef.current) return;
        const recognition = new SpeechCtor();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = 'en-US';

        recognition.onresult = (event) => {
          let finalChunk = '';
          let interimChunk = '';
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            const transcript = res[0]?.transcript || '';
            if (res.isFinal) {
              finalChunk += transcript;
            } else {
              interimChunk += transcript;
            }
          }
          if (finalChunk) {
            setAnswerText((prev) => {
              const sep = prev && !prev.endsWith(' ') ? ' ' : '';
              return `${prev}${sep}${finalChunk.trim()}`;
            });
          }
          setInterimText(interimChunk.trim());
        };

        recognition.onerror = (event) => {
          if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
            setMicError('Speech recognition permission denied. Please check browser microphone settings.');
            stopListening();
          } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
            setMicError(`Voice capture notice: ${event.error}. Switching to audio recorder fallback may help.`);
          }
        };

        recognition.onend = () => {
          if (!manualStopRef.current) {
            // Restart seamlessly so long spoken answers are never truncated
            try {
              recognition.start();
            } catch {
              setIsListening(false);
              stopWaveformAndStream();
            }
          } else {
            stopWaveformAndStream();
          }
        };

        recognitionRef.current = recognition;
        try {
          recognition.start();
        } catch {
          setMicError('Unable to start live speech recognition. Please try recording again.');
          stopListening();
        }
      };

      startRecognition();
    } else {
      // Fallback: Record audio clip and transcribe with server-side Gemini
      setMicMode('recorder');
      audioChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        stopWaveformAndStream();
        if (blob.size < 500) return;
        setIsTranscribing(true);
        try {
          const res = await api.transcribeAudio(blob);
          if (res.transcript) {
            setAnswerText((prev) => (prev ? `${prev.trim()} ${res.transcript}` : res.transcript));
          }
        } catch (err) {
          if (err instanceof ApiError && err.retryAfterSeconds && err.retryable !== false) {
            setRetryCooldown(Math.min(120, err.retryAfterSeconds));
          }
          setMicError(err instanceof Error ? err.message : 'Audio transcription failed.');
        } finally {
          setIsTranscribing(false);
        }
      };

      recorder.start();
    }
  };

  const handleSubmit = async () => {
    if (!currentQuestion || submitting || retryCooldown > 0) return;
    stopSpeaking();
    if (isListening) {
      stopListening();
    }
    const combined = `${answerText}${interimText ? ` ${interimText}` : ''}`.trim();
    if (combined.length < 5) {
      setCanRetrySubmit(false);
      setMicError('Please speak or type your answer before submitting for evaluation.');
      return;
    }
    setMicError('');
    setCanRetrySubmit(false);
    setSubmitting(true);
    try {
      const res = await api.evaluateAnswer({
        analysisId,
        qNum: currentIdx + 1,
        question: currentQuestion.question,
        category: currentQuestion.category,
        answer: combined,
      });
      setAnswerText('');
      setInterimText('');
      setRetryCooldown(0);
      setCanRetrySubmit(false);
      setExpandedId(res.entry.id);
      onHistoryUpdated(res.analysis.interviewHistory);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.retryAfterSeconds && err.retryable !== false) {
          setRetryCooldown(Math.min(120, err.retryAfterSeconds));
        }
        setCanRetrySubmit(err.retryable !== false);
      } else {
        setCanRetrySubmit(true);
      }
      setMicError(err instanceof Error ? err.message : 'Could not evaluate answer right now.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async () => {
    stopListening();
    stopSpeaking();
    setAnswerText('');
    setInterimText('');
    setMicError('');
    try {
      const res = await api.resetInterview(analysisId);
      onHistoryUpdated(res.analysis.interviewHistory);
    } catch (err) {
      setMicError(err instanceof Error ? err.message : 'Could not reset interview.');
    }
  };

  const formatDuration = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const averageScore =
    history.length > 0
      ? (history.reduce((sum, item) => sum + item.evaluation.score, 0) / history.length).toFixed(1)
      : '0.0';

  if (totalQuestions === 0) {
    return (
      <div className="glass-panel rounded-3xl p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-blue-600/10 text-blue-700 flex items-center justify-center mx-auto">
          <Mic className="w-6 h-6" />
        </div>
        <div className="max-w-md mx-auto space-y-1.5">
          <h3 className="font-display text-lg font-bold text-slate-900">
            Ready to prepare your mock interview
          </h3>
          <p className="text-sm text-slate-600 leading-relaxed">
            Generate 5 tailored spoken questions based on your CV and target goal, then answer live using your microphone.
          </p>
        </div>
        <button
          type="button"
          onClick={onRegenerateQuestions}
          disabled={regenerating}
          className="btn-primary px-6 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2"
        >
          {regenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mic className="w-4 h-4" />}
          <span>{regenerating ? 'Generating questions...' : 'Generate Tailored Questions'}</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Studio Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-900">
            Live Voice Mock Interview
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            Speak naturally into your microphone—your answer transcribes live in real time.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              const next = !autoSpeak;
              setAutoSpeak(next);
              if (!next) stopSpeaking();
            }}
            className="glass-panel px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 hover:text-slate-900 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            {autoSpeak ? <Volume2 className="w-4 h-4 text-blue-600" /> : <VolumeX className="w-4 h-4 text-slate-400" />}
            <span>{autoSpeak ? 'Voice prompts on' : 'Voice prompts off'}</span>
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="glass-panel px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 hover:text-slate-900 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Restart</span>
          </button>
        </div>
      </div>

      {/* Active Question Studio */}
      {currentQuestion && !completed && (
        <div className="glass-panel-strong rounded-3xl p-5 sm:p-7 space-y-6">
          {/* Progress Bar & Question Meta */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-3 text-xs text-slate-500">
              <div className="flex items-center gap-2">
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  Question {currentIdx + 1} / {totalQuestions}
                </span>
                <span aria-hidden="true">·</span>
                <span>{currentQuestion.category}</span>
                <span aria-hidden="true">·</span>
                <span>{currentQuestion.focus}</span>
              </div>
              <button
                type="button"
                onClick={() =>
                  isSpeaking ? stopSpeaking() : speakQuestion(currentQuestion.question)
                }
                className="inline-flex items-center gap-1.5 font-semibold text-blue-700 hover:text-blue-900 whitespace-nowrap"
              >
                {isSpeaking ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                <span>{isSpeaking ? 'Stop audio' : 'Read aloud'}</span>
              </button>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-200/80 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#0F3D6E] to-[#1D4ED8] transition-all duration-300"
                style={{ width: `${((currentIdx + 1) / totalQuestions) * 100}%` }}
              />
            </div>
          </div>

          {/* Spoken Question Prompt */}
          <p className="font-display text-lg sm:text-xl font-semibold text-slate-900 leading-relaxed">
            {currentQuestion.question}
          </p>

          {/* Voice Control Deck */}
          <div className="rounded-2xl bg-slate-50/80 border border-slate-200/75 p-4 sm:p-5 flex flex-col sm:flex-row items-center gap-4">
            <button
              type="button"
              onClick={isListening ? stopListening : startListening}
              disabled={submitting || isTranscribing}
              className={`w-full sm:w-auto px-5 py-3 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2.5 transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                isListening
                  ? 'bg-red-600 hover:bg-red-700 text-white shadow-[0_8px_20px_-8px_rgba(220,38,38,0.55)]'
                  : 'btn-primary'
              }`}
            >
              {isListening ? (
                <>
                  <Square className="w-4 h-4 fill-current" />
                  <span>Stop listening</span>
                </>
              ) : isTranscribing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Transcribing audio...</span>
                </>
              ) : (
                <>
                  <Mic className="w-4 h-4" />
                  <span>Start voice answer</span>
                </>
              )}
            </button>

            <div className="flex-1 w-full flex items-center gap-4 min-w-0">
              <canvas
                ref={canvasRef}
                width={260}
                height={40}
                className="h-10 flex-1 max-w-[260px]"
                aria-hidden="true"
              />
              <div className="text-right shrink-0 ml-auto">
                <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                  {isListening ? formatDuration(recordingSeconds) : isTranscribing ? 'Processing' : 'Ready'}
                </div>
                <div className="text-[11px] text-slate-500">
                  {micMode === 'speech' ? 'Live speech-to-text' : 'Voice recording mode'}
                </div>
              </div>
            </div>
          </div>

          {micError && (
            <div className="rounded-xl bg-amber-50/90 border border-amber-200/80 px-4 py-3 text-xs sm:text-sm text-amber-900 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 flex-1 min-w-[200px]">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" />
                <span>
                  {micError}
                  {retryCooldown > 0 ? ` (Retry available in ${retryCooldown}s)` : ''}
                </span>
              </div>
              {canRetrySubmit && (
                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={submitting || retryCooldown > 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-xs font-semibold text-amber-900 hover:bg-amber-100/70 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{retryCooldown > 0 ? `Retry in ${retryCooldown}s` : 'Retry evaluation'}</span>
                </button>
              )}
            </div>
          )}

          {/* Live Transcript Textarea (Auto-populated by Voice, Editable Anytime) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="interview-transcript" className="font-semibold text-slate-700">
                Live transcript {isListening ? '(listening...)' : '(you can edit before submitting)'}
              </label>
              {answerText && (
                <button
                  type="button"
                  onClick={() => {
                    setAnswerText('');
                    setInterimText('');
                  }}
                  className="text-slate-500 hover:text-slate-800 font-medium"
                >
                  Clear
                </button>
              )}
            </div>
            <textarea
              id="interview-transcript"
              rows={5}
              value={answerText}
              onChange={(e) => setAnswerText(e.target.value)}
              placeholder="Click 'Start voice answer' and begin speaking—your words appear here automatically. You may also edit or type your response."
              className="glass-input w-full rounded-2xl p-4 text-sm text-slate-900 leading-relaxed placeholder:text-slate-400 resize-y"
            />
            {interimText && (
              <p className="text-xs italic text-blue-700 px-1">Hearing: {interimText}</p>
            )}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
            <span className="text-xs text-slate-500 inline-flex items-center gap-1.5">
              {isListening ? <MicOff className="w-3.5 h-3.5 text-red-500" /> : <Mic className="w-3.5 h-3.5 text-slate-400" />}
              <span>
                {isListening
                  ? 'Tap Stop listening when finished, then submit for coaching feedback.'
                  : 'Tip: Use the STAR method (Situation, Task, Action, Result) with concrete metrics.'}
              </span>
            </span>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={
                submitting ||
                isTranscribing ||
                retryCooldown > 0 ||
                (!answerText.trim() && !interimText.trim())
              }
              className="btn-primary px-6 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span>
                {submitting
                  ? 'Evaluating answer...'
                  : retryCooldown > 0
                    ? `Wait ${retryCooldown}s`
                    : 'Submit for Feedback'}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Completed Interview Summary */}
      {completed && (
        <div className="glass-panel-strong rounded-3xl p-6 sm:p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-700">
              <CheckCircle2 className="w-4 h-4" />
              <span>Mock Interview Completed</span>
            </div>
            <h3 className="font-display text-2xl font-bold text-slate-900">
              Average Score: <span className="font-mono tabular-nums text-[#0F3D6E]">{averageScore} / 10</span>
            </h3>
            <p className="text-sm text-slate-600 max-w-xl leading-relaxed">
              Review each evaluated response and its tailored stronger answer below for <strong className="text-slate-800">{targetGoal}</strong>.
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleReset}
              className="glass-panel px-4 py-2.5 rounded-xl text-sm font-semibold text-slate-700 hover:text-slate-900 whitespace-nowrap"
            >
              Retry Same Set
            </button>
            <button
              type="button"
              onClick={onRegenerateQuestions}
              disabled={regenerating}
              className="btn-primary px-5 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
            >
              {regenerating ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              <span>New Questions</span>
            </button>
          </div>
        </div>
      )}

      {/* Evaluated Answer History */}
      {history.length > 0 && (
        <div className="space-y-3">
          <h3 className="font-display text-sm font-semibold text-slate-700">
            Evaluated responses ({history.length})
          </h3>
          {history.map((item) => {
            const isOpen = expandedId === item.id;
            const scoreCls =
              item.evaluation.score >= 8
                ? 'text-emerald-700'
                : item.evaluation.score >= 6
                  ? 'text-blue-700'
                  : 'text-amber-700';

            return (
              <div key={item.id} className="glass-panel rounded-2xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExpandedId(isOpen ? null : item.id)}
                  className="w-full p-4 sm:p-5 text-left flex items-start justify-between gap-4 hover:bg-white/40 transition-colors"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono font-semibold text-slate-700 tabular-nums">
                        Q{item.qNum}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{item.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className={`font-semibold ${scoreCls}`}>{item.evaluation.verdict}</span>
                    </div>
                    <p className="text-sm font-semibold text-slate-900 leading-snug">
                      {item.question}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className={`font-mono text-lg font-bold tabular-nums ${scoreCls}`}>
                      {item.evaluation.score}/10
                    </span>
                    {isOpen ? (
                      <ChevronUp className="w-4 h-4 text-slate-400" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400" />
                    )}
                  </div>
                </button>

                {isOpen && (
                  <div className="px-4 sm:px-5 pb-5 pt-1 border-t border-slate-200/60 space-y-4 text-sm">
                    <div>
                      <div className="text-xs font-semibold text-slate-500 mb-1">Your spoken response</div>
                      <p className="text-slate-700 leading-relaxed">{item.answer}</p>
                    </div>

                    <div>
                      <div className="text-xs font-semibold text-slate-500 mb-1">Coach feedback</div>
                      <p className="text-slate-800 leading-relaxed">{item.evaluation.feedback}</p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {item.evaluation.strengths.length > 0 && (
                        <div>
                          <div className="text-xs font-semibold text-emerald-700 mb-1.5">What worked well</div>
                          <ul className="space-y-1 text-slate-700">
                            {item.evaluation.strengths.map((s, i) => (
                              <li key={i} className="leading-relaxed">• {s}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {item.evaluation.improvements.length > 0 && (
                        <div>
                          <div className="text-xs font-semibold text-amber-700 mb-1.5">How to elevate it</div>
                          <ul className="space-y-1 text-slate-700">
                            {item.evaluation.improvements.map((s, i) => (
                              <li key={i} className="leading-relaxed">• {s}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>

                    {item.evaluation.sampleBetterAnswer && (
                      <div className="rounded-xl bg-blue-50/75 border border-blue-200/60 p-4">
                        <div className="text-xs font-semibold text-[#0F3D6E] mb-1">
                          Stronger sample answer (tailored to your CV)
                        </div>
                        <p className="text-slate-800 leading-relaxed">
                          {item.evaluation.sampleBetterAnswer}
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
