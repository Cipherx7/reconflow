/**
 * Resolves ReconFlow API and SSE endpoints safely across:
 * 1. Local dev / Docker / single-origin Node deployments (same-origin `/api/*`)
 * 2. Vercel static frontend + external persistent Node/SSH backend (`VITE_API_BASE_URL`)
 * 3. Standalone static Vercel hosting without a backend (browser-local mode)
 */
const CONFIGURED_API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

let activeApiBase = '';

function isSameOriginUrl(url: string): boolean {
  if (!url || typeof window === 'undefined') return false;
  try {
    return new URL(url).origin === window.location.origin;
  } catch {
    return false;
  }
}

async function probeHealth(base: string): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${base}/api/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('application/json')) return false;
    const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    return Boolean(data && data.ok === true);
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Probes same-origin `/api/health` first (so local dev / Docker / AI Studio preview never
 * break if `VITE_API_BASE_URL` happens to point to a static frontend URL), then falls back
 * to `VITE_API_BASE_URL` if configured and distinct from the current origin.
 */
export async function detectWorkingApiBase(): Promise<boolean> {
  if (await probeHealth('')) {
    activeApiBase = '';
    return true;
  }
  if (CONFIGURED_API_BASE && !isSameOriginUrl(CONFIGURED_API_BASE)) {
    if (await probeHealth(CONFIGURED_API_BASE)) {
      activeApiBase = CONFIGURED_API_BASE;
      return true;
    }
  }
  activeApiBase = '';
  return false;
}

export function getActiveApiBase(): string {
  return activeApiBase;
}

export function apiUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  return activeApiBase ? `${activeApiBase}${path}` : path;
}
