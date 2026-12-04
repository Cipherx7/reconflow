/**
 * Optional Single-Password Instance Gate (`AUTH_MODE=password`).
 *
 * - Accepts either a pre-hashed `ADMIN_PASSWORD_HASH` (`argon2id$...` or legacy `scrypt:...`)
 *   or plaintext `ADMIN_PASSWORD` (hashed once in memory at boot with Argon2id + random salt).
 * - Uses timing-safe verification and issues an HMAC-signed HttpOnly session cookie.
 * - Strictly rate-limited on `/api/admin-auth/login` with CSRF protection.
 */

import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { hashPasswordArgon2id, verifyPassword } from './auth';
import type { ServerAppConfig } from './config';

const COOKIE_NAME = 'reconflow_admin_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export class AdminPasswordGate {
  private readonly enabled: boolean;
  private readonly storedHash: string;
  private readonly hmacSecret: Buffer;
  private readonly secureCookie: boolean;

  constructor(cfg: ServerAppConfig) {
    this.enabled = cfg.authMode === 'password';
    this.secureCookie = cfg.nodeEnv === 'production' && cfg.appUrl.startsWith('https://');
    this.hmacSecret = crypto.randomBytes(32);

    if (!this.enabled) {
      this.storedHash = '';
      return;
    }

    if (cfg.adminPasswordHash.startsWith('argon2id$') || cfg.adminPasswordHash.startsWith('scrypt:')) {
      this.storedHash = cfg.adminPasswordHash;
    } else if (cfg.adminPassword) {
      this.storedHash = hashPasswordArgon2id(cfg.adminPassword);
    } else {
      throw new Error('[ReconFlow] AUTH_MODE=password requires ADMIN_PASSWORD or ADMIN_PASSWORD_HASH');
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getHashAlgorithm(): 'argon2id' | 'scrypt' | 'none' {
    if (!this.enabled) return 'none';
    if (this.storedHash.startsWith('argon2id$')) return 'argon2id';
    return 'scrypt';
  }

  verify(password: string): boolean {
    if (!this.enabled) return true;
    return verifyPassword(password, this.storedHash);
  }

  private signToken(expiresAtMs: number): string {
    const payload = `v1.${expiresAtMs}`;
    const sig = crypto.createHmac('sha256', this.hmacSecret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  private verifyToken(token: string | undefined): boolean {
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') return false;
    const expiresAtMs = Number(parts[1]);
    if (!Number.isFinite(expiresAtMs) || Date.now() > expiresAtMs) return false;
    const expected = this.signToken(expiresAtMs);
    const a = Buffer.from(token, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private extractCookie(req: Request): string | undefined {
    const raw = req.headers.cookie;
    if (!raw) return undefined;
    for (const pair of raw.split(';')) {
      const idx = pair.indexOf('=');
      if (idx === -1) continue;
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      if (k === COOKIE_NAME) return decodeURIComponent(v);
    }
    return undefined;
  }

  isRequestUnlocked(req: Request): boolean {
    if (!this.enabled) return true;
    const cookieVal = this.extractCookie(req);
    if (this.verifyToken(cookieVal)) return true;
    const headerVal = typeof req.headers['x-reconflow-admin-token'] === 'string'
      ? req.headers['x-reconflow-admin-token'].trim()
      : '';
    return this.verifyToken(headerVal);
  }

  issueSession(res: Response, req?: Request): string {
    const expiresAtMs = Date.now() + SESSION_TTL_MS;
    const token = this.signToken(expiresAtMs);
    const isHttpsReq = req?.secure || req?.headers['x-forwarded-proto'] === 'https';
    const attrs = [
      `${COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ];
    if (this.secureCookie || isHttpsReq) attrs.push('Secure');
    res.setHeader('Set-Cookie', attrs.join('; '));
    return token;
  }

  clearSession(res: Response): void {
    const attrs = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
    if (this.secureCookie) attrs.push('Secure');
    res.setHeader('Set-Cookie', attrs.join('; '));
  }

  middleware = (req: Request, res: Response, next: NextFunction): void => {
    if (!this.enabled) {
      next();
      return;
    }
    const p = req.path;
    if (
      p === '/health' ||
      p === '/admin-auth/status' ||
      p === '/admin-auth/login' ||
      p === '/admin-auth/logout' ||
      p.startsWith('/agent/')
    ) {
      next();
      return;
    }
    if (this.isRequestUnlocked(req)) {
      next();
      return;
    }
    res.status(401).json({
      error: 'Instance password required (AUTH_MODE=password). Sign in to unlock ReconFlow.',
      code: 'ADMIN_AUTH_REQUIRED',
    });
  };
}
