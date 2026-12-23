import nodemailer from 'nodemailer';

export interface EmailDeliveryResult {
  deliveryMode: 'email' | 'error';
  provider: 'resend' | 'smtp' | 'none';
  error?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildVerificationEmail(params: {
  recipientName: string;
  code: string;
  purpose: 'signup' | 'reset';
}): { subject: string; text: string; html: string } {
  const safeName = escapeHtml(params.recipientName || 'there');
  const safeCode = escapeHtml(params.code);
  const isSignup = params.purpose === 'signup';
  const subject = isSignup
    ? `${params.code} is your TaleemPath AI verification code`
    : `${params.code} is your TaleemPath AI password reset code`;

  const headline = isSignup ? 'Confirm your email address' : 'Reset your password';
  const intro = isSignup
    ? 'Welcome to TaleemPath AI. Use the 6-digit verification code below to confirm your account and unlock your personalized career workspace.'
    : 'We received a request to reset the password for your TaleemPath AI account. Use the 6-digit code below to set a new password.';
  const footerNote = isSignup
    ? 'This code expires in 10 minutes. If you did not create an account, you can safely ignore this email.'
    : 'This code expires in 10 minutes. If you did not request a password reset, you can safely ignore this email—your account remains secure.';

  const text = `Hi ${params.recipientName || 'there'},\n\n${intro}\n\nVerification Code: ${params.code}\n\n${footerNote}\n\n— TaleemPath AI`;

  const html = `
  <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f2f5fa; padding: 32px 16px;">
    <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 32px; color: #0f172a;">
      <div style="font-size: 18px; font-weight: 700; color: #0f3d6e; margin-bottom: 24px;">TaleemPath AI</div>
      <h1 style="font-size: 22px; font-weight: 700; margin: 0 0 12px; color: #0f172a;">${headline}</h1>
      <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0 0 24px;">Hi ${safeName},</p>
      <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0 0 24px;">${intro}</p>
      <div style="background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 12px; padding: 18px; text-align: center; margin-bottom: 24px;">
        <span style="font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #0f3d6e;">${safeCode}</span>
      </div>
      <p style="font-size: 12px; line-height: 1.5; color: #64748b; margin: 0;">${footerNote}</p>
    </div>
  </div>
  `;

  return { subject, text, html };
}

export async function sendVerificationCodeEmail(params: {
  to: string;
  recipientName: string;
  code: string;
  purpose: 'signup' | 'reset';
}): Promise<EmailDeliveryResult> {
  const emailContent = buildVerificationEmail(params);

  const resendKey = process.env.RESEND_API_KEY?.trim();
  const emailFrom = process.env.EMAIL_FROM?.trim() || 'TaleemPath AI <onboarding@resend.dev>';

  if (resendKey) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: emailFrom,
          to: [params.to],
          subject: emailContent.subject,
          html: emailContent.html,
          text: emailContent.text,
        }),
      });
      if (!response.ok) {
        const errBody = await response.text();
        console.error('Resend email delivery failed with HTTP status:', response.status);
        const isDomainLimit =
          response.status === 403 &&
          (errBody.includes('testing emails') || errBody.includes('verify a domain'));
        return {
          deliveryMode: 'error',
          provider: 'resend',
          error: isDomainLimit
            ? 'Resend sandbox mode can only send to your own Resend account email. Verify a custom domain and set EMAIL_FROM, or switch to Gmail SMTP to email any user.'
            : 'Could not send verification email via Resend. Check RESEND_API_KEY and EMAIL_FROM settings.',
        };
      }
      return { deliveryMode: 'email', provider: 'resend' };
    } catch (err) {
      console.error('Resend network error:', err instanceof Error ? err.name : 'UnknownError');
      return {
        deliveryMode: 'error',
        provider: 'resend',
        error: 'Network error while connecting to Resend. Please try again in a moment.',
      };
    }
  }

  const smtpHost = process.env.SMTP_HOST?.trim();
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPass = process.env.SMTP_PASS?.trim();
  const smtpPort = Number(process.env.SMTP_PORT || '465');
  const smtpFrom = process.env.SMTP_FROM?.trim() || smtpUser || 'no-reply@taleempath.ai';

  if (smtpHost && smtpUser && smtpPass) {
    try {
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port: Number.isFinite(smtpPort) ? smtpPort : 465,
        secure: smtpPort === 465,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
      });
      await transporter.sendMail({
        from: smtpFrom,
        to: params.to,
        subject: emailContent.subject,
        text: emailContent.text,
        html: emailContent.html,
      });
      return { deliveryMode: 'email', provider: 'smtp' };
    } catch (err) {
      console.error('SMTP email delivery failed:', err instanceof Error ? err.name : 'UnknownError');
      return {
        deliveryMode: 'error',
        provider: 'smtp',
        error:
          'Could not send email via SMTP. Double-check SMTP_HOST, SMTP_PORT, SMTP_USER, and SMTP_PASS (use a 16-character Gmail App Password for Gmail).',
      };
    }
  }

  return {
    deliveryMode: 'error',
    provider: 'none',
    error:
      'Live email delivery is not configured on the server. Add RESEND_API_KEY or SMTP settings in .env / Settings > Secrets so 6-digit verification codes can be delivered securely.',
  };
}

export function isLiveEmailConfigured(): boolean {
  if (process.env.RESEND_API_KEY?.trim()) return true;
  if (
    process.env.SMTP_HOST?.trim() &&
    process.env.SMTP_USER?.trim() &&
    process.env.SMTP_PASS?.trim()
  ) {
    return true;
  }
  return false;
}
