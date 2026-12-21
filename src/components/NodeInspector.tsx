import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  FastForward,
  FileJson,
  HelpCircle,
  KeyRound,
  Loader2,
  MessageSquarePlus,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Terminal,
  Trash2,
} from 'lucide-react';
import { getNodeManifest } from '../../packages/nodes/registry';
import { effectiveRisk } from '../../packages/nodes/risk';
import { checkOptionSupport } from '../../packages/nodes/versionProbe';
import type { ManifestOption, OptionGroup } from '../../packages/nodes/schema';
import { apiUrl } from '../client/apiBase';
import { hashJsCode, TOOL_FIXED_JSON_DOCS } from '../shared/envelope';
import { getGeneratedRecipe } from '../shared/generatedRecipes';
import { getNodePlugin } from '../shared/nodes';
import { renderCommandPreview } from '../shared/safeCommand';
import { isVersionBelowMin } from '../shared/semver';
import type { ReconItem, ReconNodePlugin } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { NodeDocsModal } from './NodeDocsModal';
import { RiskBadge } from './RiskBadge';
import { ToolInstallDrawer } from './ToolInstallDrawer';

const GROUP_META: Array<{ id: OptionGroup; label: string }> = [
  { id: 'Basic', label: 'Basic' },
  { id: 'Performance', label: 'Performance' },
  { id: 'Advanced', label: 'Advanced' },
];

const NUCLEI_UNLOCK_PHRASE = 'I CONFIRM AUTHORIZED TESTING';

export function NodeInspector({ headerAction }: { headerAction?: ReactNode }) {
  const workflow = useReconStore((s) => s.workflow);
  const selectedNodeId = useReconStore((s) => s.selectedNodeId);
  const servers = useReconStore((s) => s.servers);
  const workspaceApiKeyMeta = useReconStore((s) => s.workspaceApiKeyMeta);
  const updateNodeConfig = useReconStore((s) => s.updateNodeConfig);
  const resetNodeConfig = useReconStore((s) => s.resetNodeConfig);
  const updateNodeServer = useReconStore((s) => s.updateNodeServer);
  const updateNodeLabel = useReconStore((s) => s.updateNodeLabel);
  const deleteNode = useReconStore((s) => s.deleteNode);
  const setView = useReconStore((s) => s.setView);
  const setToast = useReconStore((s) => s.setToast);
  const runWorkflow = useReconStore((s) => s.runWorkflow);
  const startingRun = useReconStore((s) => s.startingRun);
  const fetchToolHelp = useReconStore((s) => s.fetchToolHelp);
  const setJsEditorNodeId = useReconStore((s) => s.setJsEditorNodeId);
  const workspaceId = useReconStore((s) => s.workspaceId);
  const authVerifier = useReconStore((s) => s.authVerifier);

  const [docsModalPlugin, setDocsModalPlugin] = useState<ReconNodePlugin | null>(null);
  const [jsonSchemaExpanded, setJsonSchemaExpanded] = useState(false);
  const [toolHelpOutput, setToolHelpOutput] = useState<string | null>(null);
  const [toolHelpLoading, setToolHelpLoading] = useState(false);
  const [toolHelpError, setToolHelpError] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<OptionGroup, boolean>>({
    Basic: true,
    Performance: false,
    Advanced: false,
  });
  const [nucleiConfirmOpen, setNucleiConfirmOpen] = useState(false);
  const [nucleiConfirmInput, setNucleiConfirmInput] = useState('');
  const [webhookMeta, setWebhookMeta] = useState<{
    webhookPath: string;
    telegramWebhookPath: string;
    secretMasked: string;
    oneTimeSecret?: string;
    rotatedAt: string;
    logs: Array<{ id: string; receivedAt: string; statusCode: number; accepted: boolean; reason: string; runId: string | null }>;
  } | null>(null);
  const [webhookLoading, setWebhookLoading] = useState(false);
  const [installDrawerAction, setInstallDrawerAction] = useState<'install' | 'update' | null>(null);

  const node = useMemo(
    () => workflow?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [workflow, selectedNodeId],
  );
  const plugin = node ? getNodePlugin(node.data.type) : undefined;
  const manifest = node ? getNodeManifest(node.data.type) : undefined;
  const riskEval = useMemo(
    () => (manifest && node ? effectiveRisk(manifest, node.data.config ?? {}) : null),
    [manifest, node],
  );

  useEffect(() => {
    setToolHelpOutput(null);
    setToolHelpError(null);
    setJsonSchemaExpanded(false);
    setDocsModalPlugin(null);
    setOpenGroups({ Basic: true, Performance: false, Advanced: false });
    setNucleiConfirmOpen(false);
    setNucleiConfirmInput('');
    setWebhookMeta(null);
  }, [selectedNodeId]);

  useEffect(() => {
    if (!workflow || !node || (node.data.type !== 'trigger_webhook' && node.data.type !== 'trigger_telegram')) {
      return;
    }
    let cancelled = false;
    setWebhookLoading(true);
    const headers: Record<string, string> = {};
    if (workspaceId) headers['X-ReconFlow-Workspace'] = workspaceId;
    if (authVerifier) headers['X-ReconFlow-Auth'] = authVerifier;
    fetch(apiUrl(`/api/workflows/${encodeURIComponent(workflow.id)}/webhook`), { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setWebhookMeta({
            webhookPath: data.webhookPath,
            telegramWebhookPath: data.telegramWebhookPath,
            secretMasked: data.secretMasked,
            oneTimeSecret: data.newlyCreatedSecret,
            rotatedAt: data.rotatedAt,
            logs: data.logs ?? [],
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setWebhookLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workflow?.id, node?.id, node?.data.type, workspaceId, authVerifier]);

  const workflowDefaultServer = workflow?.settings?.defaultServerId
    ? servers.find((s) => s.id === workflow.settings?.defaultServerId) ?? null
    : null;
  const effectiveServerId = node?.data.serverId || workflow?.settings?.defaultServerId || null;
  const boundServer = effectiveServerId ? servers.find((s) => s.id === effectiveServerId) ?? null : null;
  const isUsingWorkflowDefaultServer = Boolean(!node?.data.serverId && workflowDefaultServer);
  const toolBinary = plugin?.tool?.binary;
  const toolInfo = boundServer && toolBinary ? boundServer.tools[toolBinary] : undefined;

  const commandPreview = useMemo(() => {
    if (!node || !plugin) return '';
    if (!plugin.buildCommand) {
      if (manifest?.executionKind === 'builtin-http') {
        return `# Built-in HTTPS node (${plugin.type}) — executes directly without shell or external binary`;
      }
      return `# ${plugin.category.toLowerCase()} node (${plugin.type}) — runs locally in workflow engine`;
    }
    try {
      const parsed = plugin.configSchema.safeParse(node.data.config);
      if (!parsed.success) {
        return `# Config invalid: ${parsed.error.issues[0]?.message ?? 'check fields'}`;
      }
      const targetNode = workflow?.nodes.find((n) => n.data.type === 'target');
      const firstDomain =
        String(targetNode?.data.config.targets ?? 'example.com')
          .split(/[\n,;]+/)[0]
          ?.trim()
          .replace(/^\*\./, '') || 'example.com';

      const sampleInput: ReconItem[] = [
        {
          key: `domain:${firstDomain}`,
          kind: 'domain',
          value: firstDomain,
          rootDomain: firstDomain,
          source: 'target',
          sources: ['target'],
          firstSeen: new Date().toISOString(),
        },
        {
          key: `url:https://${firstDomain}`,
          kind: 'url',
          value: `https://${firstDomain}/app.js?id=1`,
          rootDomain: firstDomain,
          source: 'httpx',
          sources: ['httpx'],
          firstSeen: new Date().toISOString(),
        },
      ];
      const cmd = plugin.buildCommand(parsed.data, sampleInput, {
        detectedVersion: toolInfo?.version ?? null,
        supportedFlags: toolInfo?.supportedFlags ? new Set(toolInfo.supportedFlags) : undefined,
      });
      return renderCommandPreview(cmd);
    } catch (err) {
      return `# ${err instanceof Error ? err.message : 'Unable to build command preview'}`;
    }
  }, [node, plugin, manifest, workflow, toolInfo]);

  const optionsByGroup = useMemo(() => {
    const map: Record<OptionGroup, ManifestOption[]> = {
      Basic: [],
      Performance: [],
      Advanced: [],
    };
    const opts = manifest?.options ?? [];
    for (const opt of opts) {
      const bucket = map[opt.group] ?? map.Advanced;
      bucket.push(opt);
    }
    return map;
  }, [manifest]);

  if (!node || !plugin) {
    return (
      <aside className="w-full h-full border-l border-[var(--rf-line)] bg-[var(--rf-panel)] p-3.5 overflow-y-auto" aria-label="Node inspector">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[14px] font-semibold text-[var(--rf-fg)]">Inspector</h2>
          {headerAction}
        </div>
        <p className="mt-1.5 text-[12.5px] text-[var(--rf-mut)] leading-relaxed">
          Select a node on the canvas to configure its parameters, open its manual, bind a server credential, or preview its redacted SafeCommand.
        </p>
        <div className="mt-5 pt-4 border-t border-[var(--rf-line)] space-y-2 text-[12px] text-[var(--rf-mut)]">
          <div className="font-mono text-[11px] uppercase tracking-wider">Shortcuts</div>
          <div className="flex justify-between"><span>Run workflow</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+Enter</kbd></div>
          <div className="flex justify-between"><span>Command palette</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+K</kbd></div>
          <div className="flex justify-between"><span>Undo / Redo</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+Z</kbd></div>
          <div className="flex justify-between"><span>Copy / Paste node</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+C/V</kbd></div>
          <div className="flex justify-between"><span>Delete selected</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Del</kbd></div>
        </div>
      </aside>
    );
  }

  const renderManLink = (p: ReconNodePlugin) =>
    p.docs.isExternal ? (
      <a
        href={p.docs.man}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="node-man-link"
        title={`Open official ${p.label} documentation`}
        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[10.5px] text-[var(--rf-accent)] hover:border-[var(--rf-accent)] shrink-0"
      >
        <span>man</span>
        <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
      </a>
    ) : (
      <button
        type="button"
        onClick={() => setDocsModalPlugin(p)}
        data-testid="node-man-link"
        title={`Open ${p.label} documentation`}
        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[10.5px] text-[var(--rf-accent)] hover:border-[var(--rf-accent)] shrink-0"
      >
        <span>man</span>
      </button>
    );

  // ---- Compact Inspector for JavaScript Node ----
  if (plugin.type === 'javascript') {
    const code = String(node.data.config.code ?? '');
    const storedState = (node.data.config.validationState as 'valid' | 'invalid' | 'not_run' | undefined) ?? 'not_run';
    const storedHash = typeof node.data.config.validatedCodeHash === 'string' ? node.data.config.validatedCodeHash : '';
    const isStale = storedState === 'valid' && storedHash !== hashJsCode(code);
    const effectiveState: 'valid' | 'invalid' | 'not_run' = isStale ? 'not_run' : storedState;
    const summaryText = plugin.summarizeConfig(node.data.config);

    return (
      <>
        <aside
          className="w-full h-full border-l border-[var(--rf-line)] bg-[var(--rf-panel)] p-3.5 overflow-y-auto flex flex-col gap-3.5"
          aria-label="Node inspector"
          data-testid="js-compact-inspector"
        >
          <div>
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)] truncate">
                  {plugin.paletteCategory ?? plugin.category} · {plugin.type}
                </span>
                {riskEval && <RiskBadge result={riskEval} showLabel />}
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => deleteNode(node.id)}
                  title={`Delete ${node.data.label}`}
                  aria-label={`Delete ${node.data.label}`}
                  className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-bad)] hover:bg-[var(--rf-panel2)] transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
                {headerAction}
              </div>
            </div>

            <div className="mt-1.5 flex items-center gap-2">
              <input
                type="text"
                aria-label="Node label"
                value={node.data.label}
                onChange={(e) => updateNodeLabel(node.id, e.target.value)}
                className="flex-1 min-w-0 bg-transparent font-mono text-[15px] font-semibold text-[var(--rf-fg)] border-b border-transparent hover:border-[var(--rf-line)] focus:border-[var(--rf-accent)] focus:outline-none pb-0.5"
              />
              {renderManLink(plugin)}
            </div>

            <p className="mt-1.5 text-[12px] text-[var(--rf-mut)] truncate" title={summaryText}>
              {summaryText}
            </p>
          </div>

          {/* Validation Status Badge */}
          <div
            data-testid="js-compact-status-badge"
            className={`rounded-md border px-3 py-2 flex items-center gap-2 text-[12px] font-medium ${
              effectiveState === 'valid'
                ? 'border-[var(--rf-ok)]/50 bg-[var(--rf-ok)]/10 text-[var(--rf-ok)]'
                : effectiveState === 'invalid'
                  ? 'border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/10 text-[var(--rf-bad)]'
                  : 'border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)]'
            }`}
          >
            {effectiveState === 'valid' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {effectiveState === 'valid'
                ? 'Valid JSON output'
                : effectiveState === 'invalid'
                  ? 'Invalid'
                  : 'Not run yet'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setJsEditorNodeId(node.id)}
            data-testid="open-js-editor-btn"
            className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[13px] font-medium hover:brightness-105 transition-all"
          >
            <Code2 className="w-4 h-4" aria-hidden="true" />
            Open editor
          </button>
          <p className="text-[11px] text-[var(--rf-mut)] text-center">
            Opens in a floating window over the canvas (or double-click the node).
          </p>
        </aside>

        <NodeDocsModal plugin={docsModalPlugin} onClose={() => setDocsModalPlugin(null)} />
      </>
    );
  }

  // ---- Manifest-Driven Standard Node Inspector ----
  const configValidation = plugin.configSchema.safeParse(node.data.config);
  const manifestOutputDoc = manifest?.outputSchema;
  const legacyFixedDoc = toolBinary ? TOOL_FIXED_JSON_DOCS[plugin.type] : undefined;
  const fixedJsonDoc = manifestOutputDoc
    ? {
        schemaSummary: manifestOutputDoc.summary,
        fields: manifestOutputDoc.fields,
        example: manifestOutputDoc.sample,
      }
    : legacyFixedDoc;

  const apiKeyReqs = manifest?.requiredApiKeys ?? [];
  const configuredKeySet = new Set(workspaceApiKeyMeta.map((m) => m.id));

  const handleShowToolHelp = async () => {
    if (!toolBinary) return;
    if (!boundServer) {
      setToolHelpError('Choose an execution server above to inspect --help from the remote binary.');
      return;
    }
    setToolHelpLoading(true);
    setToolHelpError(null);
    try {
      const res = await fetchToolHelp(boundServer.id, toolBinary);
      setToolHelpOutput(res.output);
    } catch (err) {
      setToolHelpError(err instanceof Error ? err.message : 'Unable to fetch --help output over SSH');
    } finally {
      setToolHelpLoading(false);
    }
  };

  const renderManifestOption = (opt: ManifestOption) => {
    const val = node.data.config[opt.key];
    const support = checkOptionSupport(opt, {
      version: toolInfo?.version ?? null,
      supportedFlags: toolInfo?.supportedFlags,
    });
    const isDisabled = !support.supported;
    const disabledTitle = support.reason;

    // Special safety gate: Nuclei safeMode toggle requires typed phrase to disable
    if (plugin.type === 'nuclei' && opt.key === 'safeMode') {
      const isSafeOn = val !== false;
      return (
        <div key={opt.key} className="space-y-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5">
          <label className="flex items-start gap-2 text-[12px] text-[var(--rf-fg)] cursor-pointer">
            <input
              type="checkbox"
              checked={isSafeOn}
              onChange={(e) => {
                if (e.target.checked) {
                  setNucleiConfirmOpen(false);
                  setNucleiConfirmInput('');
                  updateNodeConfig(node.id, { safeMode: true, confirmUnsafeNuclei: false });
                } else {
                  setNucleiConfirmOpen(true);
                }
              }}
              data-testid="nuclei-safemode-checkbox"
              className="mt-0.5 rounded border-[var(--rf-line)] accent-[var(--rf-accent)]"
            />
            <span className="min-w-0 flex-1 leading-snug break-words">
              <strong className="font-semibold">{opt.label}</strong>
              {opt.helpText && <span className="block text-[10.5px] text-[var(--rf-mut)] mt-0.5 break-words">{opt.helpText}</span>}
            </span>
          </label>
          {nucleiConfirmOpen && isSafeOn && (
            <div className="pt-2 border-t border-[var(--rf-warn)]/40 space-y-1.5">
              <div className="text-[11px] text-[var(--rf-warn)] leading-snug">
                Disabling Safe mode relaxes tag exclusions (DoS/intrusive/exploit remain blocked by policy). Type{' '}
                <code className="font-mono text-[10.5px]">{NUCLEI_UNLOCK_PHRASE}</code> to confirm:
              </div>
              <input
                type="text"
                value={nucleiConfirmInput}
                onChange={(e) => setNucleiConfirmInput(e.target.value)}
                placeholder={NUCLEI_UNLOCK_PHRASE}
                className="w-full rounded border border-[var(--rf-warn)]/60 bg-[var(--rf-panel)] px-2 py-1 font-mono text-[11px] text-[var(--rf-fg)]"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={nucleiConfirmInput.trim() !== NUCLEI_UNLOCK_PHRASE}
                  onClick={() => {
                    updateNodeConfig(node.id, { safeMode: false, confirmUnsafeNuclei: true });
                    setNucleiConfirmOpen(false);
                    setNucleiConfirmInput('');
                  }}
                  className="px-2 py-1 rounded bg-[var(--rf-warn)] text-[#0a0f14] text-[11px] font-semibold disabled:opacity-40"
                >
                  Disable Safe mode
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNucleiConfirmOpen(false);
                    setNucleiConfirmInput('');
                  }}
                  className="px-2 py-1 rounded border border-[var(--rf-line)] text-[11px] text-[var(--rf-mut)]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      );
    }

    if (opt.type === 'bool') {
      return (
        <div key={opt.key} title={disabledTitle} className={isDisabled ? 'opacity-50' : ''}>
          <label className="flex items-start gap-2 text-[12px] text-[var(--rf-fg)] cursor-pointer">
            <input
              type="checkbox"
              disabled={isDisabled}
              checked={Boolean(val ?? opt.default)}
              onChange={(e) => updateNodeConfig(node.id, { [opt.key]: e.target.checked })}
              className="mt-0.5 rounded border-[var(--rf-line)] accent-[var(--rf-accent)]"
            />
            <span className="min-w-0 flex-1 leading-snug break-words">
              <span>{opt.label}</span>
              {opt.flag && <span className="ml-1 font-mono text-[10px] text-[var(--rf-mut)]">{opt.flag}</span>}
              {isDisabled && disabledTitle && (
                <span className="block text-[10px] text-[var(--rf-warn)] break-words">{disabledTitle}</span>
              )}
              {opt.helpText && !isDisabled && (
                <span className="block text-[10.5px] text-[var(--rf-mut)] font-normal break-words">{opt.helpText}</span>
              )}
            </span>
          </label>
        </div>
      );
    }

    if (opt.type === 'enum') {
      return (
        <label
          key={opt.key}
          title={disabledTitle}
          className={`block text-[11.5px] font-medium text-[var(--rf-mut)] ${isDisabled ? 'opacity-50' : ''}`}
        >
          <span className="flex items-center justify-between gap-1">
            <span>{opt.label}</span>
            {opt.flag && <span className="font-mono text-[10px] opacity-70">{opt.flag}</span>}
          </span>
          <select
            disabled={isDisabled}
            value={String(val ?? opt.default ?? '')}
            onChange={(e) => updateNodeConfig(node.id, { [opt.key]: e.target.value })}
            className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
          >
            {(opt.allowedValues ?? []).map((choice) => (
              <option key={choice} value={choice}>
                {choice}
              </option>
            ))}
          </select>
          {isDisabled && disabledTitle ? (
            <span className="mt-0.5 block text-[10px] text-[var(--rf-warn)] font-normal">{disabledTitle}</span>
          ) : opt.helpText ? (
            <span className="mt-0.5 block text-[10.5px] text-[var(--rf-mut)] font-normal">{opt.helpText}</span>
          ) : null}
        </label>
      );
    }

    if (opt.type === 'list' && opt.allowedValues && opt.allowedValues.length > 0) {
      const selectedValues = Array.isArray(val)
        ? val.map(String)
        : typeof val === 'string'
          ? val.split(',').map((s) => s.trim()).filter(Boolean)
          : Array.isArray(opt.default)
            ? opt.default.map(String)
            : [];
      return (
        <div key={opt.key} title={disabledTitle} className={isDisabled ? 'opacity-50' : ''}>
          <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--rf-mut)] mb-1">
            <span>{opt.label}</span>
            {opt.flag && <span className="font-mono text-[10px] opacity-70">{opt.flag}</span>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {opt.allowedValues.map((choice) => {
              const active = selectedValues.includes(choice);
              return (
                <button
                  key={choice}
                  type="button"
                  disabled={isDisabled}
                  onClick={() => {
                    const next = active
                      ? selectedValues.filter((v) => v !== choice)
                      : [...selectedValues, choice];
                    updateNodeConfig(node.id, {
                      [opt.key]: typeof opt.default === 'string' ? next.join(',') : next,
                    });
                  }}
                  className={`px-2 py-0.5 rounded border font-mono text-[10.5px] transition-colors ${
                    active
                      ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/15 text-[var(--rf-fg)]'
                      : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                  }`}
                >
                  {choice}
                </button>
              );
            })}
          </div>
          {opt.helpText && <span className="mt-1 block text-[10.5px] text-[var(--rf-mut)]">{opt.helpText}</span>}
        </div>
      );
    }

    if (opt.type === 'string' && opt.multiline) {
      return (
        <label
          key={opt.key}
          title={disabledTitle}
          className={`block text-[11.5px] font-medium text-[var(--rf-mut)] ${isDisabled ? 'opacity-50' : ''}`}
        >
          <span>{opt.label}</span>
          <textarea
            rows={3}
            disabled={isDisabled}
            value={String(val ?? opt.default ?? '')}
            placeholder={opt.placeholder}
            onChange={(e) => updateNodeConfig(node.id, { [opt.key]: e.target.value })}
            className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none resize-y"
          />
          {opt.helpText && <span className="mt-0.5 block text-[10.5px] text-[var(--rf-mut)] font-normal">{opt.helpText}</span>}
        </label>
      );
    }

    const isInt = opt.type === 'int';
    const rawVal = val !== undefined && val !== null ? val : opt.default;
    const displayVal = Array.isArray(rawVal) ? rawVal.join(', ') : rawVal === undefined || rawVal === null ? '' : String(rawVal);
    return (
      <label
        key={opt.key}
        title={disabledTitle}
        className={`block text-[11.5px] font-medium text-[var(--rf-mut)] ${isDisabled ? 'opacity-50' : ''}`}
      >
        <span className="flex items-center justify-between gap-1">
          <span>{opt.label}</span>
          {opt.flag && <span className="font-mono text-[10px] opacity-70">{opt.flag}</span>}
        </span>
        <input
          type={isInt ? 'number' : 'text'}
          disabled={isDisabled}
          min={opt.range?.min}
          max={opt.range?.max}
          value={displayVal}
          placeholder={opt.placeholder}
          onChange={(e) => {
            if (isInt) {
              updateNodeConfig(node.id, { [opt.key]: Number(e.target.value) });
            } else if (opt.type === 'list' && Array.isArray(opt.default)) {
              updateNodeConfig(node.id, {
                [opt.key]: e.target.value
                  .split(/[\n,]+/)
                  .map((s) => s.trim())
                  .filter(Boolean),
              });
            } else {
              updateNodeConfig(node.id, { [opt.key]: e.target.value });
            }
          }}
          className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
        />
        {isDisabled && disabledTitle ? (
          <span className="mt-0.5 block text-[10px] text-[var(--rf-warn)] font-normal">{disabledTitle}</span>
        ) : opt.helpText ? (
          <span className="mt-0.5 block text-[10.5px] text-[var(--rf-mut)] font-normal">{opt.helpText}</span>
        ) : null}
      </label>
    );
  };

  const issueUrl = `https://github.com/reconflow/reconflow/issues/new?template=request-node-option.yml&title=${encodeURIComponent(
    `[Node Option Request] ${plugin.label} (${plugin.type})`,
  )}`;

  return (
    <>
      <aside
        className="w-full h-full border-l border-[var(--rf-line)] bg-[var(--rf-panel)] p-3.5 overflow-y-auto space-y-3.5"
        aria-label="Node inspector"
        data-testid="node-inspector"
      >
        {/* Header: category, risk badge, man link, reset, delete */}
        <div>
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)] truncate">
                {plugin.paletteCategory ?? plugin.category}
              </span>
              {riskEval && <RiskBadge result={riskEval} showLabel />}
            </div>
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => resetNodeConfig(node.id)}
                title="Reset options to defaults"
                aria-label="Reset options to defaults"
                data-testid="inspector-reset-defaults-btn"
                className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => deleteNode(node.id)}
                title={`Delete ${node.data.label}`}
                aria-label={`Delete ${node.data.label}`}
                className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-bad)] hover:bg-[var(--rf-panel2)] transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
              {headerAction}
            </div>
          </div>

          <div className="mt-1 flex items-center gap-2">
            <input
              type="text"
              aria-label="Node label"
              value={node.data.label}
              onChange={(e) => updateNodeLabel(node.id, e.target.value)}
              className="flex-1 min-w-0 bg-transparent font-mono text-[15px] font-semibold text-[var(--rf-fg)] border-b border-transparent hover:border-[var(--rf-line)] focus:border-[var(--rf-accent)] focus:outline-none pb-0.5"
            />
            {renderManLink(plugin)}
          </div>
          <p className="mt-1 text-[12px] text-[var(--rf-mut)] leading-snug">{plugin.description}</p>
        </div>

        {/* Trigger-specific setup panels (Webhook, Telegram, WhatsApp) */}
        {plugin.type === 'trigger_webhook' && workflow && (
          <div
            data-testid="webhook-trigger-panel"
            className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 space-y-2.5 text-[11.5px]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)]">
                Signed Webhook Endpoint
              </span>
              <button
                type="button"
                data-testid="webhook-rotate-secret-btn"
                onClick={async () => {
                  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
                  if (workspaceId) headers['X-ReconFlow-Workspace'] = workspaceId;
                  if (authVerifier) headers['X-ReconFlow-Auth'] = authVerifier;
                  const resp = await fetch(apiUrl(`/api/workflows/${encodeURIComponent(workflow.id)}/webhook/rotate`), {
                    method: 'POST',
                    headers,
                  });
                  if (resp.ok) {
                    const data = await resp.json();
                    setWebhookMeta((prev) => ({
                      webhookPath: data.webhookPath,
                      telegramWebhookPath: data.telegramWebhookPath,
                      secretMasked: data.secretMasked,
                      oneTimeSecret: data.secret,
                      rotatedAt: data.rotatedAt,
                      logs: prev?.logs ?? [],
                    }));
                    setToast({ kind: 'ok', message: 'Webhook signing secret rotated. Copy the new secret now.' });
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--rf-line)] hover:border-[var(--rf-accent)] text-[10.5px] text-[var(--rf-fg)]"
              >
                <RefreshCw className="w-3 h-3" />
                Rotate secret
              </button>
            </div>
            {webhookLoading ? (
              <div className="text-[11px] text-[var(--rf-mut)]">Loading webhook credentials…</div>
            ) : webhookMeta ? (
              <>
                <div className="space-y-1">
                  <div className="text-[10.5px] text-[var(--rf-mut)]">POST URL (unguessable token)</div>
                  <div className="flex items-center gap-1">
                    <code className="flex-1 min-w-0 truncate font-mono text-[10.5px] px-2 py-1 rounded bg-[var(--rf-panel)] border border-[var(--rf-line)] text-[var(--rf-fg)]">
                      {`${window.location.origin}${webhookMeta.webhookPath}`}
                    </code>
                    <button
                      type="button"
                      title="Copy webhook URL"
                      onClick={() => {
                        navigator.clipboard?.writeText(`${window.location.origin}${webhookMeta.webhookPath}`);
                        setToast({ kind: 'ok', message: 'Copied webhook URL' });
                      }}
                      className="p-1.5 rounded border border-[var(--rf-line)] hover:border-[var(--rf-accent)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[10.5px] text-[var(--rf-mut)]">Signing secret (encrypted at rest)</div>
                  <div className="flex items-center gap-1">
                    <code className="flex-1 min-w-0 truncate font-mono text-[10.5px] px-2 py-1 rounded bg-[var(--rf-panel)] border border-[var(--rf-line)] text-[var(--rf-fg)]">
                      {webhookMeta.oneTimeSecret ?? webhookMeta.secretMasked}
                    </code>
                    {webhookMeta.oneTimeSecret && (
                      <button
                        type="button"
                        title="Copy signing secret"
                        onClick={() => {
                          navigator.clipboard?.writeText(webhookMeta.oneTimeSecret!);
                          setToast({ kind: 'ok', message: 'Copied new signing secret' });
                        }}
                        className="p-1.5 rounded border border-[var(--rf-ok)]/50 text-[var(--rf-ok)]"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  {webhookMeta.oneTimeSecret && (
                    <div className="text-[10px] text-[var(--rf-warn)]">
                      Shown once — store safely in your sender. Future views show only the masked fingerprint.
                    </div>
                  )}
                </div>
                <div className="text-[10.5px] text-[var(--rf-mut)] leading-snug">
                  Requires <code className="font-mono">X-ReconFlow-Timestamp</code>, <code className="font-mono">X-ReconFlow-Nonce</code>, and{' '}
                  <code className="font-mono">X-ReconFlow-Signature: sha256=&lt;hmac&gt;</code> (or <code className="font-mono">X-ReconFlow-Secret</code>).
                </div>
                {webhookMeta.logs.length > 0 && (
                  <div className="pt-1.5 border-t border-[var(--rf-line)] space-y-1">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)]">
                      Recent calls (secrets redacted)
                    </div>
                    <div className="max-h-28 overflow-y-auto space-y-1">
                      {webhookMeta.logs.slice(0, 6).map((l) => (
                        <div key={l.id} className="flex items-center justify-between gap-2 font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--rf-panel)]">
                          <span className={l.accepted ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-bad)]'}>
                            {l.statusCode}
                          </span>
                          <span className="truncate flex-1 text-[var(--rf-mut)]" title={l.reason}>
                            {l.reason}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="text-[11px] text-[var(--rf-mut)]">Save this workflow to generate a signed webhook endpoint.</div>
            )}
          </div>
        )}

        {plugin.type === 'trigger_telegram' && (
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 space-y-1.5 text-[11px] text-[var(--rf-mut)] leading-snug">
            <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-fg)]">
              Telegram Bot Security Rules
            </div>
            <p>
              Store your BotFather token encrypted in <strong>Settings &rarr; API Keys</strong>. Only messages from the allowlisted chat IDs matching <code className="font-mono">/recon &lt;target&gt;</code> can trigger runs.
            </p>
            <p>
              Replies are short status updates only (e.g. <em>&ldquo;Run started&rdquo;</em> / <em>&ldquo;Done: 42 items, 3 new&rdquo;</em>) — raw findings and secrets are never sent to chat.
            </p>
          </div>
        )}

        {plugin.type === 'trigger_whatsapp' && (
          <div className="rounded-md border border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 p-2.5 space-y-1 text-[11px] text-[var(--rf-warn)] leading-snug">
            <div className="font-semibold">Coming soon — Needs Meta business setup</div>
            <p className="opacity-90">
              ReconFlow supports only the official Meta WhatsApp Business Cloud API with verified <code className="font-mono">X-Hub-Signature-256</code> webhooks and strict sender allowlists. Unofficial WhatsApp Web scrapers are not used.
            </p>
          </div>
        )}

        {/* Special Safety Notices */}
        {riskEval?.dangerOverride && (
          <div
            data-testid="nuclei-danger-banner"
            className="rounded-md border border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/10 px-2.5 py-2 text-[11.5px] text-[var(--rf-bad)] space-y-1"
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Nuclei Safe mode is OFF
            </div>
            <p className="text-[11px] opacity-90 leading-snug">
              Extra template categories are enabled. Ensure your target scope explicitly authorizes this scan.
            </p>
          </div>
        )}

        {plugin.riskClass === 'third-party' && (
          <div
            data-testid="third-party-warning-banner"
            className="rounded-md border border-sky-600/40 dark:border-sky-500/40 bg-sky-500/10 px-2.5 py-2 text-[11.5px] text-sky-800 dark:text-sky-300 space-y-1"
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Third-party cloud enumeration (read-only)
            </div>
            <p className="text-[11px] opacity-90 leading-snug">
              Queries public cloud storage endpoints (AWS S3, Azure, GCP) for target keywords. Confirm authorization in the options below before running.
            </p>
          </div>
        )}

        {plugin.type === 'secretfinder' && (
          <div className="rounded-md border border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 px-2.5 py-2 text-[11px] text-[var(--rf-warn)] leading-snug">
            <strong>Responsible disclosure &amp; masking:</strong> Discovered secrets are automatically masked (first 4 + last 2 chars + SHA-256 hash) before logs, storage, or export.
          </div>
        )}

        {manifest?.requiresSudo && (
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[11px] text-[var(--rf-mut)] leading-snug">
            <strong className="text-[var(--rf-fg)]">Privilege note:</strong> SYN scan requires root/sudo on the agent server; Connect scan works unprivileged.
          </div>
        )}

        {/* Required / Optional API Keys Block */}
        {apiKeyReqs.length > 0 && (
          <div
            data-testid="inspector-api-keys-block"
            className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)]">
                <KeyRound className="w-3 h-3 text-[var(--rf-accent)]" aria-hidden="true" />
                API keys
              </span>
              <button
                type="button"
                onClick={() => setView('settings')}
                className="text-[11px] font-medium text-[var(--rf-accent)] hover:underline"
              >
                Add key
              </button>
            </div>
            <div className="space-y-1">
              {apiKeyReqs.map((k) => {
                const isSet = configuredKeySet.has(k.id);
                return (
                  <div key={k.id} className="flex items-center justify-between gap-2 text-[11.5px]">
                    <span className="text-[var(--rf-fg)] truncate">
                      {k.label}{' '}
                      <span className="font-mono text-[10px] text-[var(--rf-mut)]">
                        ({k.required ? 'required' : 'optional'})
                      </span>
                    </span>
                    <span
                      className={`font-mono text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${
                        isSet
                          ? 'border-[var(--rf-ok)]/40 text-[var(--rf-ok)] bg-[var(--rf-ok)]/10'
                          : k.required
                            ? 'border-[var(--rf-warn)]/50 text-[var(--rf-warn)] bg-[var(--rf-warn)]/10'
                            : 'border-[var(--rf-line)] text-[var(--rf-mut)]'
                      }`}
                    >
                      {isSet ? 'Configured' : 'Missing'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Bound Server Selector */}
        {plugin.requiresServer && (
          <div className="pt-2 border-t border-[var(--rf-line)]">
            <label className="block text-[11.5px] font-medium text-[var(--rf-mut)] mb-1">
              Execution server (BYOS)
              <select
                aria-label="Run on server"
                value={node.data.serverId ?? ''}
                onChange={(e) => {
                  if (e.target.value === '__add__') {
                    setView('servers');
                    return;
                  }
                  updateNodeServer(node.id, e.target.value || null);
                }}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12.5px] font-mono text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
              >
                <option value="">
                  {workflowDefaultServer
                    ? `Workflow default (${workflowDefaultServer.name})`
                    : 'Choose a server...'}
                </option>
                {servers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.host})
                  </option>
                ))}
                <option value="__add__">+ Add server creds...</option>
              </select>
            </label>
            {isUsingWorkflowDefaultServer && workflowDefaultServer && (
              <p className="mt-1 text-[11px] text-[var(--rf-mut)]">
                Inheriting workflow default <span className="font-mono text-[var(--rf-fg)]">{workflowDefaultServer.name}</span>. Pick another server above to override this node only.
              </p>
            )}
            {boundServer && toolBinary && (() => {
              const recipe = getGeneratedRecipe(toolBinary);
              const isInstalled = Boolean(toolInfo?.installed);
              const isOutdated = Boolean(
                isInstalled && recipe?.minVersion && isVersionBelowMin(toolInfo?.version, recipe.minVersion),
              );
              const isToolbox = Boolean(boundServer.isBuiltinToolbox);

              if (isInstalled && !isOutdated) {
                return (
                  <div className="mt-1.5 flex items-start gap-1.5 text-[11.5px]">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="text-[var(--rf-mut)]">
                      <span className="font-mono text-[var(--rf-fg)]">{toolBinary} {toolInfo?.version}</span> installed on {boundServer.name}.
                    </span>
                  </div>
                );
              }

              return (
                <div
                  data-testid="inspector-tool-install-card"
                  className="mt-2 rounded-md border border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/8 p-2.5 space-y-2"
                >
                  <div className="flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-[var(--rf-warn)] shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="min-w-0 text-[11.5px]">
                      <div className="font-mono font-semibold text-[var(--rf-fg)]">
                        {isOutdated
                          ? `Update available on ${boundServer.name}`
                          : `Not installed on ${boundServer.name}`}
                      </div>
                      <p className="text-[var(--rf-mut)] mt-0.5">
                        {isOutdated
                          ? `${toolBinary} ${toolInfo?.version ?? ''} is below recommended ${recipe?.minVersion}.`
                          : `${toolBinary} is missing on ${boundServer.name}.`}
                        {recipe?.sizeEstimate ? ` (${recipe.sizeEstimate} · ${recipe.timeEstimate})` : ''}
                      </p>
                      {recipe?.needsRoot && !isToolbox && (
                        <p className="text-[10.5px] font-mono text-[var(--rf-warn)] mt-0.5">
                          Requires sudo/root package install.
                        </p>
                      )}
                    </div>
                  </div>
                  {isToolbox ? (
                    <button
                      type="button"
                      disabled
                      className="w-full py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)]/60 text-[var(--rf-mut)] font-mono text-[11px] cursor-not-allowed"
                    >
                      Managed by the toolbox image
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid="inspector-install-tool-btn"
                      onClick={() => setInstallDrawerAction(isOutdated ? 'update' : 'install')}
                      className="w-full py-1.5 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] font-mono text-[11.5px] font-medium hover:brightness-105"
                    >
                      {isOutdated ? `Update ${toolBinary}` : `Install ${toolBinary}`}
                    </button>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* Fixed JSON Output Block */}
        {fixedJsonDoc && (
          <div
            data-testid="fixed-json-output-block"
            className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden"
          >
            <button
              type="button"
              onClick={() => setJsonSchemaExpanded((o) => !o)}
              className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--rf-panel2)]/40 transition-colors"
            >
              <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] font-medium text-[var(--rf-fg)]">
                <FileJson className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
                Output: JSON (fixed)
              </span>
              {jsonSchemaExpanded ? (
                <ChevronDown className="w-3.5 h-3.5 text-[var(--rf-mut)]" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-[var(--rf-mut)]" />
              )}
            </button>
            {jsonSchemaExpanded && (
              <div className="px-2.5 pb-2.5 pt-1 border-t border-[var(--rf-line)] space-y-2 text-[11.5px]">
                <div className="text-[var(--rf-mut)]">{fixedJsonDoc.schemaSummary}</div>
                <div>
                  <div className="font-mono text-[10px] uppercase text-[var(--rf-mut)] mb-1">
                    Canonical envelope fields
                  </div>
                  <div className="space-y-0.5 font-mono text-[10.5px]">
                    {fixedJsonDoc.fields.map((f) => (
                      <div key={f.path} className="flex items-baseline justify-between gap-2">
                        <span className="text-[var(--rf-fg)]">{f.path}</span>
                        <span className="text-[var(--rf-mut)] truncate">{f.type}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="font-mono text-[10px] uppercase text-[var(--rf-mut)] mb-0.5">
                    Example item
                  </div>
                  <pre className="rounded bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2 font-mono text-[10.5px] overflow-x-auto leading-relaxed">
                    {JSON.stringify(fixedJsonDoc.example, null, 2)}
                  </pre>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Validation error banner */}
        {!configValidation.success && (
          <div className="rounded-md border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 px-2.5 py-2 text-[12px] text-[var(--rf-bad)]">
            {configValidation.error.issues[0]?.message}
          </div>
        )}

        {/* Manifest-Driven Collapsible Option Groups (Basic open, Performance & Advanced collapsed) */}
        <div className="pt-2 border-t border-[var(--rf-line)] space-y-2">
          {GROUP_META.map(({ id, label }) => {
            const opts = optionsByGroup[id];
            if (opts.length === 0) return null;
            const isOpen = openGroups[id];
            return (
              <div
                key={id}
                data-testid={`inspector-group-${id.toLowerCase()}`}
                className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)]/40 overflow-hidden"
              >
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setOpenGroups((prev) => ({ ...prev, [id]: !prev[id] }))}
                  className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--rf-panel2)]/40 transition-colors"
                >
                  <span className="font-mono text-[11px] uppercase tracking-wider font-semibold text-[var(--rf-fg)]">
                    {label}
                    <span className="ml-1.5 font-normal text-[var(--rf-mut)]">({opts.length})</span>
                  </span>
                  {isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 text-[var(--rf-mut)]" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--rf-mut)]" />
                  )}
                </button>
                {isOpen && (
                  <div className="px-2.5 pb-2.5 pt-2 border-t border-[var(--rf-line)] space-y-2.5">
                    {opts.map(renderManifestOption)}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* SafeCommand Preview + Optional --help */}
        <div className="pt-2 border-t border-[var(--rf-line)] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[var(--rf-mut)]">
              <Terminal className="w-3 h-3" aria-hidden="true" />
              SafeCommand preview
            </div>
            {toolBinary && (
              <button
                type="button"
                disabled={toolHelpLoading}
                onClick={() => void handleShowToolHelp()}
                data-testid="show-tool-help-btn"
                className="inline-flex items-center gap-1 text-[11px] font-mono text-[var(--rf-accent)] hover:underline disabled:opacity-50"
              >
                <HelpCircle className="w-3 h-3" aria-hidden="true" />
                {toolHelpLoading ? 'Running --help...' : 'Show --help'}
              </button>
            )}
          </div>
          <pre
            data-testid="safe-command-preview"
            className="rounded-md bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2.5 font-mono text-[11.5px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-all"
          >
            {commandPreview}
          </pre>
          {toolHelpError && (
            <div className="rounded border border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 px-2.5 py-1.5 text-[11.5px] text-[var(--rf-warn)]">
              {toolHelpError}
            </div>
          )}
          {toolHelpOutput && (
            <pre className="max-h-44 overflow-auto rounded-md border border-[var(--rf-line)] bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2.5 font-mono text-[11px] whitespace-pre-wrap">
              {toolHelpOutput}
            </pre>
          )}
        </div>

        {/* Per-Node Execution Controls */}
        <div className="pt-2 border-t border-[var(--rf-line)] flex flex-wrap gap-2">
          <button
            type="button"
            disabled={startingRun}
            aria-busy={startingRun}
            onClick={() => void runWorkflow({ mode: 'single_node', targetNodeId: node.id })}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] active:scale-[0.96] disabled:opacity-65 disabled:cursor-wait cursor-pointer transition-all duration-150 whitespace-nowrap"
          >
            {startingRun ? (
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="w-3 h-3" aria-hidden="true" />
            )}
            {startingRun ? 'Starting…' : 'Run node'}
          </button>
          <button
            type="button"
            disabled={startingRun}
            aria-busy={startingRun}
            onClick={() => void runWorkflow({ mode: 'from_node', targetNodeId: node.id })}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] active:scale-[0.96] disabled:opacity-65 disabled:cursor-wait cursor-pointer transition-all duration-150 whitespace-nowrap"
          >
            {startingRun ? (
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
            ) : (
              <FastForward className="w-3 h-3" aria-hidden="true" />
            )}
            {startingRun ? 'Starting…' : 'Run from here'}
          </button>
        </div>

        {/* Request an option link (no free-form flags) */}
        <div className="pt-2 border-t border-[var(--rf-line)] flex items-center justify-between text-[11px] text-[var(--rf-mut)]">
          <span>Need another safe flag?</span>
          <a
            href={issueUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="request-option-link"
            className="inline-flex items-center gap-1 text-[var(--rf-accent)] hover:underline"
          >
            <MessageSquarePlus className="w-3 h-3" aria-hidden="true" />
            Request an option
          </a>
        </div>
      </aside>

      <NodeDocsModal plugin={docsModalPlugin} onClose={() => setDocsModalPlugin(null)} />
      {installDrawerAction && boundServer && toolBinary && (
        <ToolInstallDrawer
          server={boundServer}
          tools={[toolBinary]}
          action={installDrawerAction}
          onClose={() => setInstallDrawerAction(null)}
        />
      )}
    </>
  );
}
