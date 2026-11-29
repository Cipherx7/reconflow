import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { db, DEFAULT_USER_EMAIL, DEFAULT_USER_ID, DEFAULT_WORKSPACE_ID } from './db';
import type { WorkspaceUser } from '../shared/types';

export interface AuthenticatedRequest extends Request {
  user?: WorkspaceUser;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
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
 * Resolves the active workspace via:
 * 1. Anonymous recovery-key verifier (`X-ReconFlow-Workspace` + `Authorization: Bearer <authVerifier>`,
 *    or SSE query params `workspaceId` + `authVerifier` for EventSource).
 * 2. Legacy session Bearer token (if any).
 * Server NEVER receives the raw recovery key — only its SHA-256 authVerifier compared against scrypt hash.
 */
export function resolveWorkspaceAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const headerWs = typeof req.headers['x-reconflow-workspace'] === 'string'
    ? req.headers['x-reconflow-workspace'].trim()
    : '';
  const queryWs = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : '';
  const workspaceId = headerWs || queryWs;

  const authHeader = req.headers.authorization;
  const bearerToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const queryVerifier = typeof req.query.authVerifier === 'string' ? req.query.authVerifier.trim() : '';
  const token = bearerToken || queryVerifier;

  // Anonymous workspace recovery-key auth
  if (workspaceId) {
    const storedHash = db.getWorkspaceRecoveryHash(workspaceId);
    if (!storedHash || !token || !verifyPassword(token, storedHash)) {
      res.status(401).json({ error: 'Invalid workspace recovery key. Check your recovery link or create a new workspace.' });
      return;
    }
    req.user = {
      id: `anon-${workspaceId.slice(0, 12)}`,
      email: 'workspace-operator@local',
      workspaceId,
      role: 'owner',
    };
    next();
    return;
  }

  // Legacy session token support (if present)
  if (bearerToken) {
    const user = db.getUserBySessionToken(bearerToken);
    if (user) {
      req.user = {
        id: user.id,
        email: user.email,
        workspaceId: user.workspaceId,
        role: user.role,
      };
      next();
      return;
    }
  }

  // Allow test harness access to ws-default only in test mode
  if (process.env.NODE_ENV === 'test') {
    req.user = {
      id: DEFAULT_USER_ID,
      email: DEFAULT_USER_EMAIL,
      workspaceId: DEFAULT_WORKSPACE_ID,
      role: 'owner',
    };
    next();
    return;
  }

  res.status(401).json({ error: 'Workspace recovery key required.' });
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
