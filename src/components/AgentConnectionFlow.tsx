import {
  deriveAgentConnectionFlow,
  type AgentConnectionFlowStage,
  type AgentLiveConnectionState,
  type FlowLinkVisualState,
  type FlowNodeVisualState,
} from '../shared/agentConnectionFlow';

interface AgentConnectionFlowProps {
  liveState: AgentLiveConnectionState;
  agentAuthenticated: boolean;
  serverName?: string;
  agentHostname?: string | null;
}

function strokeColorForNode(state: FlowNodeVisualState): string {
  switch (state) {
    case 'completed':
      return 'var(--rf-ok)';
    case 'active':
      return 'var(--rf-accent)';
    case 'error':
      return 'var(--rf-bad)';
    default:
      return 'var(--rf-mut)';
  }
}

function captionClassForNode(state: FlowNodeVisualState): string {
  switch (state) {
    case 'completed':
      return 'text-[var(--rf-ok)]';
    case 'active':
      return 'text-[var(--rf-accent)]';
    case 'error':
      return 'text-[var(--rf-bad)]';
    default:
      return 'text-[var(--rf-mut)]';
  }
}

function ComputerListeningGraphic({ state }: { state: FlowNodeVisualState }) {
  const stroke = strokeColorForNode(state);
  const isListening = state === 'active';
  const isDone = state === 'completed';

  return (
    <svg
      viewBox="0 0 88 64"
      className="w-[74px] h-[54px] shrink-0 overflow-visible"
      aria-hidden="true"
    >
      {/* Subtle radar waves radiating from top-right of computer while listening */}
      {isListening && (
        <g className="rf-flow-pulse-group" stroke={stroke} fill="none" strokeLinecap="round">
          <path d="M68 14 A10 10 0 0 1 75 23" strokeWidth="1.6" className="rf-signal-arc-1" />
          <path d="M72 9 A16 16 0 0 1 82 23" strokeWidth="1.4" className="rf-signal-arc-2" />
        </g>
      )}

      {/* Monitor screen frame */}
      <rect
        x="12"
        y="9"
        width="54"
        height="36"
        rx="4.5"
        fill="var(--rf-panel)"
        stroke={stroke}
        strokeWidth={isListening || isDone ? '1.8' : '1.4'}
      />

      {/* Inner terminal display */}
      <rect
        x="16.5"
        y="13.5"
        width="45"
        height="27"
        rx="2"
        fill="var(--rf-bg)"
        stroke="var(--rf-line)"
        strokeWidth="1"
      />

      {/* Terminal lines / live cursor / checkmark inside screen */}
      {isDone ? (
        <path
          d="M32 27.2 L37 32 L46.5 21.5"
          fill="none"
          stroke="var(--rf-ok)"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <g>
          <path
            d="M22 22 L26 25.5 L22 29"
            fill="none"
            stroke={stroke}
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <line
            x1="29.5"
            y1="25.5"
            x2="40"
            y2="25.5"
            stroke="var(--rf-mut)"
            strokeWidth="1.7"
            strokeLinecap="round"
            opacity="0.7"
          />
          <rect
            x="43"
            y="22.8"
            width="5"
            height="5.4"
            rx="0.8"
            fill={stroke}
            className={isListening ? 'rf-cursor-blink' : ''}
            opacity={isListening ? '1' : '0.45'}
          />
          <line
            x1="22"
            y1="34"
            x2="35"
            y2="34"
            stroke="var(--rf-mut)"
            strokeWidth="1.4"
            strokeLinecap="round"
            opacity="0.45"
          />
        </g>
      )}

      {/* Monitor neck & base */}
      <path
        d="M34 45 L32.5 52 M44 45 L45.5 52"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        opacity="0.85"
      />
      <line
        x1="25"
        y1="52.5"
        x2="53"
        y2="52.5"
        stroke={stroke}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function TunnelConduitGraphic({ state }: { state: FlowNodeVisualState }) {
  const stroke = strokeColorForNode(state);
  const isDone = state === 'completed';
  const isActive = state === 'active';

  return (
    <svg
      viewBox="0 0 88 64"
      className="w-[74px] h-[54px] shrink-0 overflow-visible"
      aria-hidden="true"
    >
      {/* Encrypted tunnel outer tube */}
      <path
        d="M17 18 H67"
        stroke={stroke}
        strokeWidth={isDone || isActive ? '1.8' : '1.4'}
        strokeLinecap="round"
      />
      <path
        d="M17 46 H67"
        stroke={stroke}
        strokeWidth={isDone || isActive ? '1.8' : '1.4'}
        strokeLinecap="round"
      />

      {/* Left tunnel portal ring */}
      <ellipse
        cx="17"
        cy="32"
        rx="7"
        ry="14"
        fill="var(--rf-panel)"
        stroke={stroke}
        strokeWidth={isDone || isActive ? '1.8' : '1.4'}
      />

      {/* Middle depth ring */}
      <path
        d="M42 18.2 A6.8 13.8 0 0 1 42 45.8"
        fill="none"
        stroke={stroke}
        strokeWidth="1.2"
        strokeDasharray="3 3"
        opacity="0.65"
      />

      {/* Right tunnel exit ring */}
      <ellipse
        cx="67"
        cy="32"
        rx="7"
        ry="14"
        fill="var(--rf-bg)"
        stroke={stroke}
        strokeWidth={isDone || isActive ? '1.8' : '1.4'}
      />

      {/* Stream inside the tunnel */}
      <line
        x1="21"
        y1="27.5"
        x2="61"
        y2="27.5"
        stroke={stroke}
        strokeWidth="1.6"
        strokeDasharray={isDone ? '6 5' : '4 6'}
        strokeLinecap="round"
        className={isDone || isActive ? 'rf-flow-dash' : ''}
        opacity={isDone ? '0.95' : '0.45'}
      />
      <line
        x1="21"
        y1="36.5"
        x2="61"
        y2="36.5"
        stroke={stroke}
        strokeWidth="1.6"
        strokeDasharray={isDone ? '6 5' : '4 6'}
        strokeLinecap="round"
        className={isDone || isActive ? 'rf-flow-dash-slow' : ''}
        opacity={isDone ? '0.8' : '0.35'}
      />

      {/* Small lock / verified badge resting at top-center of tunnel */}
      <g transform="translate(36, 5)">
        <rect
          x="1"
          y="6"
          width="11"
          height="8"
          rx="2"
          fill="var(--rf-panel)"
          stroke={stroke}
          strokeWidth="1.4"
        />
        <path
          d="M3.8 6 V4 A2.7 2.7 0 0 1 9.2 4 V6"
          fill="none"
          stroke={stroke}
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

function Ed25519TrustGraphic({ state }: { state: FlowNodeVisualState }) {
  const stroke = strokeColorForNode(state);
  const isDone = state === 'completed';
  const isActive = state === 'active';

  return (
    <svg
      viewBox="0 0 88 64"
      className="w-[74px] h-[54px] shrink-0 overflow-visible"
      aria-hidden="true"
    >
      {/* Subtle verification halo when actively verifying key */}
      {isActive && (
        <circle
          cx="44"
          cy="32"
          r="24"
          fill="none"
          stroke={stroke}
          strokeWidth="1.3"
          strokeDasharray="4 5"
          className="rf-flow-dash"
          opacity="0.7"
        />
      )}

      {/* Cryptographic shield */}
      <path
        d="M44 10 L62 17 V31.5 C62 42.5 54.4 50.2 44 54.5 C33.6 50.2 26 42.5 26 31.5 V17 Z"
        fill="var(--rf-panel)"
        stroke={stroke}
        strokeWidth={isDone || isActive ? '1.8' : '1.4'}
        strokeLinejoin="round"
      />

      {/* Inside shield: checkmark when authenticated, Ed25519 key when pending/verifying */}
      {isDone ? (
        <path
          d="M36.5 32.5 L41.8 37.8 L52.5 26"
          fill="none"
          stroke="var(--rf-ok)"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <g stroke={stroke} fill="none" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="39.5" cy="31.5" r="4.2" />
          <path d="M43.7 31.5 H52 M48.8 31.5 V34.8 M51.5 31.5 V34" />
        </g>
      )}
    </svg>
  );
}

function FlowStageGraphic({ stage }: { stage: AgentConnectionFlowStage }) {
  if (stage.id === 'host') return <ComputerListeningGraphic state={stage.state} />;
  if (stage.id === 'tunnel') return <TunnelConduitGraphic state={stage.state} />;
  return <Ed25519TrustGraphic state={stage.state} />;
}

function FlowConnector({
  label,
  state,
}: {
  label: string;
  state: FlowLinkVisualState;
}) {
  const stroke =
    state === 'connected'
      ? 'var(--rf-ok)'
      : state === 'flowing'
        ? 'var(--rf-accent)'
        : state === 'error'
          ? 'var(--rf-bad)'
          : 'var(--rf-line)';

  return (
    <div
      className="flex sm:flex-col items-center justify-center gap-1.5 sm:gap-1 py-1 sm:py-0 sm:w-20 md:w-24 shrink-0 select-none"
      aria-hidden="true"
    >
      {/* Horizontal desktop flow track */}
      <svg viewBox="0 0 92 20" className="hidden sm:block w-full h-5 overflow-visible">
        {/* Base subtle track */}
        <line
          x1="2"
          y1="10"
          x2="82"
          y2="10"
          stroke="var(--rf-line)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        {/* Active or connected animated beam */}
        {state !== 'idle' && (
          <line
            x1="2"
            y1="10"
            x2="82"
            y2="10"
            stroke={stroke}
            strokeWidth={state === 'connected' ? '2' : '1.9'}
            strokeDasharray={state === 'flowing' ? '6 6' : undefined}
            strokeLinecap="round"
            className={state === 'flowing' ? 'rf-flow-dash' : ''}
          />
        )}
        {/* Directional arrowhead */}
        <path
          d="M78 5.5 L85 10 L78 14.5"
          fill="none"
          stroke={stroke}
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>

      {/* Vertical mobile flow track */}
      <svg viewBox="0 0 20 32" className="sm:hidden w-5 h-8 overflow-visible">
        <line x1="10" y1="2" x2="10" y2="26" stroke="var(--rf-line)" strokeWidth="1.5" strokeLinecap="round" />
        {state !== 'idle' && (
          <line
            x1="10"
            y1="2"
            x2="10"
            y2="26"
            stroke={stroke}
            strokeWidth="1.9"
            strokeDasharray={state === 'flowing' ? '5 5' : undefined}
            strokeLinecap="round"
            className={state === 'flowing' ? 'rf-flow-dash' : ''}
          />
        )}
        <path
          d="M6 22 L10 28 L14 22"
          fill="none"
          stroke={stroke}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>

      <span className="font-mono text-[10px] tracking-wide uppercase text-[var(--rf-mut)]">
        {label}
      </span>
    </div>
  );
}

export function AgentConnectionFlow({
  liveState,
  agentAuthenticated,
  serverName,
  agentHostname,
}: AgentConnectionFlowProps) {
  const flow = deriveAgentConnectionFlow({
    liveState,
    agentAuthenticated,
    serverName,
    agentHostname,
  });

  const toneClass =
    flow.overallTone === 'ok'
      ? 'text-[var(--rf-ok)]'
      : flow.overallTone === 'accent'
        ? 'text-[var(--rf-accent)]'
        : flow.overallTone === 'bad'
          ? 'text-[var(--rf-bad)]'
          : 'text-[var(--rf-warn)]';

  return (
    <div className="space-y-4" data-testid="agent-live-flow">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[13px] font-semibold text-[var(--rf-fg)]">Live agent connection</div>
        <span
          data-testid="agent-live-state-badge"
          className={`font-mono text-[11.5px] font-medium ${toneClass}`}
        >
          {flow.overallLabel}
        </span>
      </div>

      {/* 3-Step Live Visual Flow: Computer (listening) -> Tunnel -> Ed25519 Verified */}
      <div
        className="flex flex-col sm:flex-row items-center sm:items-start justify-between gap-1 sm:gap-2 py-2"
        role="list"
        aria-label="Live agent connection stages"
      >
        {flow.stages.map((stage, idx) => (
          <div
            key={stage.id}
            className="contents"
          >
            <div
              role="listitem"
              data-testid={`live-flow-stage-${stage.id}`}
              data-stage-state={stage.state}
              className="flex flex-col items-center text-center min-w-0 flex-1 px-1"
            >
              <FlowStageGraphic stage={stage} />
              <div className="mt-2 font-mono text-[11.5px] font-semibold text-[var(--rf-fg)] leading-tight">
                {stage.stepNumber}. {stage.title}
              </div>
              <div className={`mt-0.5 font-mono text-[11px] leading-tight ${captionClassForNode(stage.state)}`}>
                {stage.caption}
              </div>
              <div
                className="mt-0.5 text-[11px] text-[var(--rf-mut)] truncate max-w-[175px]"
                title={stage.detail}
              >
                {stage.detail}
              </div>
            </div>

            {idx < 2 && (
              <div className="sm:pt-5 flex items-center justify-center">
                <FlowConnector
                  label={flow.links[idx].label}
                  state={flow.links[idx].state}
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
