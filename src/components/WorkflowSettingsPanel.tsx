import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CalendarClock, CheckCircle2, KeyRound, Pin, Plus, RefreshCw, Server, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { isServerRequiringNode } from '../shared/dag';
import { ScopeEngine } from '../shared/scope';
import {
  describeSchedule,
  getNextCronDate,
  SCHEDULE_PRESETS,
  validateScheduleExpression,
} from '../shared/cron';
import type { NotifyChannelConfig, WorkflowSettings } from '../shared/types';
import { useReconStore } from '../store/useReconStore';

export function WorkflowSettingsPanel() {
  const workflow = useReconStore((s) => s.workflow);
  const servers = useReconStore((s) => s.servers);
  const workflowVersions = useReconStore((s) => s.workflowVersions);
  const loadWorkflowVersions = useReconStore((s) => s.loadWorkflowVersions);
  const scheduleGrants = useReconStore((s) => s.scheduleGrants);
  const loadScheduleGrants = useReconStore((s) => s.loadScheduleGrants);
  const createScheduleGrant = useReconStore((s) => s.createScheduleGrant);
  const revokeScheduleGrant = useReconStore((s) => s.revokeScheduleGrant);
  const user = useReconStore((s) => s.user);
  const saveWorkflowSettings = useReconStore((s) => s.saveWorkflowSettings);
  const setView = useReconStore((s) => s.setView);
  const setToast = useReconStore((s) => s.setToast);

  const [name, setName] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [description, setDescription] = useState('');
  const [scopeOutText, setScopeOutText] = useState('');
  const [defaultServerId, setDefaultServerId] = useState<string | null>(null);
  const [defaultRate, setDefaultRate] = useState(50);
  const [concurrencyPerServer, setConcurrencyPerServer] = useState(3);
  const [nodeTimeoutMin, setNodeTimeoutMin] = useState(30);
  const [runTimeoutMin, setRunTimeoutMin] = useState(240);
  const [schedule, setSchedule] = useState('manual');
  const [schedulePinnedVersionId, setSchedulePinnedVersionId] = useState<string>('');
  const [grantServerId, setGrantServerId] = useState<string>('');
  const [grantBusy, setGrantBusy] = useState(false);
  const [passiveOnly, setPassiveOnly] = useState(false);
  const [notifyOnNew, setNotifyOnNew] = useState(true);
  const [notifyChannels, setNotifyChannels] = useState<NotifyChannelConfig[]>([]);
  const [authorized, setAuthorized] = useState(false);
  const [authorizedAckAt, setAuthorizedAckAt] = useState<string | null>(null);
  const [authorizedAckBy, setAuthorizedAckBy] = useState<string | null>(null);
  const [testTarget, setTestTarget] = useState('');
  const hydratedWorkflowIdRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!workflow) return;
    void loadWorkflowVersions(workflow.id);
    void loadScheduleGrants(workflow.id);
  }, [workflow?.id, loadWorkflowVersions, loadScheduleGrants]);

  useEffect(() => {
    if (!workflow) return;
    if (hydratedWorkflowIdRef.current === workflow.id && dirtyRef.current) return;
    hydratedWorkflowIdRef.current = workflow.id;
    dirtyRef.current = false;
    const s = workflow.settings;
    setName(workflow.name);
    setTargetLabel(workflow.targetLabel ?? '');
    setDescription(workflow.description ?? '');
    setScopeOutText((s?.scopeOut ?? workflow.scope.outOfScope).join('\n'));
    setDefaultServerId(s?.defaultServerId ?? null);
    setDefaultRate(s?.defaultRate ?? 50);
    setConcurrencyPerServer(s?.concurrencyPerServer ?? 3);
    setNodeTimeoutMin(s?.nodeTimeoutMin ?? 30);
    setRunTimeoutMin(s?.runTimeoutMin ?? 240);
    setSchedule(s?.schedule ?? 'manual');
    setSchedulePinnedVersionId(s?.schedulePinnedVersionId ?? '');
    setPassiveOnly(Boolean(s?.passiveOnly));
    setNotifyOnNew(s?.notifyOnNew ?? true);
    setNotifyChannels(s?.notifyChannels ?? []);
    const isAuth = Boolean(workflow.scope.authorized && (s?.authorizedAckAt ?? workflow.scope.authorizedAt));
    setAuthorized(isAuth);
    setAuthorizedAckAt(s?.authorizedAckAt ?? workflow.scope.authorizedAt ?? null);
    setAuthorizedAckBy(s?.authorizedAckBy ?? workflow.scope.authorizedBy ?? null);
  }, [workflow]);

  const parsedOut = useMemo(
    () => scopeOutText.split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean),
    [scopeOutText],
  );

  const scopeTestResult = useMemo(() => {
    if (!testTarget.trim()) return null;
    const engine = new ScopeEngine({
      inScope: [],
      outOfScope: parsedOut,
      notes: '',
      authorized,
      authorizedAt: authorizedAckAt,
      authorizedBy: authorizedAckBy,
    });
    return engine.check(testTarget.trim());
  }, [testTarget, parsedOut, authorized, authorizedAckAt, authorizedAckBy]);

  const scheduleValidation = useMemo(() => validateScheduleExpression(schedule), [schedule]);
  const nextRunDate = useMemo(
    () => (scheduleValidation.valid && schedule !== 'manual' ? getNextCronDate(schedule, new Date()) : null),
    [schedule, scheduleValidation.valid],
  );

  const buildSettingsPayload = (overrideDefaultServerId?: string | null) => {
    const resolvedDefaultServerId =
      overrideDefaultServerId !== undefined ? overrideDefaultServerId : (defaultServerId || null);
    const settings: WorkflowSettings = {
      scopeIn: [],
      scopeOut: parsedOut,
      defaultServerId: resolvedDefaultServerId,
      defaultRate,
      concurrencyPerServer,
      nodeTimeoutMin,
      runTimeoutMin,
      schedule: schedule.trim() || 'manual',
      schedulePinnedVersionId: schedulePinnedVersionId || null,
      passiveOnly,
      notifyOnNew,
      notifyChannels,
      authorizedAckAt: authorized ? (authorizedAckAt ?? new Date().toISOString()) : null,
      authorizedAckBy: authorized ? (authorizedAckBy ?? user?.email ?? 'workspace-owner') : null,
    };
    return {
      name: name.trim() || workflow?.name || 'Untitled workflow',
      targetLabel: targetLabel.trim(),
      description,
      settings,
    };
  };

  const pendingFlushRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!workflow || !scheduleValidation.valid) {
      pendingFlushRef.current = null;
      return;
    }
    const wfId = workflow.id;
    const payload = buildSettingsPayload();
    pendingFlushRef.current = () => {
      dirtyRef.current = false;
      void saveWorkflowSettings(wfId, payload, { silent: true }).catch(() => {});
    };

    if (!dirtyRef.current) return;
    const timer = window.setTimeout(() => {
      void saveWorkflowSettings(wfId, payload, { silent: true })
        .then(() => {
          dirtyRef.current = false;
        })
        .catch((err) => {
          setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Failed to autosave workflow settings' });
        });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [
    workflow,
    name,
    targetLabel,
    description,
    parsedOut,
    defaultServerId,
    defaultRate,
    concurrencyPerServer,
    nodeTimeoutMin,
    runTimeoutMin,
    schedule,
    schedulePinnedVersionId,
    passiveOnly,
    scheduleValidation.valid,
    notifyOnNew,
    notifyChannels,
    authorized,
    authorizedAckAt,
    authorizedAckBy,
    user?.email,
    saveWorkflowSettings,
    setToast,
  ]);

  // Flush any unsaved settings immediately when switching away from Settings tab
  useEffect(() => {
    return () => {
      if (dirtyRef.current && pendingFlushRef.current) {
        pendingFlushRef.current();
      }
    };
  }, []);

  const serverRequiringNodes = useMemo(
    () => (workflow?.nodes ?? []).filter((n) => isServerRequiringNode(n.data.type)),
    [workflow?.nodes],
  );
  const nodesUsingDefaultCount = useMemo(() => {
    if (!defaultServerId) return 0;
    return serverRequiringNodes.filter((n) => n.data.serverId === defaultServerId || !n.data.serverId).length;
  }, [serverRequiringNodes, defaultServerId]);
  const customOverrideCount = defaultServerId
    ? serverRequiringNodes.length - nodesUsingDefaultCount
    : 0;

  if (!workflow) return null;

  const markDirty = () => {
    dirtyRef.current = true;
  };

  const handleDefaultServerChange = (nextServerId: string | null, applyToAll = false) => {
    setDefaultServerId(nextServerId);
    if (!workflow || !scheduleValidation.valid) {
      markDirty();
      return;
    }
    dirtyRef.current = false;
    const payload = buildSettingsPayload(nextServerId);
    void saveWorkflowSettings(
      workflow.id,
      { ...payload, applyDefaultServerToAllNodes: applyToAll || Boolean(nextServerId) },
      { silent: true },
    )
      .then(() => {
        const srv = nextServerId ? servers.find((s) => s.id === nextServerId) : null;
        if (srv) {
          setToast({
            kind: 'ok',
            message: `Assigned "${srv.name}" to ${serverRequiringNodes.length} tool ${serverRequiringNodes.length === 1 ? 'node' : 'nodes'}.`,
          });
        } else {
          setToast({ kind: 'ok', message: 'Cleared default workflow server.' });
        }
      })
      .catch((err) => {
        setToast({
          kind: 'err',
          message: err instanceof Error ? err.message : 'Failed to update default server',
        });
      });
  };

  const handleToggleAuthorized = (checked: boolean) => {
    markDirty();
    setAuthorized(checked);
    if (checked) {
      setAuthorizedAckAt(new Date().toISOString());
      setAuthorizedAckBy(user?.email ?? 'workspace-owner');
    } else {
      setAuthorizedAckAt(null);
      setAuthorizedAckBy(null);
    }
  };

  const addChannel = () => {
    markDirty();
    setNotifyChannels([...notifyChannels, { type: 'slack', enabled: true, endpointUrl: '' }]);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--rf-bg)] p-6" data-testid="workflow-settings-panel">
      <div
        onInput={markDirty}
        onChange={markDirty}
        className="max-w-4xl mx-auto space-y-6 pb-10"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rf-line)] pb-4">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--rf-fg)]">Workflow settings</h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--rf-mut)]">
              Changes save automatically to cloud and are snapshotted into every run so in-flight jobs stay isolated.
            </p>
          </div>
          <span className="font-mono text-[11px] text-[var(--rf-mut)]">Autosaves on change</span>
        </div>

        {/* Authorization Guardrail */}
        <section
          className={`rounded-lg border p-4 space-y-2.5 ${
            authorized
              ? 'border-[var(--rf-ok)]/50 bg-[var(--rf-ok)]/5'
              : 'border-[var(--rf-warn)]/60 bg-[var(--rf-warn)]/8'
          }`}
        >
          <div className="flex items-start gap-3">
            {authorized ? (
              <ShieldCheck className="w-5 h-5 text-[var(--rf-ok)] shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <ShieldAlert className="w-5 h-5 text-[var(--rf-warn)] shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div className="flex-1 space-y-2">
              <div className="text-[13.5px] font-semibold text-[var(--rf-fg)]">
                Target authorization acknowledgement
              </div>
              <label className="flex items-start gap-2.5 cursor-pointer text-[13px] text-[var(--rf-fg)]">
                <input
                  type="checkbox"
                  checked={authorized}
                  onChange={(e) => handleToggleAuthorized(e.target.checked)}
                  data-testid="workflow-auth-checkbox"
                  className="mt-0.5 accent-[var(--rf-accent)]"
                />
                <span>
                  I am authorised to test these targets under an active bug bounty program or written VAPT scope.
                </span>
              </label>
              <div className="font-mono text-[11px] text-[var(--rf-mut)]">
                {authorized && authorizedAckAt
                  ? `Acknowledged by ${authorizedAckBy ?? 'operator'} at ${new Date(authorizedAckAt).toLocaleString()}`
                  : 'Runs (manual and scheduled) are blocked until this box is ticked and saved.'}
              </div>
            </div>
          </div>
        </section>

        {/* Identity & Execution Mode */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <h3 className="font-mono text-[11.5px] uppercase tracking-wider text-[var(--rf-mut)]">General</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Workflow name
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 text-[13px] text-[var(--rf-fg)]"
              />
            </label>
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Target label
              <input
                type="text"
                value={targetLabel}
                onChange={(e) => setTargetLabel(e.target.value)}
                placeholder="acme.example"
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
              />
            </label>
          </div>
          <label className="block text-[12px] text-[var(--rf-mut)]">
            Description / program notes
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 text-[13px] text-[var(--rf-fg)]"
            />
          </label>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 pt-2 border-t border-[var(--rf-line)]">
            <div className="space-y-1.5">
              <label className="block text-[12px] text-[var(--rf-mut)]">
                <span className="inline-flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5 text-[var(--rf-accent)]" aria-hidden="true" />
                  Default execution server (BYOS)
                </span>
                <select
                  value={defaultServerId ?? ''}
                  onChange={(e) => {
                    e.stopPropagation();
                    handleDefaultServerChange(e.target.value || null, true);
                  }}
                  data-testid="workflow-default-server-select"
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                >
                  <option value="">None (assign per node)</option>
                  {servers.map((srv) => (
                    <option key={srv.id} value={srv.id}>
                      {srv.name} ({srv.host})
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--rf-mut)]">
                {servers.length === 0 ? (
                  <span>
                    No servers connected yet.{' '}
                    <button
                      type="button"
                      onClick={() => setView('servers')}
                      className="text-[var(--rf-accent)] hover:underline font-medium"
                    >
                      Add a server
                    </button>
                  </span>
                ) : defaultServerId ? (
                  <>
                    <span>
                      {customOverrideCount > 0
                        ? `${nodesUsingDefaultCount} of ${serverRequiringNodes.length} tool nodes use this server (${customOverrideCount} custom).`
                        : `Applied to all ${serverRequiringNodes.length} tool ${serverRequiringNodes.length === 1 ? 'node' : 'nodes'} in this workflow.`}
                    </span>
                    {customOverrideCount > 0 && (
                      <button
                        type="button"
                        onClick={() => handleDefaultServerChange(defaultServerId, true)}
                        data-testid="workflow-apply-default-server-all-btn"
                        className="font-mono text-[11px] text-[var(--rf-accent)] hover:underline"
                      >
                        Apply to all {serverRequiringNodes.length} nodes
                      </button>
                    )}
                  </>
                ) : (
                  <span>Selecting a server assigns it to all CLI tool nodes in this workflow.</span>
                )}
              </div>
            </div>

            <div className="flex items-start pt-5">
              <label className="flex items-start gap-2.5 cursor-pointer text-[12.5px] text-[var(--rf-fg)]">
                <input
                  type="checkbox"
                  checked={passiveOnly}
                  onChange={(e) => {
                    markDirty();
                    setPassiveOnly(e.target.checked);
                  }}
                  data-testid="workflow-passive-only-checkbox"
                  className="mt-0.5 accent-[var(--rf-accent)]"
                />
                <span>
                  <strong className="font-medium">Passive-only runs</strong>
                  <span className="block text-[11.5px] text-[var(--rf-mut)] mt-0.5">
                    When enabled, only passive and local nodes run; active and third-party probing nodes are skipped and logged.
                  </span>
                </span>
              </label>
            </div>
          </div>
        </section>

        {/* Out-of-Scope Enforcement & Live Tester */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-mono text-[11.5px] uppercase tracking-wider text-[var(--rf-mut)]">
                Out-of-scope enforcement
              </h3>
              <p className="mt-0.5 text-[12px] text-[var(--rf-mut)]">
                Targets are allowed by default unless they match an exclusion rule below. Matching hosts, wildcards, and CIDRs are dropped before execution and output collection.
              </p>
            </div>
            <span className="font-mono text-[11px] text-[var(--rf-mut)] shrink-0">
              {parsedOut.length} excluded
            </span>
          </div>
          <label className="block text-[12px] text-[var(--rf-mut)]">
            Out-of-scope exclusions (domains, wildcards, or CIDRs — one per line)
            <textarea
              rows={4}
              value={scopeOutText}
              onChange={(e) => setScopeOutText(e.target.value)}
              data-testid="workflow-scope-out-textarea"
              placeholder={'admin.example.com\n*.internal.example.com\n10.0.0.0/8'}
              className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 font-mono text-[12px] text-[var(--rf-fg)]"
            />
          </label>

          {/* Live Host Tester */}
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3.5 space-y-2">
            <div className="text-[12px] font-medium text-[var(--rf-fg)]">Live scope tester</div>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={testTarget}
                onChange={(e) => setTestTarget(e.target.value)}
                placeholder="Test a domain, URL, IP, or IDN (e.g. https://admin.example.com:8443/login)"
                data-testid="scope-tester-input"
                className="flex-1 min-w-[240px] rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-3 py-1.5 font-mono text-[12px] text-[var(--rf-fg)]"
              />
              {scopeTestResult && (
                <div
                  data-testid="scope-tester-result"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border font-mono text-[11.5px] ${
                    scopeTestResult.allowed
                      ? 'border-[var(--rf-ok)]/60 text-[var(--rf-ok)] bg-[var(--rf-ok)]/10'
                      : 'border-[var(--rf-bad)]/60 text-[var(--rf-bad)] bg-[var(--rf-bad)]/10'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {scopeTestResult.allowed ? 'ALLOWED' : 'OUT OF SCOPE'} — {scopeTestResult.reason}
                  </span>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Rate Limits & Timeouts */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <h3 className="font-mono text-[11.5px] uppercase tracking-wider text-[var(--rf-mut)]">
            Limits &amp; timeouts
          </h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Default rate (req/s)
              <input
                type="number"
                min={1}
                max={500}
                value={defaultRate}
                onChange={(e) => setDefaultRate(Number(e.target.value) || 50)}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
              />
            </label>
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Concurrency / server
              <input
                type="number"
                min={1}
                max={16}
                value={concurrencyPerServer}
                onChange={(e) => setConcurrencyPerServer(Number(e.target.value) || 3)}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
              />
            </label>
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Node timeout (min)
              <input
                type="number"
                min={1}
                max={720}
                value={nodeTimeoutMin}
                onChange={(e) => setNodeTimeoutMin(Number(e.target.value) || 30)}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
              />
            </label>
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Run timeout (min)
              <input
                type="number"
                min={5}
                max={2880}
                value={runTimeoutMin}
                onChange={(e) => setRunTimeoutMin(Number(e.target.value) || 240)}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
              />
            </label>
          </div>
        </section>

        {/* Schedule */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <div className="flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-[var(--rf-mut)]" aria-hidden="true" />
            <h3 className="font-mono text-[11.5px] uppercase tracking-wider text-[var(--rf-mut)]">Schedule</h3>
          </div>
          <div className="flex flex-wrap gap-2">
            {SCHEDULE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  markDirty();
                  setSchedule(preset.cron);
                }}
                className={`px-3 py-1 rounded-md border text-[12px] transition-colors ${
                  schedule === preset.cron
                    ? 'border-[var(--rf-accent)] bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                    : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Schedule expression (<code className="font-mono">manual</code> or 5-field cron)
              <input
                type="text"
                value={schedule}
                onChange={(e) => setSchedule(e.target.value)}
                placeholder="0 2 * * *"
                data-testid="schedule-cron-input"
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
              />
            </label>
            <div className="pt-4 font-mono text-[11.5px]" data-testid="schedule-next-preview">
              {!scheduleValidation.valid ? (
                <span className="text-[var(--rf-bad)]">{scheduleValidation.error}</span>
              ) : schedule === 'manual' ? (
                <span className="text-[var(--rf-mut)]">Runs manually on demand.</span>
              ) : (
                <span className="text-[var(--rf-ok)]">
                  {describeSchedule(schedule)} · Next run: {nextRunDate ? nextRunDate.toLocaleString() : '—'}
                </span>
              )}
            </div>
          </div>

          {schedule !== 'manual' && (
            <>
              <div className="pt-2 border-t border-[var(--rf-line)] grid grid-cols-1 md:grid-cols-2 gap-3 items-end">
                <label className="block text-[12px] text-[var(--rf-mut)]">
                  Version to run on schedule
                  <select
                    value={schedulePinnedVersionId}
                    onChange={(e) => {
                      markDirty();
                      setSchedulePinnedVersionId(e.target.value);
                    }}
                    data-testid="schedule-pin-select"
                    className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 text-[12.5px] text-[var(--rf-fg)]"
                  >
                    <option value="">Latest draft (snapshot on change)</option>
                    {workflowVersions.map((v) => (
                      <option key={v.id} value={v.id}>
                        Pin to v{v.number}
                        {v.label ? ` — ${v.label}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="text-[11.5px] text-[var(--rf-mut)] flex items-center gap-1.5 pb-1.5">
                  {schedulePinnedVersionId ? (
                    <>
                      <Pin className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
                      <span>Pinned: draft edits will not change scheduled runs until unpinned.</span>
                    </>
                  ) : (
                    <span>Each scheduled run snapshots the current draft (or reuses the latest version if unchanged).</span>
                  )}
                </div>
              </div>

              {/* Signed Schedule Grants for unattended agent execution */}
              <div
                className="pt-3 border-t border-[var(--rf-line)] space-y-3"
                data-testid="schedule-grants-section"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-3.5 h-3.5 text-[var(--rf-accent)]" aria-hidden="true" />
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-fg)]">
                      Signed Schedule Grants (Agent Unattended Runs)
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-[var(--rf-mut)]">
                    30-day ECDSA P-256 browser signature
                  </span>
                </div>
                <p className="text-[12px] text-[var(--rf-mut)]">
                  Because the relay never holds your browser signing key, scheduled runs on Agent servers require a
                  time-limited Schedule Grant signed by your browser. Agents verify the workflow hash, allowed tools,
                  and expiry locally before running.
                </p>

                {(() => {
                  const agentServers = servers.filter((s) => s.connectionType === 'agent');
                  const effectiveServerId = grantServerId || agentServers[0]?.id || '';
                  const wfGrants = scheduleGrants[workflow.id] ?? [];
                  const expiringSoon = wfGrants.filter((g) => !g.revokedAt && !g.revoked && g.daysRemaining <= 7);

                  const handleIssueGrant = async (targetServerId: string) => {
                    if (!targetServerId) return;
                    setGrantBusy(true);
                    try {
                      await createScheduleGrant(workflow.id, targetServerId, schedule, { daysValid: 30, maxRuns: 500 });
                    } catch (err) {
                      setToast({
                        kind: 'err',
                        message: err instanceof Error ? err.message : 'Failed to sign Schedule Grant',
                      });
                    } finally {
                      setGrantBusy(false);
                    }
                  };

                  return (
                    <div className="space-y-3">
                      {expiringSoon.length > 0 && (
                        <div
                          className="rounded-md border border-[var(--rf-warn)]/60 bg-[var(--rf-warn)]/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]"
                          data-testid="schedule-grant-expiry-banner"
                        >
                          <span className="text-[var(--rf-fg)]">
                            {expiringSoon[0].expired
                              ? 'A Schedule Grant has expired — scheduled agent runs are paused until renewed.'
                              : `Schedule Grant expires in ${expiringSoon[0].daysRemaining} day(s) — renew to keep scheduled runs active.`}
                          </span>
                          <button
                            type="button"
                            disabled={grantBusy}
                            onClick={() => void handleIssueGrant(expiringSoon[0].serverId)}
                            className="inline-flex items-center gap-1.5 rounded border border-[var(--rf-warn)]/70 bg-[var(--rf-panel)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                          >
                            <RefreshCw className="w-3 h-3" aria-hidden="true" />
                            Renew (30d)
                          </button>
                        </div>
                      )}

                      {agentServers.length === 0 ? (
                        <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5 text-[12px] text-[var(--rf-mut)]">
                          No Agent servers enrolled yet. Add an Agent server from the Servers tab to sign a Schedule Grant.
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-end gap-2.5">
                          <label className="block flex-1 min-w-[200px] text-[12px] text-[var(--rf-mut)]">
                            Target Agent server
                            <select
                              value={effectiveServerId}
                              onChange={(e) => {
                                e.stopPropagation();
                                setGrantServerId(e.target.value);
                              }}
                              data-testid="schedule-grant-server-select"
                              className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 text-[12.5px] text-[var(--rf-fg)]"
                            >
                              {agentServers.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name} (agent@{s.host})
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            type="button"
                            disabled={grantBusy || !effectiveServerId || !scheduleValidation.valid}
                            onClick={() => void handleIssueGrant(effectiveServerId)}
                            data-testid="approve-schedule-grant-btn"
                            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--rf-accent)] bg-[var(--rf-accent)]/15 px-3 py-1.5 text-[12px] font-medium text-[var(--rf-fg)] hover:bg-[var(--rf-accent)]/25 disabled:opacity-50"
                          >
                            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                            {grantBusy ? 'Signing…' : 'Sign 30-day Schedule Grant'}
                          </button>
                        </div>
                      )}

                      {wfGrants.length > 0 && (
                        <div className="space-y-1.5">
                          {wfGrants.map((g) => {
                            const srv = servers.find((s) => s.id === g.serverId);
                            const isRevoked = Boolean(g.revokedAt || g.revoked);
                            const statusLabel = isRevoked
                              ? 'REVOKED'
                              : g.expired
                                ? 'EXPIRED'
                                : `${g.daysRemaining}d left`;
                            const statusColor = isRevoked || g.expired
                              ? 'text-[var(--rf-bad)] border-[var(--rf-bad)]/40'
                              : g.daysRemaining <= 7
                                ? 'text-[var(--rf-warn)] border-[var(--rf-warn)]/40'
                                : 'text-[var(--rf-ok)] border-[var(--rf-ok)]/40';
                            return (
                              <div
                                key={g.grantId}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 text-[12px]"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex items-center gap-2">
                                    <span className="font-medium text-[var(--rf-fg)]">
                                      {srv ? srv.name : g.serverId}
                                    </span>
                                    <span className={`font-mono text-[10.5px] px-1.5 py-0.5 rounded border ${statusColor}`}>
                                      {statusLabel}
                                    </span>
                                  </div>
                                  <div className="font-mono text-[11px] text-[var(--rf-mut)] truncate">
                                    cron: {g.cron} · tools: {(g.allowedTools ?? []).join(', ') || 'allowlisted'} · runs: {g.runsUsed}/{g.maxRuns} · expires {new Date(g.expiresAt).toLocaleDateString()}
                                  </div>
                                </div>
                                {!isRevoked && (
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={grantBusy}
                                      onClick={() => void handleIssueGrant(g.serverId)}
                                      className="rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2 py-1 text-[11px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                                    >
                                      Renew
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void revokeScheduleGrant(g.grantId, workflow.id)}
                                      className="rounded border border-[var(--rf-bad)]/40 px-2 py-1 text-[11px] text-[var(--rf-bad)] hover:bg-[var(--rf-bad)]/10"
                                    >
                                      Revoke
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </>
          )}
        </section>

        {/* Notifications */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[var(--rf-mut)]" aria-hidden="true" />
              <h3 className="font-mono text-[11.5px] uppercase tracking-wider text-[var(--rf-mut)]">
                Notifications
              </h3>
            </div>
            <button
              type="button"
              onClick={addChannel}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Add channel
            </button>
          </div>
          <label className="flex items-center gap-2 text-[12.5px] text-[var(--rf-fg)] cursor-pointer">
            <input
              type="checkbox"
              checked={notifyOnNew}
              onChange={(e) => setNotifyOnNew(e.target.checked)}
              className="accent-[var(--rf-accent)]"
            />
            <span>Notify only on newly discovered assets &amp; findings (diff against previous completed run)</span>
          </label>

          {notifyChannels.length > 0 && (
            <div className="space-y-2">
              {notifyChannels.map((ch, idx) => (
                <div key={idx} className="flex flex-wrap items-center gap-2">
                  <select
                    value={ch.type}
                    onChange={(e) =>
                      setNotifyChannels(
                        notifyChannels.map((c, i) =>
                          i === idx ? { ...c, type: e.target.value as NotifyChannelConfig['type'] } : c,
                        ),
                      )
                    }
                    className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12px] text-[var(--rf-fg)]"
                  >
                    <option value="slack">Slack</option>
                    <option value="discord">Discord</option>
                    <option value="telegram">Telegram</option>
                    <option value="webhook">Webhook</option>
                  </select>
                  <input
                    type="url"
                    value={ch.endpointUrl}
                    onChange={(e) =>
                      setNotifyChannels(
                        notifyChannels.map((c, i) => (i === idx ? { ...c, endpointUrl: e.target.value } : c)),
                      )
                    }
                    placeholder="https://hooks.slack.com/services/..."
                    className="flex-1 min-w-[220px] rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12px] text-[var(--rf-fg)]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      markDirty();
                      setNotifyChannels(notifyChannels.filter((_, i) => i !== idx));
                    }}
                    aria-label="Remove notification channel"
                    className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-bad)]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
