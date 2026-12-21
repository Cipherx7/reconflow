/**
 * Runtime Frontend Configuration Loader.
 *
 * Fetches `/config.json` from the backend at runtime so a single Docker image
 * works everywhere with zero build-time baked host configuration.
 */

import { apiUrl } from './apiBase';

export interface ClientRuntimeConfig {
  appName: string;
  publicMode: boolean;
  authMode: 'none' | 'password';
  databaseEngine: 'postgresql' | 'sqlite';
  allowBackendSsh: boolean;
  defaultConnectionType: 'agent' | 'ssh';
  relayUrl: string;
  agentReleaseRepo: string;
  agentReleaseBaseUrl: string;
  agentReleaseSource: 'self-hosted' | 'custom-mirror';
  agentBinariesBundled: boolean;
  minAgentVersion: string;
  latestAgentVersion: string;
  toolbox?: {
    enabled: boolean;
    image: string;
    allowRawSockets: boolean;
    allowInternalTargets: boolean;
  };
  features: {
    directTransport: boolean;
    unauthenticatedExposureWarning: boolean;
  };
}

const DEFAULT_CLIENT_CONFIG: ClientRuntimeConfig = {
  appName: 'ReconFlow',
  publicMode: false,
  authMode: 'none',
  databaseEngine: 'postgresql',
  allowBackendSsh: true,
  defaultConnectionType: 'agent',
  relayUrl:
    typeof window !== 'undefined'
      ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/agent/connect`
      : 'ws://localhost:3000/agent/connect',
  agentReleaseRepo: 'reconflow/reconflow',
  agentReleaseBaseUrl:
    typeof window !== 'undefined'
      ? `${window.location.origin}/downloads/agent`
      : 'http://127.0.0.1:3000/downloads/agent',
  agentReleaseSource: 'self-hosted',
  agentBinariesBundled: false,
  minAgentVersion: '0.1.0',
  latestAgentVersion: '0.1.0',
  features: {
    directTransport: false,
    unauthenticatedExposureWarning: false,
  },
};

let cachedRuntimeConfig: ClientRuntimeConfig | null = null;

export async function loadRuntimeConfig(): Promise<ClientRuntimeConfig> {
  if (cachedRuntimeConfig) return cachedRuntimeConfig;
  try {
    const res = await fetch(apiUrl('/config.json'), {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const data = (await res.json()) as Partial<ClientRuntimeConfig>;
      cachedRuntimeConfig = {
        ...DEFAULT_CLIENT_CONFIG,
        ...data,
        features: {
          ...DEFAULT_CLIENT_CONFIG.features,
          ...(data.features ?? {}),
        },
      };
      return cachedRuntimeConfig;
    }
  } catch {
    // Fall back gracefully if offline
  }
  cachedRuntimeConfig = DEFAULT_CLIENT_CONFIG;
  return cachedRuntimeConfig;
}

export function getCachedRuntimeConfig(): ClientRuntimeConfig {
  return cachedRuntimeConfig ?? DEFAULT_CLIENT_CONFIG;
}

export type RuntimePublicConfig = ClientRuntimeConfig;
export const fetchRuntimeConfig = loadRuntimeConfig;
