/**
 * Pure state derivation for the 3-step live agent connection flow diagram:
 *   1. Target host (computer listening for enrollment)
 *   2. Outbound WSS tunnel (encrypted relay link)
 *   3. Ed25519 authentication (challenge-response & workspace ready)
 */

export type AgentLiveConnectionState =
  | 'waiting'
  | 'connected'
  | 'authenticated'
  | 'disconnected'
  | 'revoked';

export type FlowNodeVisualState = 'active' | 'completed' | 'pending' | 'error';
export type FlowLinkVisualState = 'flowing' | 'connected' | 'idle' | 'error';

export interface AgentConnectionFlowStage {
  id: 'host' | 'tunnel' | 'auth';
  stepNumber: 1 | 2 | 3;
  title: string;
  caption: string;
  detail: string;
  state: FlowNodeVisualState;
}

export interface AgentConnectionFlowModel {
  overallLabel: string;
  overallTone: 'ok' | 'accent' | 'warn' | 'bad';
  stages: [AgentConnectionFlowStage, AgentConnectionFlowStage, AgentConnectionFlowStage];
  links: [
    { id: 'host-to-tunnel'; label: string; state: FlowLinkVisualState },
    { id: 'tunnel-to-auth'; label: string; state: FlowLinkVisualState },
  ];
}

export function deriveAgentConnectionFlow(params: {
  liveState: AgentLiveConnectionState;
  agentAuthenticated: boolean;
  serverName?: string;
  agentHostname?: string | null;
}): AgentConnectionFlowModel {
  const { liveState, agentAuthenticated, serverName, agentHostname } = params;
  const hostDisplay = agentHostname
    ? `agent@${agentHostname}`
    : serverName?.trim() || 'Target server';

  if (agentAuthenticated || liveState === 'authenticated') {
    return {
      overallLabel: 'Authenticated',
      overallTone: 'ok',
      stages: [
        {
          id: 'host',
          stepNumber: 1,
          title: 'Target host',
          caption: 'Agent active',
          detail: hostDisplay,
          state: 'completed',
        },
        {
          id: 'tunnel',
          stepNumber: 2,
          title: 'Secure tunnel',
          caption: 'WSS connected',
          detail: 'Outbound encrypted link',
          state: 'completed',
        },
        {
          id: 'auth',
          stepNumber: 3,
          title: 'Ed25519 auth',
          caption: 'Verified & online',
          detail: 'Ready for signed jobs',
          state: 'completed',
        },
      ],
      links: [
        { id: 'host-to-tunnel', label: 'WSS', state: 'connected' },
        { id: 'tunnel-to-auth', label: 'Ed25519', state: 'connected' },
      ],
    };
  }

  if (liveState === 'connected') {
    return {
      overallLabel: 'Tunnel connected · verifying key',
      overallTone: 'accent',
      stages: [
        {
          id: 'host',
          stepNumber: 1,
          title: 'Target host',
          caption: 'Enroll received',
          detail: hostDisplay,
          state: 'completed',
        },
        {
          id: 'tunnel',
          stepNumber: 2,
          title: 'Secure tunnel',
          caption: 'WSS connected',
          detail: 'Outbound encrypted link',
          state: 'completed',
        },
        {
          id: 'auth',
          stepNumber: 3,
          title: 'Ed25519 auth',
          caption: 'Verifying key',
          detail: 'Challenge-response',
          state: 'active',
        },
      ],
      links: [
        { id: 'host-to-tunnel', label: 'WSS', state: 'connected' },
        { id: 'tunnel-to-auth', label: 'Ed25519', state: 'flowing' },
      ],
    };
  }

  if (liveState === 'revoked' || liveState === 'disconnected') {
    const isRevoked = liveState === 'revoked';
    return {
      overallLabel: isRevoked ? 'Agent revoked' : 'Connection lost',
      overallTone: 'bad',
      stages: [
        {
          id: 'host',
          stepNumber: 1,
          title: 'Target host',
          caption: isRevoked ? 'Key revoked' : 'Disconnected',
          detail: hostDisplay,
          state: 'error',
        },
        {
          id: 'tunnel',
          stepNumber: 2,
          title: 'Secure tunnel',
          caption: 'Link closed',
          detail: 'Outbound WSS',
          state: 'error',
        },
        {
          id: 'auth',
          stepNumber: 3,
          title: 'Ed25519 auth',
          caption: isRevoked ? 'Re-enroll required' : 'Waiting to reconnect',
          detail: 'Challenge-response',
          state: 'pending',
        },
      ],
      links: [
        { id: 'host-to-tunnel', label: 'WSS', state: 'error' },
        { id: 'tunnel-to-auth', label: 'Ed25519', state: 'idle' },
      ],
    };
  }

  // Default: waiting / listening for outbound enrollment
  return {
    overallLabel: 'Listening for agent',
    overallTone: 'warn',
    stages: [
      {
        id: 'host',
        stepNumber: 1,
        title: 'Target host',
        caption: 'Listening for enroll',
        detail: hostDisplay,
        state: 'active',
      },
      {
        id: 'tunnel',
        stepNumber: 2,
        title: 'Secure tunnel',
        caption: 'Waiting for WSS',
        detail: 'Outbound encrypted link',
        state: 'pending',
      },
      {
        id: 'auth',
        stepNumber: 3,
        title: 'Ed25519 auth',
        caption: 'Pending handshake',
        detail: 'Challenge-response',
        state: 'pending',
      },
    ],
    links: [
      { id: 'host-to-tunnel', label: 'WSS', state: 'flowing' },
      { id: 'tunnel-to-auth', label: 'Ed25519', state: 'idle' },
    ],
  };
}
