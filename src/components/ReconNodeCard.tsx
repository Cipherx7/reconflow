import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { AlertTriangle } from 'lucide-react';
import { isJsNodeValidated } from '../shared/dag';
import { getNodePlugin } from '../shared/nodes';
import type { WorkflowNodeData } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { RiskBadge } from './RiskBadge';

function ReconNodeCardInner({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as WorkflowNodeData;
  const plugin = getNodePlugin(nodeData.type);
  const runNode = useReconStore((s) => s.activeRun?.nodeResults[id]);
  const passiveOnly = useReconStore((s) => Boolean(s.workflow?.settings?.passiveOnly));
  const server = useReconStore((s) =>
    nodeData.serverId ? (s.servers.find((srv) => srv.id === nodeData.serverId) ?? null) : null,
  );
  const status = runNode?.status ?? 'idle';

  let summary = plugin?.description ?? '';
  if (plugin) {
    try {
      const parsed = plugin.configSchema.safeParse(nodeData.config);
      summary = plugin.summarizeConfig(parsed.success ? parsed.data : plugin.defaultConfig);
    } catch {
      summary = plugin.description;
    }
  }

  const isJsNode = nodeData.type === 'javascript';
  const jsValidation = isJsNode ? isJsNodeValidated(nodeData.config) : null;
  const jsValid = !isJsNode || jsValidation?.status === 'valid';
  const jsState = jsValidation ? jsValidation.status : 'valid';
  const malformedCount = runNode?.malformedLines ?? 0;
  const riskClass = plugin?.riskClass ?? 'passive';
  const willBeSkippedByPassive = passiveOnly && riskClass !== 'passive';

  const statusDotClass =
    status === 'running' || status === 'installing'
      ? 'bg-[var(--rf-warn)] animate-pulse'
      : status === 'done'
        ? 'bg-[var(--rf-ok)]'
        : status === 'failed'
          ? 'bg-[var(--rf-bad)]'
          : status === 'skipped'
            ? 'bg-[var(--rf-mut)]'
            : status === 'stopped'
              ? 'bg-[var(--rf-mut)]'
              : 'bg-[var(--rf-line)]';

  const statusText =
    status === 'installing'
      ? 'installing'
      : status === 'running'
        ? 'running'
        : status === 'done'
          ? `${runNode?.itemCount ?? 0} items`
          : status === 'skipped'
            ? 'skipped'
            : status === 'failed'
              ? 'failed'
              : null;

  const inputs = plugin?.inputs ?? [];
  const outputs = plugin?.outputs ?? [];

  return (
    <div
      data-testid={`recon-node-${id}`}
      className={`w-[224px] rounded-lg border bg-[var(--rf-panel)] transition-shadow select-none ${
        willBeSkippedByPassive ? 'opacity-65 border-dashed' : ''
      } ${
        selected
          ? 'border-[var(--rf-accent)] ring-2 ring-[var(--rf-accent)]/30'
          : isJsNode && !jsValid
            ? 'border-[var(--rf-bad)]/70'
            : 'border-[var(--rf-line)] hover:border-[var(--rf-mut)]'
      }`}
    >
      {/* Input Ports */}
      {inputs.map((port, idx) => (
        <Handle
          key={port.id}
          id={port.id}
          type="target"
          position={Position.Left}
          title={`Input: ${port.label} (${port.type})`}
          style={{ top: inputs.length === 1 ? '44px' : `${32 + idx * 24}px` }}
        />
      ))}

      {/* Output Ports */}
      {outputs.map((port, idx) => (
        <Handle
          key={port.id}
          id={port.id}
          type="source"
          position={Position.Right}
          title={`Output: ${port.label} (${port.type})`}
          style={{ top: outputs.length === 1 ? '44px' : `${32 + idx * 24}px` }}
        />
      ))}

      {/* Header Row */}
      <div className="px-2.5 pt-2 pb-1 flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-mono text-[9.5px] tracking-wider uppercase text-[var(--rf-mut)] truncate">
            {plugin?.paletteCategory ?? plugin?.category ?? 'Node'}
          </span>
          <RiskBadge riskClass={riskClass} compact />
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {statusText && (
            <span
              className={`font-mono text-[10px] tabular-nums ${
                status === 'failed'
                  ? 'text-[var(--rf-bad)]'
                  : status === 'done'
                    ? 'text-[var(--rf-ok)]'
                    : status === 'skipped'
                      ? 'text-[var(--rf-mut)]'
                      : 'text-[var(--rf-warn)]'
              }`}
            >
              {statusText}
            </span>
          )}
          <span className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`} aria-label={`Status: ${status}`} />
        </div>
      </div>

      {/* Title */}
      <div className="px-2.5 font-mono text-[13px] font-medium text-[var(--rf-fg)] truncate">
        {nodeData.label}
      </div>

      {/* Config Summary */}
      <div className="px-2.5 pt-0.5 pb-2 text-[11.5px] text-[var(--rf-mut)] truncate" title={summary}>
        {summary}
      </div>

      {/* Passive-only skip notice */}
      {(runNode?.skippedReason || willBeSkippedByPassive) && (
        <div className="px-2.5 pb-2">
          <div className="inline-flex items-center gap-1 max-w-full font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--rf-line)] text-[var(--rf-mut)] bg-[var(--rf-bg)] truncate">
            {runNode?.skippedReason ?? 'Skipped in Passive-only mode'}
          </div>
        </div>
      )}

      {/* JavaScript Validation Warning Badge */}
      {isJsNode && !jsValid && (
        <div className="px-2.5 pb-2">
          <div
            data-testid="js-node-invalid-badge"
            className={`inline-flex items-center gap-1 max-w-full font-mono text-[10.5px] px-1.5 py-0.5 rounded border truncate ${
              jsState === 'invalid'
                ? 'border-[var(--rf-bad)]/70 text-[var(--rf-bad)] bg-[var(--rf-bad)]/10'
                : 'border-[var(--rf-warn)]/70 text-[var(--rf-warn)] bg-[var(--rf-warn)]/10'
            }`}
          >
            <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>{jsState === 'invalid' ? 'invalid JSON output' : 'test required'}</span>
          </div>
        </div>
      )}

      {/* Malformed lines warning badge */}
      {malformedCount > 0 && (
        <div className="px-2.5 pb-2">
          <div className="inline-flex items-center gap-1 font-mono text-[10.5px] px-1.5 py-0.5 rounded border border-[var(--rf-warn)]/60 text-[var(--rf-warn)] bg-[var(--rf-warn)]/10">
            {malformedCount} parse error{malformedCount === 1 ? '' : 's'}
          </div>
        </div>
      )}

      {/* Bound Server Row */}
      {plugin?.requiresServer && (
        <div className="px-2.5 pb-2">
          <div
            className={`inline-flex items-center max-w-full font-mono text-[11px] px-1.5 py-0.5 rounded border truncate ${
              server
                ? 'border-[var(--rf-line)] text-[var(--rf-mut)] bg-[var(--rf-bg)]'
                : 'border-[var(--rf-warn)] text-[var(--rf-warn)] bg-[var(--rf-warn)]/10'
            }`}
          >
            {server ? server.name : 'choose a server'}
          </div>
        </div>
      )}
    </div>
  );
}

export const ReconNodeCard = memo(ReconNodeCardInner);
