import { createHmac, timingSafeEqual } from 'node:crypto';
import { isValidDomain } from '../../src/shared/safeCommand';

export interface TriggerEnvelopePayload {
  source: 'manual' | 'schedule' | 'webhook' | 'telegram' | 'whatsapp';
  receivedAt: string;
  sourceIdMasked?: string;
  payload: Record<string, unknown>;
  targetsFromPayload: string[];
}

const IPV4_OR_CIDR_RE = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/(?:[0-9]|[12][0-9]|3[0-2]))?$/;

export function sanitizeTriggerTargets(rawCandidates: unknown): string[] {
  const list: string[] = [];
  if (typeof rawCandidates === 'string') {
    list.push(...rawCandidates.split(/[\s,;]+/));
  } else if (Array.isArray(rawCandidates)) {
    for (const item of rawCandidates) {
      if (typeof item === 'string') list.push(item);
    }
  }
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const trimmed = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!trimmed || trimmed.length > 253) continue;
    if (/[;&|`$<>\\'"\r\n]/.test(trimmed)) continue;
    const withoutWildcard = trimmed.startsWith('*.') ? trimmed.slice(2) : trimmed;
    const ok = isValidDomain(withoutWildcard) || IPV4_OR_CIDR_RE.test(trimmed);
    if (!ok) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      clean.push(trimmed);
    }
  }
  return clean.slice(0, 100);
}

export function maskTriggerSourceId(rawId: string | number | null | undefined): string {
  const s = String(rawId ?? '').trim();
  if (!s) return 'unknown';
  if (s.length <= 4) return '••••';
  return `${s.slice(0, 2)}••••${s.slice(-2)}`;
}

export function safeTimingEqualHex(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function computeWebhookHmac(secret: string, timestamp: string, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

export interface WebhookVerifyInput {
  rawBody: string;
  headers: Record<string, string | string[] | undefined>;
  secret: string;
  authMode: 'hmac_sha256' | 'secret_header';
  maxBodyBytes: number;
  replayWindowSec: number;
  seenNonces: Map<string, number>;
  rateBucket: number[];
  rateLimitPerMin: number;
  nowMs?: number;
}

export interface WebhookVerifyResult {
  ok: boolean;
  statusCode: number;
  reason?: string;
  targets?: string[];
  parsedBody?: Record<string, unknown>;
  nonce?: string;
}

function getHeader(headers: Record<string, string | string[] | undefined>, name: string): string {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
    }
  }
  return '';
}

export function verifyWebhookRequest(input: WebhookVerifyInput): WebhookVerifyResult {
  const nowMs = input.nowMs ?? Date.now();

  // 1. Rate limit check (sliding 60s window)
  const cutoff = nowMs - 60_000;
  while (input.rateBucket.length > 0 && input.rateBucket[0]! < cutoff) {
    input.rateBucket.shift();
  }
  if (input.rateBucket.length >= input.rateLimitPerMin) {
    return { ok: false, statusCode: 429, reason: 'Webhook rate limit exceeded' };
  }

  // 2. Body size cap
  const bodyBytes = Buffer.byteLength(input.rawBody, 'utf8');
  if (bodyBytes > input.maxBodyBytes) {
    return {
      ok: false,
      statusCode: 413,
      reason: `Payload size (${bodyBytes} bytes) exceeds limit (${input.maxBodyBytes} bytes)`,
    };
  }

  // 3. Timestamp + replay-protection nonce
  const tsHeader = getHeader(input.headers, 'x-reconflow-timestamp').trim();
  const nonce = getHeader(input.headers, 'x-reconflow-nonce').trim();
  const tsSec = Number(tsHeader);
  if (!tsHeader || !Number.isFinite(tsSec)) {
    return { ok: false, statusCode: 401, reason: 'Missing or invalid X-ReconFlow-Timestamp header' };
  }
  const driftSec = Math.abs(Math.floor(nowMs / 1000) - Math.floor(tsSec));
  if (driftSec > input.replayWindowSec) {
    return {
      ok: false,
      statusCode: 401,
      reason: `Timestamp outside replay window (${driftSec}s > ${input.replayWindowSec}s)`,
    };
  }
  if (!nonce || nonce.length < 8 || nonce.length > 128) {
    return { ok: false, statusCode: 401, reason: 'Missing or invalid X-ReconFlow-Nonce header (min 8 chars)' };
  }

  // Prune expired nonces and reject replays
  for (const [nKey, expMs] of input.seenNonces.entries()) {
    if (expMs <= nowMs) input.seenNonces.delete(nKey);
  }
  if (input.seenNonces.has(nonce)) {
    return { ok: false, statusCode: 409, reason: 'Replayed nonce rejected' };
  }

  // 4. Signature / Secret check (constant-time)
  if (!input.secret || input.secret.length < 16) {
    return { ok: false, statusCode: 500, reason: 'Webhook secret not configured on workflow' };
  }
  if (input.authMode === 'hmac_sha256') {
    const sigHeader = getHeader(input.headers, 'x-reconflow-signature').trim();
    const providedHex = sigHeader.startsWith('sha256=') ? sigHeader.slice('sha256='.length) : sigHeader;
    if (!providedHex || !/^[a-f0-9]{64}$/i.test(providedHex)) {
      return { ok: false, statusCode: 401, reason: 'Missing or malformed X-ReconFlow-Signature (expected sha256=<hex>)' };
    }
    const expectedHex = computeWebhookHmac(input.secret, tsHeader, input.rawBody);
    if (!safeTimingEqualHex(providedHex.toLowerCase(), expectedHex.toLowerCase())) {
      return { ok: false, statusCode: 401, reason: 'Invalid HMAC-SHA256 signature' };
    }
  } else {
    const secretHeader = getHeader(input.headers, 'x-reconflow-secret').trim();
    if (!secretHeader || !safeTimingEqualHex(secretHeader, input.secret)) {
      return { ok: false, statusCode: 401, reason: 'Invalid X-ReconFlow-Secret header' };
    }
  }

  // 5. Parse JSON payload safely
  let parsedBody: Record<string, unknown> = {};
  if (input.rawBody.trim().length > 0) {
    try {
      const parsed = JSON.parse(input.rawBody);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, statusCode: 400, reason: 'Webhook payload must be a JSON object' };
      }
      parsedBody = parsed as Record<string, unknown>;
    } catch {
      return { ok: false, statusCode: 400, reason: 'Invalid JSON payload' };
    }
  }

  // Record accepted nonce + rate-limit hit AFTER auth succeeds
  input.seenNonces.set(nonce, nowMs + input.replayWindowSec * 1000);
  input.rateBucket.push(nowMs);

  const rawTargets = parsedBody.targets ?? parsedBody.target ?? parsedBody.domains ?? parsedBody.domain;
  const targets = sanitizeTriggerTargets(rawTargets);

  return { ok: true, statusCode: 200, targets, parsedBody, nonce };
}

export interface ParsedTelegramCommand {
  ok: boolean;
  reason?: string;
  command?: string;
  targets: string[];
}

/**
 * Strict Telegram command parser: accepts `<prefix> <target1> [target2 ...]`
 * (e.g. `/recon example.com`). Rejects arbitrary chat messages or shell characters.
 */
export function parseTelegramCommand(text: string, commandPrefix = '/recon'): ParsedTelegramCommand {
  const trimmed = text.trim();
  const prefix = (commandPrefix || '/recon').trim();
  if (!trimmed) return { ok: false, reason: 'Empty message', targets: [] };

  const tokens = trimmed.split(/\s+/);
  const cmdToken = (tokens[0] ?? '').split('@')[0]!; // supports /recon@my_bot
  if (cmdToken.toLowerCase() !== prefix.toLowerCase()) {
    return { ok: false, reason: `Message does not start with ${prefix}`, targets: [] };
  }

  const rawArgs = tokens.slice(1);
  if (rawArgs.length === 0) {
    return { ok: true, command: cmdToken, targets: [] };
  }
  for (const arg of rawArgs) {
    if (/[;&|`$<>\\'"\r\n]/.test(arg)) {
      return { ok: false, reason: 'Disallowed characters in command arguments', targets: [] };
    }
  }
  const targets = sanitizeTriggerTargets(rawArgs);
  if (targets.length === 0) {
    return { ok: false, reason: 'No valid domain, IP, or CIDR targets found in command', targets: [] };
  }
  return { ok: true, command: cmdToken, targets };
}

export function isTelegramChatAllowed(chatId: string | number, allowedChatIds: string | string[]): boolean {
  const normalized = String(chatId).trim();
  if (!normalized) return false;
  const list = Array.isArray(allowedChatIds)
    ? allowedChatIds.map((s) => String(s).trim()).filter(Boolean)
    : String(allowedChatIds)
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
  if (list.length === 0) return false; // Allowlist is REQUIRED
  return list.includes(normalized);
}

export interface WhatsAppParsedMessage {
  ok: boolean;
  reason?: string;
  senderMasked?: string;
  senderE164?: string;
  targets: string[];
}

export function verifyMetaHubSignature(rawBody: string, signatureHeader: string, appSecret: string): boolean {
  if (!appSecret || !signatureHeader) return false;
  const hex = signatureHeader.startsWith('sha256=') ? signatureHeader.slice('sha256='.length) : '';
  if (!/^[a-f0-9]{64}$/i.test(hex)) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return safeTimingEqualHex(hex.toLowerCase(), expected.toLowerCase());
}

/**
 * Parses an official Meta WhatsApp Business Cloud API webhook payload
 * (object: "whatsapp_business_account"). Enforces sender E.164 allowlist and
 * strict command parsing. Never uses unofficial WhatsApp Web automation.
 */
export function parseWhatsAppCloudWebhook(
  payload: unknown,
  allowedSenders: string | string[],
  commandPrefix = '/recon',
): WhatsAppParsedMessage {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, reason: 'Invalid payload object', targets: [] };
  }
  const root = payload as Record<string, unknown>;
  if (root.object !== 'whatsapp_business_account') {
    return { ok: false, reason: 'Not a whatsapp_business_account Cloud API event', targets: [] };
  }
  const entries = Array.isArray(root.entry) ? root.entry : [];
  const firstEntry = entries[0] as Record<string, unknown> | undefined;
  const changes = Array.isArray(firstEntry?.changes) ? firstEntry.changes : [];
  const firstChange = changes[0] as Record<string, unknown> | undefined;
  const value = firstChange?.value as Record<string, unknown> | undefined;
  const messages = Array.isArray(value?.messages) ? value.messages : [];
  const msg = messages[0] as Record<string, unknown> | undefined;
  if (!msg) {
    return { ok: false, reason: 'No message event in webhook payload', targets: [] };
  }
  const from = String(msg.from ?? '').replace(/[^\d+]/g, '');
  const allowedList = (Array.isArray(allowedSenders) ? allowedSenders : String(allowedSenders).split(/[\s,;]+/))
    .map((s) => s.replace(/[^\d+]/g, '').replace(/^\+/, ''))
    .filter(Boolean);
  const normalizedFrom = from.replace(/^\+/, '');
  if (allowedList.length === 0 || !allowedList.includes(normalizedFrom)) {
    return {
      ok: false,
      reason: 'Sender number is not in the required allowlist',
      senderMasked: maskTriggerSourceId(normalizedFrom),
      targets: [],
    };
  }
  const textBody = String((msg.text as Record<string, unknown> | undefined)?.body ?? '');
  const cmd = parseTelegramCommand(textBody, commandPrefix);
  if (!cmd.ok) {
    return {
      ok: false,
      reason: cmd.reason,
      senderMasked: maskTriggerSourceId(normalizedFrom),
      targets: [],
    };
  }
  return {
    ok: true,
    senderE164: normalizedFrom,
    senderMasked: maskTriggerSourceId(normalizedFrom),
    targets: cmd.targets,
  };
}

/**
 * Formats a short, safe chat status reply for Telegram / WhatsApp triggers (Part B3).
 * NEVER includes raw findings, host lists, or secrets.
 */
export function formatSafeChatReply(params: {
  phase: 'started' | 'done' | 'failed';
  workflowName: string;
  runId: string;
  itemCount?: number;
  newCount?: number;
  runUrl?: string;
}): string {
  const safeName = params.workflowName.replace(/[\r\n]/g, ' ').slice(0, 80);
  const link = params.runUrl ? ` · ${params.runUrl}` : '';
  if (params.phase === 'started') {
    return `Run started: ${safeName} (${params.runId})${link}`;
  }
  if (params.phase === 'failed') {
    return `Run failed: ${safeName} (${params.runId})${link}`;
  }
  const items = Number(params.itemCount ?? 0);
  const newlyFound = Number(params.newCount ?? 0);
  return `Done: ${items} items, ${newlyFound} new (${safeName})${link}`;
}

export const COMING_SOON_TRIGGER_TILES = [
  { id: 'trigger_email', label: 'Email trigger', description: 'Start a recon workflow from an inbound alert email.' },
  { id: 'trigger_slack', label: 'Slack trigger', description: 'Start via a signed Slack slash command in an allowlisted channel.' },
  { id: 'trigger_discord', label: 'Discord trigger', description: 'Start via a Discord slash command from an allowlisted guild/user.' },
  { id: 'trigger_github', label: 'GitHub event', description: 'Start when a scope file or asset inventory updates in GitHub.' },
] as const;
