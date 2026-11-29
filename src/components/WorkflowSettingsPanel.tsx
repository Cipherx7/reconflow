import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CalendarClock, CheckCircle2, Plus, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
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
  const user = useReconStore((s) => s.user);
  const saveWorkflowSettings = useReconStore((s) => s.saveWorkflowSettings);
  const setToast = useReconStore((s) => s.setToast);

  const [name, setName] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [description, setDescription] = useState('');
  const [scopeInText, setScopeInText] = useState('');
  const [scopeOutText, setScopeOutText] = useState('');
  const [defaultRate, setDefaultRate] = useState(50);
  const [concurrencyPerServer, setConcurrencyPerServer] = useState(3);
  const [nodeTimeoutMin, setNodeTimeoutMin] = useState(30);
  const [runTimeoutMin, setRunTimeoutMin] = useState(240);
  const [schedule, setSchedule] = useState('manual');
  const [notifyOnNew, setNotifyOnNew] = useState(true);
  const [notifyChannels, setNotifyChannels] = useState<NotifyChannelConfig[]>([]);
  const [defaultServerId, setDefaultServerId] = useState<string>('');
  const [authorized, setAuthorized] = useState(false);
  const [authorizedAckAt, setAuthorizedAckAt] = useState<string | null>(null);
  const [authorizedAckBy, setAuthorizedAckBy] = useState<string | null>(null);
  const [testTarget, setTestTarget] = useState('');
  const hydratedWorkflowIdRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!workflow) return;
    if (hydratedWorkflowIdRef.current === workflow.id && dirtyRef.current) return;
    hydratedWorkflowIdRef.current = workflow.id;
    dirtyRef.current = false;
    const s = workflow.settings;
    setName(workflow.name);
    setTargetLabel(workflow.targetLabel ?? '');
    setDescription(workflow.description ?? '');
    setScopeInText((s?.scopeIn ?? workflow.scope.inScope).join('\n'));
    setScopeOutText((s?.scopeOut ?? workflow.scope.outOfScope).join('\n'));
    setDefaultRate(s?.defaultRate ?? 50);
    setConcurrencyPerServer(s?.concurrencyPerServer ?? 3);
    setNodeTimeoutMin(s?.nodeTimeoutMin ?? 30);
    setRunTimeoutMin(s?.runTimeoutMin ?? 240);
    setSchedule(s?.schedule ?? 'manual');
    setNotifyOnNew(s?.notifyOnNew ?? true);
    setNotifyChannels(s?.notifyChannels ?? []);
    setDefaultServerId(s?.defaultServerId ?? '');
    const isAuth = Boolean(workflow.scope.authorized && (s?.authorizedAckAt ?? workflow.scope.authorizedAt));
    setAuthorized(isAuth);
    setAuthorizedAckAt(s?.authorizedAckAt ?? workflow.scope.authorizedAt ?? null);
    setAuthorizedAckBy(s?.authorizedAckBy ?? workflow.scope.authorizedBy ?? null);
  }, [workflow]);

  const parsedIn = useMemo(
    () => scopeInText.split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean),
    [scopeInText],
  );
  const parsedOut = useMemo(
    () => scopeOutText.split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean),
    [scopeOutText],
  );

  const scopeTestResult = useMemo(() => {
    if (!testTarget.trim()) return null;
    const engine = new ScopeEngine({
      inScope: parsedIn,
      outOfScope: parsedOut,
      notes: '',
      authorized,
      authorizedAt: authorizedAckAt,
      authorizedBy: authorizedAckBy,
    });
    return engine.check(testTarget.trim());
  }, [testTarget, parsedIn, parsedOut, authorized, authorizedAckAt, authorizedAckBy]);

  const scheduleValidation = useMemo(() => validateScheduleExpression(schedule), [schedule]);
  const nextRunDate = useMemo(
    () => (scheduleValidation.valid && schedule !== 'manual' ? getNextCronDate(schedule, new Date()) : null),
    [schedule, scheduleValidation.valid],
  );

  // Automatic debounced cloud save (800ms) — zero Save buttons anywhere
  useEffect(() => {
    if (!workflow || !dirtyRef.current || !scheduleValidation.valid) return;
    const timer = window.setTimeout(() => {
      const settings: WorkflowSettings = {
        scopeIn: parsedIn,
        scopeOut: parsedOut,
        defaultRate,
        concurrencyPerServer,
        nodeTimeoutMin,
        runTimeoutMin,
        schedule: schedule.trim() || 'manual',
        notifyOnNew,
        notifyChannels,
        authorizedAckAt: authorized ? (authorizedAckAt ?? new Date().toISOString()) : null,
        authorizedAckBy: authorized ? (authorizedAckBy ?? user?.email ?? 'workspace-owner') : null,
        defaultServerId: defaultServerId || null,
      };
      void saveWorkflowSettings(
        workflow.id,
        {
          name: name.trim() || workflow.name,
          targetLabel: targetLabel.trim(),
          description,
          settings,
        },
        { silent: true },
      )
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
    parsedIn,
    parsedOut,
    defaultRate,
    concurrencyPerServer,
    nodeTimeoutMin,
    runTimeoutMin,
    schedule,
    scheduleValidation.valid,
    notifyOnNew,
    notifyChannels,
    authorized,
    authorizedAckAt,
    authorizedAckBy,
    defaultServerId,
    user?.email,
    saveWorkflowSettings,
    setToast,
  ]);

  if (!workflow) return null;

  const markDirty = () => {
    dirtyRef.current = true;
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

        {/* Identity & Default Server */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <h3 className="font-mono text-[11.5px] uppercase tracking-wider text-[var(--rf-mut)]">General</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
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
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Default server for new nodes
              <select
                value={defaultServerId}
                onChange={(e) => setDefaultServerId(e.target.value)}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 text-[13px] text-[var(--rf-fg)]"
              >
                <option value="">First available server</option>
                {servers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.host})
                  </option>
                ))}
              </select>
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
        </section>

        {/* Scope & Live Tester */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-mono text-[11.5px] uppercase tracking-wider text-[var(--rf-mut)]">
              Scope enforcement (out-of-scope always wins)
            </h3>
            <span className="font-mono text-[11px] text-[var(--rf-mut)]">
              {parsedIn.length} in-scope · {parsedOut.length} excluded
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block text-[12px] text-[var(--rf-mut)]">
              In-scope domains, wildcards, or CIDRs (one per line)
              <textarea
                rows={4}
                value={scopeInText}
                onChange={(e) => setScopeInText(e.target.value)}
                placeholder={'*.example.com\nexample.com\n93.184.216.0/24'}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 font-mono text-[12px] text-[var(--rf-fg)]"
              />
            </label>
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Out-of-scope exclusions (one per line)
              <textarea
                rows={4}
                value={scopeOutText}
                onChange={(e) => setScopeOutText(e.target.value)}
                placeholder={'admin.example.com\n*.internal.example.com'}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 font-mono text-[12px] text-[var(--rf-fg)]"
              />
            </label>
          </div>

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
                    {scopeTestResult.allowed ? 'IN SCOPE' : 'OUT OF SCOPE'} — {scopeTestResult.reason}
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
