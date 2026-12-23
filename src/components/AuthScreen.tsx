import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe2,
  Loader2,
  Lock,
  Mail,
  Mic,
  ShieldCheck,
  User,
} from 'lucide-react';
import { api, ApiError, setAuthToken } from '../lib/api';
import type { PublicUser } from '../types';
import { BrandMark } from './BrandMark';
import { OtpCodeInput } from './OtpCodeInput';

type AuthView = 'login' | 'signup' | 'verify-signup' | 'forgot' | 'reset';

interface AuthScreenProps {
  onAuthenticated: (user: PublicUser) => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [view, setView] = useState<AuthView>('login');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [code, setCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [previewInfo, setPreviewInfo] = useState<{ code?: string; notice?: string } | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldown]);

  const clearFeedback = () => {
    setError('');
    setSuccessMsg('');
  };

  const switchView = (next: AuthView) => {
    clearFeedback();
    setCode('');
    setPreviewInfo(null);
    setView(next);
  };

  const passwordChecks = (pw: string) => ({
    length: pw.length >= 8,
    letter: /[A-Za-z]/.test(pw),
    number: /\d/.test(pw),
  });

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setLoading(true);
    try {
      const res = await api.login(email.trim(), password);
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.data.requiresVerification) {
        setPreviewInfo(
          err.data.previewCode
            ? {
                code: String(err.data.previewCode),
                notice: typeof err.data.notice === 'string' ? err.data.notice : undefined,
              }
            : null,
        );
        setCooldown(45);
        setView('verify-signup');
        setSuccessMsg('Please confirm your email with the verification code sent to you.');
      } else {
        setError(err instanceof Error ? err.message : 'Sign-in failed. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSignup = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await api.signup(fullName.trim(), email.trim(), password);
      setSuccessMsg(res.message);
      setPreviewInfo(
        res.deliveryMode === 'preview' && res.previewCode
          ? { code: res.previewCode, notice: res.notice }
          : null,
      );
      setCode('');
      setCooldown(45);
      setView('verify-signup');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create account.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifySignup = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (code.replace(/\D/g, '').length !== 6) {
      setError('Please enter all 6 digits of your verification code.');
      return;
    }
    setLoading(true);
    try {
      const res = await api.verifyEmail(email.trim(), code);
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendSignup = async () => {
    if (cooldown > 0) return;
    clearFeedback();
    setLoading(true);
    try {
      const res = await api.resendVerification(email.trim());
      setSuccessMsg(res.message);
      setPreviewInfo(
        res.deliveryMode === 'preview' && res.previewCode
          ? { code: res.previewCode, notice: res.notice }
          : null,
      );
      setCooldown(45);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend code.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setLoading(true);
    try {
      const res = await api.forgotPassword(email.trim());
      setSuccessMsg(res.message);
      setPreviewInfo(
        res.deliveryMode === 'preview' && res.previewCode
          ? { code: res.previewCode, notice: res.notice }
          : null,
      );
      setCode('');
      setCooldown(45);
      setView('reset');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send reset code.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (code.replace(/\D/g, '').length !== 6) {
      setError('Please enter the 6-digit password reset code.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await api.resetPassword(email.trim(), code, newPassword);
      setPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setCode('');
      setPreviewInfo(null);
      setView('login');
      setSuccessMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password reset failed.');
    } finally {
      setLoading(false);
    }
  };

  const activePwChecks = passwordChecks(view === 'reset' ? newPassword : password);

  return (
    <div className="glass-canvas min-h-screen w-full flex flex-col">
      {/* Subtle Top Bar */}
      <header className="w-full max-w-6xl mx-auto px-5 sm:px-8 pt-6 pb-2 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <BrandMark className="w-9 h-9" />
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            TaleemPath AI
          </span>
        </div>
        <button
          type="button"
          onClick={() => switchView(view === 'login' ? 'signup' : 'login')}
          className="text-sm font-medium text-slate-700 hover:text-blue-700 transition-colors px-3 py-1.5 rounded-lg hover:bg-white/60 whitespace-nowrap shrink-0"
        >
          {view === 'login' ? 'Create account' : 'Sign in'}
        </button>
      </header>

      {/* Main Centered Split Layout */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-5 sm:px-8 py-8 lg:py-12 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
        {/* Left Value Proposition */}
        <section className="lg:col-span-6 space-y-8 order-2 lg:order-1">
          <div className="space-y-4">
            <h1 className="font-display text-3xl sm:text-4xl lg:text-[46px] font-bold tracking-tight text-slate-900 leading-[1.12] [text-wrap:balance]">
              Career & scholarship guidance backed by live research.
            </h1>
            <p className="text-base sm:text-[17px] leading-relaxed text-slate-600 max-w-xl">
              Upload your CV to uncover verified skill gaps, generate a source-cited 8-week roadmap,
              and practice realistic mock interviews with real-time voice transcription.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-1 gap-3.5 max-w-lg">
            <div className="glass-panel rounded-2xl p-4 flex items-start gap-3.5">
              <div className="w-9 h-9 rounded-xl bg-blue-600/10 text-blue-700 flex items-center justify-center shrink-0">
                <Globe2 className="w-[18px] h-[18px]" />
              </div>
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Live Google Search grounding
                </h2>
                <p className="text-xs sm:text-[13px] text-slate-600 mt-0.5 leading-relaxed">
                  Every roadmap cites current scholarship portals, official docs, and real job criteria.
                </p>
              </div>
            </div>

            <div className="glass-panel rounded-2xl p-4 flex items-start gap-3.5">
              <div className="w-9 h-9 rounded-xl bg-sky-600/10 text-sky-700 flex items-center justify-center shrink-0">
                <Mic className="w-[18px] h-[18px]" />
              </div>
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Real-time voice mock interviews
                </h2>
                <p className="text-xs sm:text-[13px] text-slate-600 mt-0.5 leading-relaxed">
                  Speak naturally into your microphone with instant speech-to-text and coaching scores.
                </p>
              </div>
            </div>

            <div className="glass-panel rounded-2xl p-4 flex items-start gap-3.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-600/10 text-emerald-700 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-[18px] h-[18px]" />
              </div>
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Verified accounts & saved history
                </h2>
                <p className="text-xs sm:text-[13px] text-slate-600 mt-0.5 leading-relaxed">
                  Protected with salted password hashing, 6-digit email verification, and secure reset codes.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Right Glass Auth Card */}
        <section className="lg:col-span-6 w-full max-w-[460px] mx-auto lg:ml-auto lg:mr-0 order-1 lg:order-2">
          <div className="glass-panel-strong rounded-3xl p-6 sm:p-8">
            {/* Segmented Switch for Login / Signup */}
            {(view === 'login' || view === 'signup') && (
              <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-200/60 mb-6">
                <button
                  type="button"
                  onClick={() => switchView('login')}
                  className={`py-2 text-sm font-semibold rounded-lg transition-all whitespace-nowrap ${
                    view === 'login'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => switchView('signup')}
                  className={`py-2 text-sm font-semibold rounded-lg transition-all whitespace-nowrap ${
                    view === 'signup'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Create Account
                </button>
              </div>
            )}

            {/* Back Navigation on Secondary Views */}
            {(view === 'verify-signup' || view === 'forgot' || view === 'reset') && (
              <button
                type="button"
                onClick={() => switchView(view === 'verify-signup' ? 'signup' : 'login')}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 mb-5 transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                Back to {view === 'verify-signup' ? 'Sign Up' : 'Sign In'}
              </button>
            )}

            {/* Heading */}
            <div className="mb-6">
              <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
                {view === 'login' && 'Welcome back'}
                {view === 'signup' && 'Create your account'}
                {view === 'verify-signup' && 'Verify your email'}
                {view === 'forgot' && 'Forgot your password?'}
                {view === 'reset' && 'Set a new password'}
              </h2>
              <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                {view === 'login' && 'Sign in to access your CV analyses, roadmaps, and mock interviews.'}
                {view === 'signup' && 'We will send a 6-digit verification code to confirm your personal email.'}
                {view === 'verify-signup' && `Enter the 6-digit code issued for ${email}.`}
                {view === 'forgot' && 'Enter your registered email and we will send a 6-digit reset code.'}
                {view === 'reset' && `Enter the 6-digit code for ${email} and choose a strong new password.`}
              </p>
            </div>

            {/* Feedback Banners */}
            {error && (
              <div
                role="alert"
                className="mb-5 rounded-xl bg-red-50/90 border border-red-200/80 px-4 py-3 text-sm text-red-800"
              >
                {error}
              </div>
            )}
            {successMsg && (
              <div className="mb-5 rounded-xl bg-emerald-50/90 border border-emerald-200/80 px-4 py-3 text-sm text-emerald-800 flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{successMsg}</span>
              </div>
            )}

            {/* Honest Preview Code Box when live SMTP/Resend isn't configured */}
            {previewInfo?.code && (view === 'verify-signup' || view === 'reset') && (
              <div className="mb-5 rounded-2xl bg-sky-50/85 border border-sky-200/80 p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-sky-900">
                    One-Time Verification Code
                  </span>
                  <button
                    type="button"
                    onClick={() => setCode(previewInfo.code || '')}
                    className="text-xs font-semibold text-blue-700 hover:text-blue-900 underline underline-offset-2 whitespace-nowrap"
                  >
                    Fill code
                  </button>
                </div>
                <div className="font-mono text-2xl font-bold tracking-[0.28em] text-[#0F3D6E] tabular-nums">
                  {previewInfo.code}
                </div>
                {previewInfo.notice && (
                  <p className="text-xs text-sky-800/90 leading-relaxed">{previewInfo.notice}</p>
                )}
              </div>
            )}

            {/* FORM: LOGIN */}
            {view === 'login' && (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Email address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="login-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@university.edu"
                      className="glass-input w-full h-11 rounded-xl pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="login-password" className="text-xs font-semibold text-slate-700">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => switchView('forgot')}
                      className="text-xs font-semibold text-blue-700 hover:text-blue-800 transition-colors"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="glass-input w-full h-11 rounded-xl pl-10 pr-11 text-sm text-slate-900 placeholder:text-slate-400"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((p) => !p)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="btn-primary w-full h-11 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 mt-2"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>{loading ? 'Signing in...' : 'Sign In'}</span>
                  {!loading && <ArrowRight className="w-4 h-4" />}
                </button>
              </form>
            )}

            {/* FORM: SIGNUP */}
            {view === 'signup' && (
              <form onSubmit={handleSignup} className="space-y-4">
                <div>
                  <label htmlFor="signup-name" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Full name
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="signup-name"
                      type="text"
                      required
                      minLength={2}
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Ayesha Siddiqui"
                      className="glass-input w-full h-11 rounded-xl pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="signup-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Personal or university email
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="signup-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@gmail.com"
                      className="glass-input w-full h-11 rounded-xl pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="signup-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="signup-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Create a strong password"
                      className="glass-input w-full h-11 rounded-xl pl-10 pr-11 text-sm text-slate-900 placeholder:text-slate-400"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((p) => !p)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs text-slate-500">
                    <span className={`inline-flex items-center gap-1 ${activePwChecks.length ? 'text-emerald-700 font-medium' : ''}`}>
                      <Check className="w-3.5 h-3.5" /> 8+ characters
                    </span>
                    <span className={`inline-flex items-center gap-1 ${activePwChecks.letter ? 'text-emerald-700 font-medium' : ''}`}>
                      <Check className="w-3.5 h-3.5" /> Letter
                    </span>
                    <span className={`inline-flex items-center gap-1 ${activePwChecks.number ? 'text-emerald-700 font-medium' : ''}`}>
                      <Check className="w-3.5 h-3.5" /> Number
                    </span>
                  </div>
                </div>

                <div>
                  <label htmlFor="signup-confirm" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Confirm password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="signup-confirm"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      className="glass-input w-full h-11 rounded-xl pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="btn-primary w-full h-11 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 mt-2"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>{loading ? 'Sending code...' : 'Send Verification Code'}</span>
                  {!loading && <ArrowRight className="w-4 h-4" />}
                </button>
              </form>
            )}

            {/* FORM: VERIFY SIGNUP */}
            {view === 'verify-signup' && (
              <form onSubmit={handleVerifySignup} className="space-y-5">
                <OtpCodeInput value={code} onChange={setCode} disabled={loading} autoFocus />

                <button
                  type="submit"
                  disabled={loading || code.length < 6}
                  className="btn-primary w-full h-11 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>{loading ? 'Verifying...' : 'Confirm Email & Enter Workspace'}</span>
                </button>

                <div className="text-center text-xs text-slate-600">
                  Didn&apos;t receive the code?{' '}
                  <button
                    type="button"
                    disabled={cooldown > 0 || loading}
                    onClick={handleResendSignup}
                    className="font-semibold text-blue-700 hover:text-blue-900 disabled:text-slate-400 disabled:cursor-not-allowed"
                  >
                    {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
                  </button>
                </div>
              </form>
            )}

            {/* FORM: FORGOT PASSWORD */}
            {view === 'forgot' && (
              <form onSubmit={handleForgotPassword} className="space-y-4">
                <div>
                  <label htmlFor="forgot-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Registered email address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="forgot-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@gmail.com"
                      className="glass-input w-full h-11 rounded-xl pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="btn-primary w-full h-11 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>{loading ? 'Sending reset code...' : 'Send Reset Code'}</span>
                </button>
              </form>
            )}

            {/* FORM: RESET PASSWORD */}
            {view === 'reset' && (
              <form onSubmit={handleResetPassword} className="space-y-4">
                <div>
                  <span className="block text-xs font-semibold text-slate-700 mb-2">
                    6-digit reset code
                  </span>
                  <OtpCodeInput value={code} onChange={setCode} disabled={loading} autoFocus />
                </div>

                <div>
                  <label htmlFor="reset-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    New password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="reset-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Create a new strong password"
                      className="glass-input w-full h-11 rounded-xl pl-10 pr-11 text-sm text-slate-900 placeholder:text-slate-400"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((p) => !p)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs text-slate-500">
                    <span className={`inline-flex items-center gap-1 ${activePwChecks.length ? 'text-emerald-700 font-medium' : ''}`}>
                      <Check className="w-3.5 h-3.5" /> 8+ characters
                    </span>
                    <span className={`inline-flex items-center gap-1 ${activePwChecks.letter ? 'text-emerald-700 font-medium' : ''}`}>
                      <Check className="w-3.5 h-3.5" /> Letter
                    </span>
                    <span className={`inline-flex items-center gap-1 ${activePwChecks.number ? 'text-emerald-700 font-medium' : ''}`}>
                      <Check className="w-3.5 h-3.5" /> Number
                    </span>
                  </div>
                </div>

                <div>
                  <label htmlFor="reset-confirm" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Confirm new password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="reset-confirm"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter new password"
                      className="glass-input w-full h-11 rounded-xl pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="btn-primary w-full h-11 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  <span>{loading ? 'Updating password...' : 'Reset Password'}</span>
                </button>
              </form>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
