/**
 * Resolves ReconFlow API and SSE endpoints.
 *
 * - In local dev, Docker, and single-origin deployments, `VITE_API_BASE_URL` is empty
 *   and all requests go to same-origin `/api/*`.
 * - When hosting the Vite frontend on Vercel with a separate persistent Node/SSH backend
 *   (Fly.io, Railway, Render, or VPS), set `VITE_API_BASE_URL=https://api.your-domain.com`
 *   in your Vercel project environment variables.
 */
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

export function apiUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  return API_BASE_URL ? `${API_BASE_URL}${path}` : path;
}
