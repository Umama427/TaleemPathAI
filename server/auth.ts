import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  createSessionRecord,
  findSessionByTokenHash,
  findUserById,
} from './store.ts';
import type { PublicUser, StoredUser, VerificationChallenge } from './types.ts';

export const CODE_TTL_MS = 10 * 60 * 1000;
export const RESEND_COOLDOWN_MS = 45 * 1000;
export const MAX_CODE_ATTEMPTS = 5;
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface AuthenticatedRequest extends Request {
  authUser?: StoredUser;
  authTokenHash?: string;
}

export function toPublicUser(user: StoredUser): PublicUser {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    emailVerified: user.emailVerified,
    createdAt: user.createdAt,
  };
}

export function validateEmail(email: string): boolean {
  const trimmed = email.trim();
  if (trimmed.length < 5 || trimmed.length > 180) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function validatePassword(password: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (password.length > 128) return 'Password must be under 128 characters.';
  if (!/[A-Za-z]/.test(password)) return 'Password must include at least one letter.';
  if (!/\d/.test(password)) return 'Password must include at least one number.';
  return null;
}

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function issueSessionToken(userId: string): string {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  const now = Date.now();
  createSessionRecord({
    tokenHash,
    userId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  return rawToken;
}

function hashCode(code: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${code.trim()}`).digest('hex');
}

export function createVerificationChallenge(purpose: 'signup' | 'reset'): {
  code: string;
  challenge: VerificationChallenge;
} {
  const code = String(crypto.randomInt(100000, 999999));
  const salt = crypto.randomBytes(16).toString('hex');
  const now = Date.now();
  return {
    code,
    challenge: {
      purpose,
      codeHash: hashCode(code, salt),
      salt,
      expiresAt: now + CODE_TTL_MS,
      attempts: 0,
      lastSentAt: now,
    },
  };
}

export function verifyChallengeCode(
  challenge: VerificationChallenge | null | undefined,
  submittedCode: string,
): { ok: true } | { ok: false; error: string; locked?: boolean } {
  if (!challenge) {
    return { ok: false, error: 'No active verification code found. Please request a new one.' };
  }
  if (Date.now() > challenge.expiresAt) {
    return { ok: false, error: 'This verification code has expired. Please request a new one.', locked: true };
  }
  if (challenge.attempts >= MAX_CODE_ATTEMPTS) {
    return { ok: false, error: 'Too many invalid attempts. Please request a new verification code.', locked: true };
  }
  const normalized = submittedCode.replace(/\D/g, '');
  if (normalized.length !== 6) {
    return { ok: false, error: 'Please enter the 6-digit verification code.' };
  }
  const candidateHash = Buffer.from(hashCode(normalized, challenge.salt), 'hex');
  const expectedHash = Buffer.from(challenge.codeHash, 'hex');
  const matches =
    candidateHash.length === expectedHash.length &&
    crypto.timingSafeEqual(candidateHash, expectedHash);
  if (!matches) {
    return { ok: false, error: 'Incorrect verification code. Please check and try again.' };
  }
  return { ok: true };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const tokenHash = hashToken(token);
  const session = findSessionByTokenHash(tokenHash);
  if (!session) {
    res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    return;
  }
  const user = findUserById(session.userId);
  if (!user || !user.emailVerified) {
    res.status(401).json({ error: 'Please verify your email and sign in again.' });
    return;
  }
  req.authUser = user;
  req.authTokenHash = tokenHash;
  next();
}
