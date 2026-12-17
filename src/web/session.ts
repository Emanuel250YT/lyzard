import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'lyzard_session';
export const OAUTH_COOKIE = 'lyzard_oauth';

/** Sessions last as long as the GitHub token, and never more than this. */
export const MAX_SESSION_SECONDS = 8 * 60 * 60;
export const OAUTH_SECONDS = 10 * 60;

export interface WebSession {
  /** Random id, the subject of the CSRF token. */
  id: string;
  login: string;
  userId: number;
  name: string | null;
  avatarUrl: string;
  /** GitHub user access token of the app (user-to-server); never leaves the encrypted cookie. */
  token: string;
}

export interface OAuthState {
  state: string;
  /** Where to go after signing in; always a local path. */
  returnTo: string;
}

export interface WebKeys {
  encryption: Buffer;
  csrf: Buffer;
}

/** Separate keys for cookie encryption and CSRF tokens, derived from one secret. */
export function deriveWebKeys(secret: string): WebKeys {
  const derive = (purpose: string): Buffer => createHmac('sha256', secret).update(`lyzard:web:${purpose}`).digest();
  return { encryption: derive('cookie'), csrf: derive('csrf') };
}

/** Encrypts and authenticates a value (AES-256-GCM) with an expiry; the result is cookie-safe. */
export function seal(value: unknown, key: Buffer, ttlSeconds: number, now = Date.now()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify({ exp: Math.floor(now / 1000) + ttlSeconds, value }), 'utf8');
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

/** The sealed value, or null when it was forged, altered or has expired. */
export function unseal<T>(token: string, key: Buffer, now = Date.now()): T | null {
  try {
    const raw = Buffer.from(token, 'base64url');
    if (raw.length < 29) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain) as { exp: number; value: T };
    return parsed.exp > Math.floor(now / 1000) ? parsed.value : null;
  } catch {
    return null;
  }
}

export function newSessionId(): string {
  return randomBytes(16).toString('base64url');
}

export function randomState(): string {
  return randomBytes(24).toString('base64url');
}

/** Bound to the session, so a token from one session is useless in another. */
export function csrfToken(session: Pick<WebSession, 'id'>, keys: WebKeys): string {
  return createHmac('sha256', keys.csrf).update(`csrf:${session.id}`).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function verifyCsrf(session: Pick<WebSession, 'id'>, keys: WebKeys, token: string | undefined): boolean {
  return typeof token === 'string' && safeEqual(csrfToken(session, keys), token);
}

export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (name && !cookies.has(name)) cookies.set(name, part.slice(index + 1).trim());
  }
  return cookies;
}

export interface CookieOptions {
  maxAge: number;
  secure: boolean;
}

/** HttpOnly, SameSite=Lax (the OAuth callback is a top-level GET from github.com), path `/`. */
export function serializeCookie(name: string, value: string, options: CookieOptions): string {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.max(0, Math.floor(options.maxAge))}`];
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie(name: string, secure: boolean): string {
  return serializeCookie(name, '', { maxAge: 0, secure });
}

function hasUnsafeChars(text: string): boolean {
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (char === '\\' || code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Only local paths: `//evil.example` and `/\evil.example` would leave the site. The check runs on the
 * normalized path too, because dot segments collapse into a protocol-relative URL: `/.//evil.example`
 * and `/a/..//evil.example` both become `//evil.example`.
 */
export function safeReturnTo(path: string | null | undefined): string {
  if (!path || path.length > 300 || !path.startsWith('/') || hasUnsafeChars(path)) return '/';
  const resolved = new URL(path, 'http://lyzard.invalid');
  if (resolved.origin !== 'http://lyzard.invalid') return '/';
  const local = `${resolved.pathname}${resolved.search}${resolved.hash}`;
  if (!local.startsWith('/') || local.startsWith('//') || hasUnsafeChars(local)) return '/';
  return local;
}
