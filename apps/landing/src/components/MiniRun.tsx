import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MINI_RUN_DATASETS,
  MINI_RUN_DURATION_MS,
  type DemoTargetDomain,
  type TableAssetRow,
} from '../lib/demoData';
import { TRY_IT } from '../content';
import { DataTable } from './DataTable';
import { Edge } from './Edge';
import { JsonPanel } from './JsonPanel';
import { NodeCard, type NodeVisualStatus } from './NodeCard';

export interface MiniRunProps {
  readonly reducedMotion: boolean;
}

const TARGET_OPTIONS: readonly DemoTargetDomain[] = [
  'acme-store.example',
  'northwind.test',
  'example.com',
];

export function MiniRun({ reducedMotion }: MiniRunProps) {
  const [domain, setDomain] = useState<DemoTargetDomain>('acme-store.example');
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [runState, setRunState] = useState<'idle' | 'running' | 'done'>('idle');
  const [elapsedMs, setElapsedMs] = useState<number>(0);
  const [inspectedRow, setInspectedRow] = useState<TableAssetRow | null>(null);
  const consoleRef = useRef<HTMLDivElement | null>(null);

  const dataset = MINI_RUN_DATASETS[domain];

  // Deterministic animation loop advancing elapsedMs
  useEffect(() => {
    if (runState !== 'running') return;
    if (reducedMotion) {
      setElapsedMs(MINI_RUN_DURATION_MS);
      setRunState('done');
      return;
    }

    let lastTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const dt = (now - lastTime) * speed;
      lastTime = now;
      setElapsedMs((prev) => {
        const next = Math.min(MINI_RUN_DURATION_MS, prev + dt);
        if (next >= MINI_RUN_DURATION_MS) {
          setRunState('done');
        }
        return next;
      });
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [runState, speed, reducedMotion]);

  // Compute visible events, node statuses, and revealed rows deterministically from elapsedMs
  const { visibleLogs, revealedRows, nodeStatus, nodeCounts } = useMemo(() => {
    const logs = dataset.events.filter((ev) => ev.atMs <= elapsedMs);
    const revealedIds = new Set<string>();
    const statuses: Record<'target' | 'subfinder' | 'httpx' | 'nuclei', NodeVisualStatus> = {
      target: 'idle',
      subfinder: 'idle',
      httpx: 'idle',
      nuclei: 'idle',
    };

    for (const ev of logs) {
      statuses[ev.nodeId] = ev.nodeStatus;
      if (ev.revealRowIds) {
        for (const id of ev.revealRowIds) revealedIds.add(id);
      }
    }

    if (statuses.nuclei === 'done') {
      statuses.nuclei = 'finding';
    }

    const rows = dataset.rows.filter((r) => revealedIds.has(r.id));
    const counts = {
      subfinder: rows.filter((r) => r.foundBy.includes('subfinder')).length,
      httpx: rows.filter((r) => r.foundBy.includes('httpx')).length,
      nuclei: rows.filter((r) => r.isFinding).length,
    };

    return { visibleLogs: logs, revealedRows: rows, nodeStatus: statuses, nodeCounts: counts };
  }, [dataset, elapsedMs]);

  useEffect(() => {
    if (consoleRef.current) {
      consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
    }
  }, [visibleLogs.length]);

  const startOrReplay = () => {
    setInspectedRow(null);
    if (reducedMotion) {
      setElapsedMs(MINI_RUN_DURATION_MS);
      setRunState('done');
      return;
    }
    setElapsedMs(0);
    setRunState('running');
  };

  const selectTarget = (nextDomain: DemoTargetDomain) => {
    setDomain(nextDomain);
    setRunState('idle');
    setElapsedMs(0);
    setInspectedRow(null);
  };

  const progressPct = Math.round((elapsedMs / MINI_RUN_DURATION_MS) * 100);
  const remainingSec = Math.max(0, (MINI_RUN_DURATION_MS - elapsedMs) / (1000 * speed));
  const activeInspectRow = inspectedRow ?? revealedRows[revealedRows.length - 1] ?? null;

  return (
    <div
      data-testid="mini-run"
      style={{
        border: '1px solid var(--line)',
        borderRadius: 'var(--radius-lg)',
        background: 'var(--panel)',
        boxShadow: 'var(--shadow-stage)',
        overflow: 'hidden',
      }}
    >
      {/* Top Toolbar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          padding: '14px 18px',
          borderBottom: '1px solid var(--line)',
          background: 'var(--panel2)',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          <span className="mono" style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>
            Target:
          </span>
          <div
            role="group"
            aria-label="Fictional demo target domain"
            style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '6px' }}
          >
            {TARGET_OPTIONS.map((opt) => {
              const selected = opt === domain;
              return (
                <button
                  key={opt}
                  type="button"
                  className={`btn btn-sm mono ${selected ? 'btn-primary' : ''}`}
                  aria-pressed={selected}
                  onClick={() => selectTarget(opt)}
                >
                  {opt}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          <div
            role="group"
            aria-label="Playback speed"
            style={{
              display: 'inline-flex',
              border: '1px solid var(--line)',
              borderRadius: 'var(--radius-sm)',
              overflow: 'hidden',
            }}
          >
            <button
              type="button"
              className="btn btn-sm mono"
              style={{
                border: 0,
                borderRadius: 0,
                background: speed === 1 ? 'var(--accent-soft)' : 'transparent',
                color: speed === 1 ? 'var(--accent)' : 'var(--muted)',
              }}
              aria-pressed={speed === 1}
              onClick={() => setSpeed(1)}
            >
              1x
            </button>
            <button
              type="button"
              className="btn btn-sm mono"
              style={{
                border: 0,
                borderLeft: '1px solid var(--line)',
                borderRadius: 0,
                background: speed === 2 ? 'var(--accent-soft)' : 'transparent',
                color: speed === 2 ? 'var(--accent)' : 'var(--muted)',
              }}
              aria-pressed={speed === 2}
              onClick={() => setSpeed(2)}
            >
              2x
            </button>
          </div>

          <button
            type="button"
            className="btn btn-primary"
            onClick={startOrReplay}
            data-testid="mini-run-start"
          >
            {runState === 'idle' ? 'Run simulation' : runState === 'running' ? 'Restart' : 'Replay'}
          </button>
        </div>
      </div>

      {/* Disclaimer + Progress Bar */}
      <div
        style={{
          padding: '10px 18px',
          borderBottom: '1px solid var(--line)',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          fontSize: '0.8rem',
        }}
      >
        <span className="mono" style={{ color: 'var(--muted)' }}>
          {TRY_IT.disclaimer} · {dataset.scopeSummary}
        </span>
        <span className="mono tabular" style={{ color: 'var(--text)' }} aria-live="polite">
          {runState === 'idle'
            ? 'Ready · 0 / 12 assets'
            : runState === 'running'
              ? `${progressPct}% · ETA ${remainingSec.toFixed(1)}s · ${revealedRows.length} assets`
              : `Complete · ${revealedRows.length} assets · 1 finding`}
        </span>
      </div>

      <div
        role="progressbar"
        aria-label="Simulation progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressPct}
        style={{ height: '3px', background: 'var(--line)', overflow: 'hidden' }}
      >
        <div
          style={{
            height: '100%',
            width: '100%',
            background: runState === 'done' ? 'var(--ok)' : 'var(--accent)',
            transformOrigin: 'left center',
            transform: `scaleX(${progressPct / 100})`,
            transition: 'transform 120ms linear',
          }}
        />
      </div>

      {/* Node Graph Stage */}
      <div
        className="stage-canvas"
        style={{
          padding: '24px 18px',
          borderBottom: '1px solid var(--line)',
          overflowX: 'auto',
        }}
      >
        <div
          style={{
            position: 'relative',
            width: '910px',
            height: '126px',
            margin: '0 auto',
          }}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 910 126"
            width="910"
            height="126"
            style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
          >
            <Edge
              x1={178}
              y1={58}
              x2={244}
              y2={58}
              progress={nodeStatus.target === 'done' ? 1 : nodeStatus.target === 'running' ? 0.5 : 0.25}
              tone={nodeStatus.target === 'done' ? 'accent' : 'default'}
              showPacket={nodeStatus.subfinder === 'running'}
              packetT={(elapsedMs % 1000) / 1000}
            />
            <Edge
              x1={422}
              y1={58}
              x2={488}
              y2={58}
              progress={nodeStatus.subfinder === 'done' ? 1 : nodeStatus.subfinder === 'running' ? 0.45 : 0.25}
              tone={nodeStatus.subfinder === 'done' ? 'accent' : 'default'}
              showPacket={nodeStatus.httpx === 'running'}
              packetT={(elapsedMs % 1000) / 1000}
            />
            <Edge
              x1={666}
              y1={58}
              x2={732}
              y2={58}
              progress={nodeStatus.httpx === 'done' ? 1 : nodeStatus.httpx === 'running' ? 0.45 : 0.25}
              tone={nodeStatus.nuclei === 'finding' ? 'warn' : nodeStatus.httpx === 'done' ? 'accent' : 'default'}
              showPacket={nodeStatus.nuclei === 'running'}
              packetT={(elapsedMs % 1000) / 1000}
            />
          </svg>

          <div style={{ position: 'absolute', left: 0, top: 14 }}>
            <NodeCard
              compact
              category="INPUT"
              title="Target"
              summary={domain}
              hasInput={false}
              status={nodeStatus.target}
              statusLabel={nodeStatus.target === 'done' ? 'in scope' : undefined}
            />
          </div>

          <div style={{ position: 'absolute', left: 244, top: 14 }}>
            <NodeCard
              compact
              category="DISCOVERY"
              title="subfinder"
              summary="-silent -all · timeout 120s"
              server="your-vps"
              status={nodeStatus.subfinder}
              statusLabel={
                nodeStatus.subfinder === 'done'
                  ? `${nodeCounts.subfinder} hosts`
                  : nodeStatus.subfinder === 'running'
                    ? 'running'
                    : undefined
              }
            />
          </div>

          <div style={{ position: 'absolute', left: 488, top: 14 }}>
            <NodeCard
              compact
              category="PROBE"
              title="httpx"
              summary="-status-code -title · rl 50"
              server="your-vps"
              status={nodeStatus.httpx}
              statusLabel={
                nodeStatus.httpx === 'done'
                  ? `${nodeCounts.httpx} live`
                  : nodeStatus.httpx === 'running' && elapsedMs < 5800
                    ? 'installing'
                    : nodeStatus.httpx === 'running'
                      ? 'probing'
                      : undefined
              }
            />
          </div>

          <div style={{ position: 'absolute', left: 732, top: 14 }}>
            <NodeCard
              compact
              category="SCAN"
              title="nuclei"
              summary="-tags exposure,misconfig"
              server="your-vps"
              hasOutput={false}
              status={nodeStatus.nuclei}
              statusLabel={
                nodeStatus.nuclei === 'finding'
                  ? `${nodeCounts.nuclei} finding`
                  : nodeStatus.nuclei === 'running'
                    ? 'checking'
                    : undefined
              }
            />
          </div>
        </div>
      </div>

      {/* Live Console + Results Table */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          borderBottom: '1px solid var(--line)',
        }}
      >
        <div
          style={{
            background: 'var(--code-bg)',
            borderRight: '1px solid var(--line)',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            className="mono"
            style={{
              padding: '8px 14px',
              borderBottom: '1px solid var(--line)',
              background: 'var(--panel)',
              fontSize: '0.72rem',
              color: 'var(--muted)',
              display: 'flex',
              justifyContent: 'space-between',
            }}
          >
            <span>Live console · your-vps</span>
            <span>{visibleLogs.length} lines</span>
          </div>
          <div
            ref={consoleRef}
            role="log"
            tabIndex={0}
            aria-label="Simulated run console output"
            aria-live="polite"
            className="mono"
            style={{
              padding: '12px 14px',
              fontSize: '0.75rem',
              lineHeight: 1.65,
              height: '220px',
              overflowY: 'auto',
              color: 'var(--code-fg)',
            }}
          >
            {visibleLogs.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--muted)' }}>
                Press “Run simulation” to watch signed jobs execute on your-vps.
              </p>
            ) : (
              visibleLogs.map((ev, idx) => {
                const color =
                  ev.logLevel === 'finding'
                    ? 'var(--warn)'
                    : ev.logLevel === 'install'
                      ? 'var(--accent)'
                      : ev.logLevel === 'ok'
                        ? 'var(--ok)'
                        : 'var(--code-fg)';
                return (
                  <div key={`${ev.atMs}-${idx}`} style={{ color }}>
                    {ev.logLine}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div style={{ padding: '12px 14px', background: 'var(--panel)' }}>
          <JsonPanel row={activeInspectRow} heading="Selected asset JSON" />
        </div>
      </div>

      {/* Results Table */}
      <div>
        <div
          className="mono"
          style={{
            padding: '8px 16px',
            borderBottom: '1px solid var(--line)',
            background: 'var(--panel2)',
            fontSize: '0.72rem',
            color: 'var(--muted)',
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          <span>Discovered inventory ({domain})</span>
          <span className="tabular">{revealedRows.length} / 12 rows</span>
        </div>

        {revealedRows.length === 0 ? (
          <div style={{ padding: '24px 18px', fontSize: '0.875rem', color: 'var(--muted)' }}>
            No rows yet. Start the simulation above to populate 12 deterministic records for{' '}
            <span className="mono">{domain}</span>.
          </div>
        ) : (
          <DataTable
            rows={revealedRows}
            selectedRowId={activeInspectRow?.id ?? null}
            onInspectRow={(row) => setInspectedRow(row)}
            caption={`Simulated recon inventory for ${domain}`}
          />
        )}
      </div>
    </div>
  );
}
