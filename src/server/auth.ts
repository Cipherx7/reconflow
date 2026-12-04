import crypto from 'node:crypto';
import { argon2id } from '@noble/hashes/argon2.js';
import type { Request, Response, NextFunction } from 'express';
import type { AuthProvider, AuthRequestContext, AuthVerificationResult } from '../../packages/core/auth';
import { db, DEFAULT_USER_EMAIL, DEFAULT_USER_ID, DEFAULT_WORKSPACE_ID } from './db';
import type { WorkspaceUser } from '../shared/types';

export interface AuthenticatedRequest extends Request {
  user?: WorkspaceUser;
}

const ARGON2_PARAMS = {
  m: 32768, // 32 MiB memory-hard cost
  t: 2,     // 2 iterations
  p: 1,     // 1 lane
  dkLen: 32,
} as const;

/**
 * Hashes a secret using Argon2id (RFC 9106) with a 16-byte random salt.
 * Encoded format: `argon2id$m=32768,t=2,p=1$<saltHex>$<hashHex>`
 */
export function hashPasswordArgon2id(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = argon2id(new TextEncoder().encode(password), salt, ARGON2_PARAMS);
  return `argon2id$m=${ARGON2_PARAMS.m},t=${ARGON2_PARAMS.t},p=${ARGON2_PARAMS.p}$${salt.toString('hex')}$${Buffer.from(derived).toString('hex')}`;
}

export function verifyPasswordArgon2id(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'argon2id') return false;
  const [, paramStr, saltHex, hashHex] = parts;
  if (!paramStr || !saltHex || !hashHex) return false;
  const paramsMap = new Map<string, number>();
  for (const kv of paramStr.split(',')) {
    const [k, v] = kv.split('=');
    const num = Number(v);
    if (!k || !Number.isInteger(num) || num <= 0) return false;
    paramsMap.set(k, num);
  }
  const m = paramsMap.get('m');
  const t = paramsMap.get('t');
  const p = paramsMap.get('p');
  if (!m || !t || !p || m > 262144 || t > 16 || p > 8) return false;

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (salt.length < 8 || expected.length < 16) return false;

  const derived = Buffer.from(
    argon2id(new TextEncoder().encode(password), salt, { m, t, p, dkLen: expected.length }),
  );
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Default password / recovery-verifier hashing (Argon2id).
 */
export function hashPassword(password: string): string {
  return hashPasswordArgon2id(password);
}

/**
 * Timing-safe verification supporting both Argon2id (current default) and legacy scrypt hashes.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  if (storedHash.startsWith('argon2id$')) {
    return verifyPasswordArgon2id(password, storedHash);
  }
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hexHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Default AuthProvider implementation: Recovery-key anonymous workspaces
 * (no sign-up, no email, zero third-party identity providers).
 */
export class RecoveryKeyAuthProvider implements AuthProvider {
  readonly name = 'recovery-key';

  async authenticate(ctx: AuthRequestContext): Promise<AuthVerificationResult> {
    const workspaceId = (ctx.workspaceIdHeader || ctx.workspaceIdQuery || '').trim();
    const bearerToken = ctx.authorizationHeader?.startsWith('Bearer ')
      ? ctx.authorizationHeader.slice(7).trim()
      : '';
    const token = bearerToken || (ctx.authVerifierQuery || '').trim();

    if (workspaceId) {
      const storedHash = db.getWorkspaceRecoveryHash(workspaceId);
      if (!storedHash || !token || !verifyPassword(token, storedHash)) {
        return {
          authenticated: false,
          statusCode: 401,
          error: 'Invalid workspace recovery key. Check your recovery link or create a new workspace.',
        };
      }
      return {
        authenticated: true,
        principal: {
          id: `anon-${workspaceId.slice(0, 12)}`,
          email: 'workspace-operator@local',
          workspaceId,
          role: 'owner',
        },
      };
    }

    if (bearerToken) {
      const user = db.getUserBySessionToken(bearerToken);
      if (user) {
        return {
          authenticated: true,
          principal: {
            id: user.id,
            email: user.email,
            workspaceId: user.workspaceId,
            role: user.role,
          },
        };
      }
    }

    if (process.env.NODE_ENV === 'test') {
      return {
        authenticated: true,
        principal: {
          id: DEFAULT_USER_ID,
          email: DEFAULT_USER_EMAIL,
          workspaceId: DEFAULT_WORKSPACE_ID,
          role: 'owner',
        },
      };
    }

    return {
      authenticated: false,
      statusCode: 401,
      error: 'Workspace recovery key required.',
    };
  }
}

export const defaultAuthProvider: AuthProvider = new RecoveryKeyAuthProvider();

/**
 * Resolves the active workspace via `defaultAuthProvider`:
 * 1. Anonymous recovery-key verifier (`X-ReconFlow-Workspace` + `Authorization: Bearer <authVerifier>`,
 *    or SSE query params `workspaceId` + `authVerifier` for EventSource).
 * 2. Optional legacy local session Bearer token (if any).
 * Server NEVER receives the raw recovery key — only its SHA-256 authVerifier compared against Argon2id/scrypt hash.
 */
export function resolveWorkspaceAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const ctx: AuthRequestContext = {
    workspaceIdHeader:
      typeof req.headers['x-reconflow-workspace'] === 'string'
        ? req.headers['x-reconflow-workspace']
        : undefined,
    workspaceIdQuery: typeof req.query.workspaceId === 'string' ? req.query.workspaceId : undefined,
    authorizationHeader: req.headers.authorization,
    authVerifierQuery: typeof req.query.authVerifier === 'string' ? req.query.authVerifier : undefined,
    cookieHeader: req.headers.cookie,
  };

  void defaultAuthProvider
    .authenticate(ctx)
    .then((result) => {
      if (!result.authenticated || !result.principal) {
        res.status(result.statusCode ?? 401).json({ error: result.error ?? 'Authentication required.' });
        return;
      }
      req.user = result.principal;
      next();
    })
    .catch((err) => {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Authentication check failed.' });
    });
}

/**
 * CSRF guard for mutating API routes: requires custom header `X-Requested-With: ReconFlow`
 * or matching Origin/Host header.
 */
export function csrfProtection(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  const requestedWith = req.headers['x-requested-with'];
  if (requestedWith === 'ReconFlow') {
    next();
    return;
  }
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === String(host)) {
        next();
        return;
      }
    } catch {
      // fall through
    }
  }
  res.status(403).json({ error: 'CSRF check failed: missing X-Requested-With header or mismatched Origin.' });
}

/**
 * Sliding-window per-IP rate limiter for API routes.
 */
export function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (buckets.get(ip) ?? []).filter((t) => t > cutoff);
    if (timestamps.length >= maxRequests) {
      res.status(429).json({ error: 'Rate limit exceeded. Slow down and retry shortly.' });
      return;
    }
    timestamps.push(now);
    buckets.set(ip, timestamps);
    next();
  };
}
