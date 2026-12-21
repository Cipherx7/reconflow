import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookmarkPlus,
  CheckCircle2,
  Code2,
  Download,
  Eye,
  KeyRound,
  Search,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import {
  sanitizeWorkflowForTemplateExport,
  validateImportedTemplate,
  type TemplateImportValidationResult,
} from '../shared/templateSchema';
import type { NodeRiskClass, WorkflowTemplate } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { RiskBadge } from './RiskBadge';

function TemplateMiniCanvas({ template }: { template: WorkflowTemplate }) {
  const bounds = useMemo(() => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of template.nodes) {
      minX = Math.min(minX, n.position.x);
      minY = Math.min(minY, n.position.y);
      maxX = Math.max(maxX, n.position.x + 210);
      maxY = Math.max(maxY, n.position.y + 72);
    }
    for (const sg of template.stageGroups ?? []) {
      minX = Math.min(minX, sg.x);
      minY = Math.min(minY, sg.y);
      maxX = Math.max(maxX, sg.x + sg.width);
      maxY = Math.max(maxY, sg.y + sg.height);
    }
    if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 600, h: 240 };
    const pad = 28;
    return {
      x: minX - pad,
      y: minY - pad,
      w: Math.max(400, maxX - minX + pad * 2),
      h: Math.max(200, maxY - minY + pad * 2),
    };
  }, [template]);

  const nodeMap = useMemo(
    () => new Map(template.nodes.map((n) => [n.id, n])),
    [template.nodes],
  );

  return (
    <div
      data-testid="template-preview-canvas"
      className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden"
    >
      <svg
        viewBox={`${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`}
        className="w-full h-[260px] block"
        role="img"
        aria-label={`Read-only preview of ${template.name} workflow graph`}
      >
        {(template.stageGroups ?? []).map((sg) => (
          <g key={sg.id}>
            <rect
              x={sg.x}
              y={sg.y}
              width={sg.width}
              height={sg.height}
              rx={12}
              fill={`${sg.color}16`}
              stroke={`${sg.color}70`}
              strokeWidth={2}
              strokeDasharray="6 4"
            />
            <text
              x={sg.x + 12}
              y={sg.y + 20}
              fill={sg.color}
              fontSize={13}
              fontFamily="monospace"
              fontWeight="600"
            >
              Stage {sg.stageNumber} · {sg.label}
            </text>
          </g>
        ))}

        {template.edges.map((e) => {
          const src = nodeMap.get(e.source);
          const dst = nodeMap.get(e.target);
          if (!src || !dst) return null;
          const x1 = src.position.x + 200;
          const y1 = src.position.y + 34;
          const x2 = dst.position.x;
          const y2 = dst.position.y + 34;
          const mx = (x1 + x2) / 2;
          return (
            <path
              key={e.id}
              d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
              fill="none"
              stroke="var(--rf-mut)"
              strokeOpacity={0.55}
              strokeWidth={2}
            />
          );
        })}

        {template.nodes.map((n) => (
          <g key={n.id} transform={`translate(${n.position.x}, ${n.position.y})`}>
            <rect
              width={200}
              height={66}
              rx={8}
              fill="var(--rf-panel)"
              stroke="var(--rf-line)"
              strokeWidth={1.8}
            />
            <text
              x={12}
              y={24}
              fill="var(--rf-mut)"
              fontSize={10}
              fontFamily="monospace"
            >
              {n.data.type.toUpperCase()}
            </text>
            <text
              x={12}
              y={46}
              fill="var(--rf-fg)"
              fontSize={13}
              fontFamily="monospace"
              fontWeight="600"
            >
              {n.data.label.slice(0, 22)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export function TemplatesView() {
  const templates = useReconStore((s) => s.templates);
  const customTemplates = useReconStore((s) => s.customTemplates);
  const workflows = useReconStore((s) => s.workflows);
  const activeWorkflow = useReconStore((s) => s.workflow);
  const servers = useReconStore((s) => s.servers);
  const workspaceApiKeyMeta = useReconStore((s) => s.workspaceApiKeyMeta);
  const createWorkflowFromTemplate = useReconStore((s) => s.createWorkflowFromTemplate);
  const saveWorkflowAsCustomTemplate = useReconStore((s) => s.saveWorkflowAsCustomTemplate);
  const deleteCustomTemplate = useReconStore((s) => s.deleteCustomTemplate);
  const updateServerTool = useReconStore((s) => s.updateServerTool);
  const openWorkflow = useReconStore((s) => s.openWorkflow);
  const setView = useReconStore((s) => s.setView);
  const setToast = useReconStore((s) => s.setToast);

  // Filters
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [difficultyFilter, setDifficultyFilter] = useState<string>('all');
  const [riskFilter, setRiskFilter] = useState<string>('all');
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [onlyInstalled, setOnlyInstalled] = useState(false);

  // Modals
  const [previewTpl, setPreviewTpl] = useState<WorkflowTemplate | null>(null);
  const [useTpl, setUseTpl] = useState<WorkflowTemplate | null>(null);
  const [useName, setUseName] = useState('');
  const [useTargets, setUseTargets] = useState('example.com');
  const [useOutOfScope, setUseOutOfScope] = useState('');
  const [useServerId, setUseServerId] = useState<string>('');
  const [usePassiveOnly, setUsePassiveOnly] = useState(false);
  const [creating, setCreating] = useState(false);
  const [installingTools, setInstallingTools] = useState(false);

  // Save current workflow as template modal
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveDesc, setSaveDesc] = useState('');
  const [saveCat, setSaveCat] = useState('Custom');
  const [saveDiff, setSaveDiff] = useState<'beginner' | 'intermediate' | 'advanced'>('intermediate');

  // Import JSON modal
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importRaw, setImportRaw] = useState('');
  const [importResult, setImportResult] = useState<TemplateImportValidationResult | null>(null);
  const [jsReviewChecked, setJsReviewChecked] = useState(false);

  const allTemplates = useMemo(
    () => [
      ...customTemplates.map((t) => ({ ...t, isCustom: true })),
      ...templates.map((t) => ({ ...t, isCustom: false })),
    ],
    [templates, customTemplates],
  );

  const toolboxServer = useMemo(
    () => servers.find((s) => s.isBuiltinToolbox && s.toolboxWorkspaceEnabled !== false) ?? null,
    [servers],
  );
  const defaultServer = toolboxServer ?? servers[0] ?? null;
  const configuredApiKeys = useMemo(
    () => new Set(workspaceApiKeyMeta.map((k) => k.id)),
    [workspaceApiKeyMeta],
  );

  const categories = useMemo(
    () => Array.from(new Set(allTemplates.map((t) => t.category))).sort(),
    [allTemplates],
  );
  const allStages = useMemo(
    () => Array.from(new Set(allTemplates.flatMap((t) => t.stages ?? []))).sort(),
    [allTemplates],
  );

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allTemplates.filter((tpl) => {
      if (categoryFilter !== 'all' && tpl.category !== categoryFilter) return false;
      if (difficultyFilter !== 'all' && (tpl.difficulty ?? 'intermediate') !== difficultyFilter) return false;
      if (riskFilter !== 'all' && (tpl.riskSummary ?? 'active-light') !== riskFilter) return false;
      if (stageFilter !== 'all' && !(tpl.stages ?? []).includes(stageFilter)) return false;
      if (onlyInstalled && defaultServer) {
        const reqTools = tpl.requiredTools ?? [];
        const allOk = reqTools.every((bin) => defaultServer.tools[bin]?.installed);
        if (!allOk) return false;
      }
      if (!q) return true;
      return (
        tpl.name.toLowerCase().includes(q) ||
        tpl.description.toLowerCase().includes(q) ||
        tpl.category.toLowerCase().includes(q) ||
        (tpl.requiredTools ?? []).some((t) => t.toLowerCase().includes(q)) ||
        (tpl.stages ?? []).some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [allTemplates, search, categoryFilter, difficultyFilter, riskFilter, stageFilter, onlyInstalled, defaultServer]);

  const openUseModal = (tpl: WorkflowTemplate) => {
    setUseTpl(tpl);
    setUseName(tpl.name);
    const defaultTarget = tpl.parameters?.[0]?.defaultValue || 'example.com';
    setUseTargets(defaultTarget);
    setUseOutOfScope(tpl.scope.outOfScope.join('\n'));
    setUseServerId(toolboxServer?.id ?? servers[0]?.id ?? '');
    setUsePassiveOnly(false);
  };

  const selectedServerForUse = useMemo(
    () => servers.find((s) => s.id === useServerId) ?? null,
    [servers, useServerId],
  );

  const missingToolsForUse = useMemo(() => {
    if (!useTpl || !selectedServerForUse) return [];
    if (selectedServerForUse.isBuiltinToolbox) return [];
    return (useTpl.requiredTools ?? []).filter((bin) => !selectedServerForUse.tools[bin]?.installed);
  }, [useTpl, selectedServerForUse]);

  const missingKeysForUse = useMemo(() => {
    if (!useTpl) return [];
    return (useTpl.requiredApiKeys ?? []).filter((k) => !configuredApiKeys.has(k));
  }, [useTpl, configuredApiKeys]);

  const handleConfirmUseTemplate = async () => {
    if (!useTpl) return;
    setCreating(true);
    try {
      const targetLines = useTargets
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const inScope = Array.from(
        new Set(
          targetLines.flatMap((t) => {
            const clean = t.replace(/^\*\./, '');
            return [`*.${clean}`, clean];
          }),
        ),
      );
      const outOfScope = useOutOfScope
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const wf = await createWorkflowFromTemplate(useTpl, {
        name: useName.trim() || useTpl.name,
        targets: targetLines.join('\n') || 'example.com',
        inScope: inScope.length > 0 ? inScope : useTpl.scope.inScope,
        outOfScope,
        serverId: useServerId || null,
        passiveOnly: usePassiveOnly,
      });
      setUseTpl(null);
      await openWorkflow(wf.id, 'graph');
    } catch (err) {
      setToast({
        kind: 'err',
        message: err instanceof Error ? err.message : 'Failed to create workflow from template.',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleInstallMissingTools = async () => {
    if (!selectedServerForUse || missingToolsForUse.length === 0) return;
    setInstallingTools(true);
    try {
      for (const bin of missingToolsForUse) {
        await updateServerTool(selectedServerForUse.id, bin);
      }
      setToast({
        kind: 'ok',
        message: `Triggered install for ${missingToolsForUse.length} missing tool(s) on ${selectedServerForUse.name}.`,
      });
    } catch (err) {
      setToast({
        kind: 'err',
        message: err instanceof Error ? err.message : 'Failed to install missing tools.',
      });
    } finally {
      setInstallingTools(false);
    }
  };

  const handleExportTemplate = (tpl: WorkflowTemplate) => {
    const payload = {
      schemaVersion: 1,
      templateVersion: tpl.templateVersion ?? '1.0.0',
      id: tpl.id,
      name: tpl.name,
      description: tpl.description,
      category: tpl.category,
      difficulty: tpl.difficulty ?? 'intermediate',
      estimatedTime: tpl.estimatedTime,
      riskSummary: tpl.riskSummary ?? 'active-light',
      stages: tpl.stages ?? [tpl.category],
      requiredTools: tpl.requiredTools ?? [],
      requiredApiKeys: tpl.requiredApiKeys ?? [],
      parameters: tpl.parameters ?? [],
      stageGroups: tpl.stageGroups,
      notes: tpl.notes,
      scope: {
        ...tpl.scope,
        authorized: false,
        authorizedAt: null,
        authorizedBy: null,
      },
      nodes: tpl.nodes.map((n) => ({
        ...n,
        data: { ...n.data, serverId: null },
      })),
      edges: tpl.edges,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${tpl.id}.template.json`;
    a.click();
    URL.revokeObjectURL(url);
    setToast({ kind: 'ok', message: `Exported "${tpl.name}" template JSON (sanitized, no targets or keys).` });
  };

  const handleSaveCurrentWorkflowAsTemplate = () => {
    if (!activeWorkflow) {
      setToast({ kind: 'err', message: 'Open a workflow first before saving it as a template.' });
      return;
    }
    const sanitized = sanitizeWorkflowForTemplateExport(activeWorkflow, {
      name: saveName.trim() || `${activeWorkflow.name} Template`,
      description: saveDesc.trim() || activeWorkflow.description || 'Custom reconnaissance template.',
      category: saveCat,
      difficulty: saveDiff,
      estimatedTime: '5–10 min',
    });
    const validated = validateImportedTemplate(JSON.stringify(sanitized));
    if (!validated.ok || !validated.template) {
      setToast({ kind: 'err', message: validated.errors[0] ?? 'Unable to sanitize workflow as template.' });
      return;
    }
    saveWorkflowAsCustomTemplate(validated.template);
    setSaveModalOpen(false);
  };

  const handleValidateImport = (raw: string) => {
    setImportRaw(raw);
    setJsReviewChecked(false);
    if (!raw.trim()) {
      setImportResult(null);
      return;
    }
    setImportResult(validateImportedTemplate(raw));
  };

  const handleConfirmImport = () => {
    if (!importResult?.ok || !importResult.template) return;
    if (importResult.jsNodesToReview.length > 0 && !jsReviewChecked) {
      setToast({ kind: 'err', message: 'Review and acknowledge JavaScript node code before importing.' });
      return;
    }
    saveWorkflowAsCustomTemplate(importResult.template);
    setImportModalOpen(false);
    setImportRaw('');
    setImportResult(null);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6" data-testid="templates-view">
      <div className="max-w-6xl mx-auto space-y-5">
        {/* Header */}
        <div className="border-b border-[var(--rf-line)] pb-4 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[18px] font-semibold text-[var(--rf-fg)]">Reconnaissance templates</h1>
            <p className="mt-1 text-[13px] text-[var(--rf-mut)] max-w-2xl">
              Versioned, schema-validated recon pipelines. Every template ships with Nuclei Safe Mode ON, third-party cloud checks OFF by default, and zero hardcoded targets or secrets.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {activeWorkflow && (
              <button
                type="button"
                onClick={() => {
                  setSaveName(`${activeWorkflow.name} Template`);
                  setSaveDesc(activeWorkflow.description || '');
                  setSaveModalOpen(true);
                }}
                data-testid="save-workflow-as-template-btn"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
              >
                <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                Save current workflow
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setImportRaw('');
                setImportResult(null);
                setJsReviewChecked(false);
                setImportModalOpen(true);
              }}
              data-testid="import-template-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              Import JSON
            </button>
          </div>
        </div>

        {/* Search & Filter Bar */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[210px] max-w-sm">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-[var(--rf-mut)]" aria-hidden="true" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search templates, tools, stages..."
              aria-label="Search templates"
              data-testid="templates-search-input"
              className="w-full pl-8 pr-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
            />
          </div>

          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5 text-[12px] text-[var(--rf-fg)]"
          >
            <option value="all">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>

          <select
            aria-label="Filter by difficulty"
            value={difficultyFilter}
            onChange={(e) => setDifficultyFilter(e.target.value)}
            className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5 text-[12px] text-[var(--rf-fg)]"
          >
            <option value="all">All difficulties</option>
            <option value="beginner">Beginner</option>
            <option value="intermediate">Intermediate</option>
            <option value="advanced">Advanced</option>
          </select>

          <select
            aria-label="Filter by risk class"
            value={riskFilter}
            onChange={(e) => setRiskFilter(e.target.value)}
            className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5 text-[12px] text-[var(--rf-fg)]"
          >
            <option value="all">All risk levels</option>
            <option value="passive">Passive only</option>
            <option value="active-light">Active-light</option>
            <option value="third-party">Third-party</option>
          </select>

          <select
            aria-label="Filter by methodology stage"
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
            className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5 text-[12px] text-[var(--rf-fg)] max-w-[190px]"
          >
            <option value="all">All stages</option>
            {allStages.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>

          <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--rf-mut)] cursor-pointer select-none ml-auto">
            <input
              type="checkbox"
              checked={onlyInstalled}
              onChange={(e) => setOnlyInstalled(e.target.checked)}
              disabled={!defaultServer}
              className="rounded border-[var(--rf-line)] accent-[var(--rf-accent)]"
            />
            <span>Works with my installed tools</span>
          </label>
        </div>

        {/* Template Grid */}
        {filteredTemplates.length === 0 ? (
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-8 text-center text-[13px] text-[var(--rf-mut)]">
            No templates match the current search and filter criteria.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredTemplates.map((tpl) => {
              const reqTools = tpl.requiredTools ?? [];
              const reqKeys = tpl.requiredApiKeys ?? [];
              const missingOnDefault =
                defaultServer && !defaultServer.isBuiltinToolbox
                  ? reqTools.filter((bin) => !defaultServer.tools[bin]?.installed)
                  : [];
              const hasUpdateForExisting = workflows.some(
                (w) =>
                  w.sourceTemplateId === tpl.id &&
                  w.sourceTemplateVersion &&
                  tpl.templateVersion &&
                  w.sourceTemplateVersion !== tpl.templateVersion,
              );

              return (
                <article
                  key={tpl.id}
                  data-testid={`template-card-${tpl.id}`}
                  className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-4 flex flex-col justify-between gap-3.5 hover:border-[var(--rf-mut)] transition-colors"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">{tpl.name}</h2>
                          <span className="font-mono text-[10px] text-[var(--rf-mut)]">
                            v{tpl.templateVersion ?? '1.0.0'}
                          </span>
                          {tpl.isCustom && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--rf-accent)]/40 text-[var(--rf-accent)] bg-[var(--rf-accent)]/10">
                              Custom
                            </span>
                          )}
                          {hasUpdateForExisting && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--rf-ok)]/50 text-[var(--rf-ok)] bg-[var(--rf-ok)]/10">
                              Update available
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-2 flex-wrap font-mono text-[11px] text-[var(--rf-mut)]">
                          <span>{tpl.category}</span>
                          <span>·</span>
                          <span className="capitalize">{tpl.difficulty ?? 'intermediate'}</span>
                          <span>·</span>
                          <span>{tpl.estimatedTime}</span>
                          <span>·</span>
                          <span>{tpl.nodes.length} nodes</span>
                        </div>
                      </div>
                      <RiskBadge riskClass={(tpl.riskSummary ?? 'active-light') as NodeRiskClass} />
                    </div>

                    <p className="text-[12.5px] text-[var(--rf-mut)] leading-relaxed">{tpl.description}</p>

                    {/* Stages & Required Tools */}
                    <div className="pt-2 border-t border-[var(--rf-line)] space-y-1.5">
                      {reqTools.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 text-[10.5px] font-mono">
                          <span className="text-[var(--rf-mut)] mr-1">Tools:</span>
                          {reqTools.slice(0, 8).map((bin) => {
                            const installed = defaultServer ? Boolean(defaultServer.tools[bin]?.installed) : null;
                            return (
                              <span
                                key={bin}
                                className={`px-1.5 py-0.5 rounded border ${
                                  installed === true
                                    ? 'border-[var(--rf-ok)]/40 text-[var(--rf-ok)] bg-[var(--rf-ok)]/10'
                                    : installed === false
                                      ? 'border-[var(--rf-warn)]/40 text-[var(--rf-warn)] bg-[var(--rf-warn)]/10'
                                      : 'border-[var(--rf-line)] text-[var(--rf-fg)] bg-[var(--rf-bg)]'
                                }`}
                              >
                                {bin}
                              </span>
                            );
                          })}
                          {reqTools.length > 8 && (
                            <span className="text-[var(--rf-mut)]">+{reqTools.length - 8} more</span>
                          )}
                        </div>
                      )}

                      {reqKeys.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-mono text-[var(--rf-mut)]">
                          <KeyRound className="w-3 h-3 text-[var(--rf-accent)]" aria-hidden="true" />
                          <span>Keys:</span>
                          {reqKeys.map((k) => {
                            const has = configuredApiKeys.has(k);
                            return (
                              <span
                                key={k}
                                className={has ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-warn)]'}
                              >
                                {k} ({has ? 'set' : 'optional/missing'})
                              </span>
                            );
                          })}
                        </div>
                      )}

                      {missingOnDefault.length > 0 && defaultServer && (
                        <div className="text-[11px] text-[var(--rf-warn)]">
                          {missingOnDefault.length} tool{missingOnDefault.length === 1 ? '' : 's'} not installed on {defaultServer.name} yet.
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--rf-line)]">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPreviewTpl(tpl)}
                        data-testid={`template-preview-btn-${tpl.id}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                      >
                        <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportTemplate(tpl)}
                        title="Export template JSON"
                        aria-label={`Export ${tpl.name} JSON`}
                        className="p-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      {tpl.isCustom && (
                        <button
                          type="button"
                          onClick={() => deleteCustomTemplate(tpl.id)}
                          title="Delete custom template"
                          aria-label={`Delete ${tpl.name}`}
                          className="p-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-bad)]"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => openUseModal(tpl)}
                      data-testid={`template-use-btn-${tpl.id}`}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105"
                    >
                      Use template
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* PREVIEW MODAL */}
      {previewTpl && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${previewTpl.name}`}
          data-testid="template-preview-modal"
        >
          <div className="w-full max-w-4xl max-h-[90vh] rounded-xl border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <h2 className="text-[16px] font-semibold text-[var(--rf-fg)] truncate">{previewTpl.name}</h2>
                <RiskBadge riskClass={previewTpl.riskSummary} />
                <span className="font-mono text-[11px] text-[var(--rf-mut)]">v{previewTpl.templateVersion ?? '1.0.0'}</span>
              </div>
              <button
                type="button"
                onClick={() => setPreviewTpl(null)}
                aria-label="Close preview"
                className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              <p className="text-[13px] text-[var(--rf-mut)]">{previewTpl.description}</p>
              {previewTpl.notes && (
                <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 text-[12px] text-[var(--rf-fg)]">
                  {previewTpl.notes}
                </div>
              )}

              <TemplateMiniCanvas template={previewTpl} />

              <div>
                <h3 className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)] mb-2">
                  Nodes &amp; configured options ({previewTpl.nodes.length})
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {previewTpl.nodes.map((n) => (
                    <div
                      key={n.id}
                      className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 text-[11.5px]"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono">
                        <span className="font-semibold text-[var(--rf-fg)]">{n.data.label}</span>
                        <span className="text-[10px] text-[var(--rf-mut)]">{n.data.type}</span>
                      </div>
                      <div className="mt-1 font-mono text-[10.5px] text-[var(--rf-mut)] truncate">
                        {Object.entries(n.data.config)
                          .slice(0, 4)
                          .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
                          .join(' · ') || 'default options'}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[var(--rf-line)] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPreviewTpl(null)}
                className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const t = previewTpl;
                  setPreviewTpl(null);
                  openUseModal(t);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium"
              >
                Use this template
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* USE TEMPLATE MODAL */}
      {useTpl && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Configure ${useTpl.name}`}
          data-testid="use-template-modal"
        >
          <div className="w-full max-w-xl max-h-[90vh] rounded-xl border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-3">
              <h2 className="text-[15.5px] font-semibold text-[var(--rf-fg)]">
                Create workflow from {useTpl.name}
              </h2>
              <button
                type="button"
                onClick={() => setUseTpl(null)}
                aria-label="Close create modal"
                className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3.5">
              {/* Missing tools banner */}
              {missingToolsForUse.length > 0 && selectedServerForUse && (
                <div
                  data-testid="use-template-missing-tools-banner"
                  className="rounded-md border border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 p-3 space-y-2 text-[12px]"
                >
                  <div className="flex items-start gap-2 text-[var(--rf-warn)]">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <strong>{missingToolsForUse.length} missing tool(s)</strong> on{' '}
                      <span className="font-mono">{selectedServerForUse.name}</span>:{' '}
                      <span className="font-mono">{missingToolsForUse.join(', ')}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={installingTools}
                    onClick={() => void handleInstallMissingTools()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[var(--rf-warn)] text-[#0a0f14] text-[11.5px] font-semibold disabled:opacity-50"
                  >
                    <Wrench className="w-3 h-3" aria-hidden="true" />
                    {installingTools ? 'Installing…' : `Install missing tools on ${selectedServerForUse.name}`}
                  </button>
                </div>
              )}

              {/* Missing API keys banner */}
              {missingKeysForUse.length > 0 && (
                <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 flex items-center justify-between gap-2 text-[12px]">
                  <span className="text-[var(--rf-mut)]">
                    Optional/required API keys not set:{' '}
                    <span className="font-mono text-[var(--rf-fg)]">{missingKeysForUse.join(', ')}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setUseTpl(null);
                      setView('settings');
                    }}
                    className="shrink-0 text-[11.5px] font-medium text-[var(--rf-accent)] hover:underline"
                  >
                    Add keys
                  </button>
                </div>
              )}

              <label className="block text-[12px] font-medium text-[var(--rf-mut)]">
                Workflow name
                <input
                  type="text"
                  value={useName}
                  onChange={(e) => setUseName(e.target.value)}
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 text-[13px] text-[var(--rf-fg)]"
                />
              </label>

              <label className="block text-[12px] font-medium text-[var(--rf-mut)]">
                Target domain(s) or CIDR (one per line)
                <textarea
                  rows={2}
                  value={useTargets}
                  onChange={(e) => setUseTargets(e.target.value)}
                  placeholder="example.com"
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
                />
              </label>

              <label className="block text-[12px] font-medium text-[var(--rf-mut)]">
                Out-of-scope exclusions (optional, one per line)
                <textarea
                  rows={2}
                  value={useOutOfScope}
                  onChange={(e) => setUseOutOfScope(e.target.value)}
                  placeholder="admin.example.com"
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12px] text-[var(--rf-fg)]"
                />
              </label>

              <label className="block text-[12px] font-medium text-[var(--rf-mut)]">
                Execution server (BYOS)
                <select
                  value={useServerId}
                  onChange={(e) => setUseServerId(e.target.value)}
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
                >
                  <option value="">Leave unbound (assign later)</option>
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.host})
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-2 text-[12px] text-[var(--rf-fg)] cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={usePassiveOnly}
                  onChange={(e) => setUsePassiveOnly(e.target.checked)}
                  className="rounded border-[var(--rf-line)] accent-[var(--rf-accent)]"
                />
                <span>Start with Passive-only run mode ON (skips active-light &amp; third-party nodes)</span>
              </label>
            </div>

            <div className="px-5 py-3 border-t border-[var(--rf-line)] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setUseTpl(null)}
                className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={creating || !useName.trim()}
                onClick={() => void handleConfirmUseTemplate()}
                data-testid="confirm-use-template-btn"
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium disabled:opacity-50"
              >
                {creating ? 'Creating…' : 'Create & open workflow'}
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SAVE WORKFLOW AS TEMPLATE MODAL */}
      {saveModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Save workflow as template"
        >
          <div className="w-full max-w-md rounded-xl border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Save current workflow as template</h2>
              <button type="button" onClick={() => setSaveModalOpen(false)} aria-label="Close" className="text-[var(--rf-mut)]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-[12px] text-[var(--rf-mut)]">
                Targets, server bindings, authorization timestamps, and webhook endpoints are automatically stripped before saving.
              </p>
              <label className="block text-[12px] text-[var(--rf-mut)]">
                Template name
                <input
                  type="text"
                  value={saveName}
                  onChange={(e) => setSaveName(e.target.value)}
                  className="mt-1 block w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--rf-fg)]"
                />
              </label>
              <label className="block text-[12px] text-[var(--rf-mut)]">
                Description
                <textarea
                  rows={2}
                  value={saveDesc}
                  onChange={(e) => setSaveDesc(e.target.value)}
                  className="mt-1 block w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--rf-fg)]"
                />
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="block text-[12px] text-[var(--rf-mut)]">
                  Category
                  <input
                    type="text"
                    value={saveCat}
                    onChange={(e) => setSaveCat(e.target.value)}
                    className="mt-1 block w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--rf-fg)]"
                  />
                </label>
                <label className="block text-[12px] text-[var(--rf-mut)]">
                  Difficulty
                  <select
                    value={saveDiff}
                    onChange={(e) => setSaveDiff(e.target.value as 'beginner' | 'intermediate' | 'advanced')}
                    className="mt-1 block w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--rf-fg)]"
                  >
                    <option value="beginner">Beginner</option>
                    <option value="intermediate">Intermediate</option>
                    <option value="advanced">Advanced</option>
                  </select>
                </label>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-[var(--rf-line)] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSaveModalOpen(false)}
                className="px-3 py-1.5 rounded border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveCurrentWorkflowAsTemplate}
                className="px-3.5 py-1.5 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium"
              >
                Save template
              </button>
            </div>
          </div>
        </div>
      )}

      {/* IMPORT TEMPLATE JSON MODAL */}
      {importModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Import template JSON"
          data-testid="import-template-modal"
        >
          <div className="w-full max-w-2xl max-h-[90vh] rounded-xl border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between">
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Import template JSON</h2>
              <button type="button" onClick={() => setImportModalOpen(false)} aria-label="Close" className="text-[var(--rf-mut)]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3">
              <p className="text-[12px] text-[var(--rf-mut)]">
                Max 256 KiB. Validated strictly against the ReconFlow template schema: unknown node types, unknown options, Nuclei safeMode=false, pre-enabled third-party nodes, and out-of-range rates are rejected.
              </p>
              <textarea
                rows={7}
                value={importRaw}
                onChange={(e) => handleValidateImport(e.target.value)}
                placeholder='Paste a ReconFlow template JSON (schemaVersion: 1)...'
                aria-label="Template JSON input"
                className="w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 font-mono text-[11.5px] text-[var(--rf-fg)]"
              />

              {importResult && !importResult.ok && (
                <div className="rounded-md border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 p-3 space-y-1 text-[12px] text-[var(--rf-bad)]">
                  <div className="font-semibold">Template rejected:</div>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {importResult.errors.slice(0, 6).map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {importResult?.ok && importResult.template && (
                <div className="rounded-md border border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 p-3 text-[12px] text-[var(--rf-ok)] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    Valid template: <strong>{importResult.template.name}</strong> ({importResult.template.nodes.length} nodes)
                  </span>
                </div>
              )}

              {importResult && importResult.jsNodesToReview.length > 0 && (
                <div className="rounded-md border border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 p-3 space-y-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--rf-warn)]">
                    <Code2 className="w-4 h-4" aria-hidden="true" />
                    JavaScript node code review required ({importResult.jsNodesToReview.length})
                  </div>
                  {importResult.jsNodesToReview.map((js) => (
                    <div key={js.id} className="space-y-1">
                      <div className="font-mono text-[11px] text-[var(--rf-fg)]">{js.label}</div>
                      <pre className="max-h-32 overflow-auto rounded bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2 font-mono text-[10.5px]">
                        {js.code}
                      </pre>
                    </div>
                  ))}
                  <label className="flex items-center gap-2 text-[12px] text-[var(--rf-fg)] cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={jsReviewChecked}
                      onChange={(e) => setJsReviewChecked(e.target.checked)}
                      className="rounded border-[var(--rf-line)] accent-[var(--rf-accent)]"
                    />
                    <span>I have reviewed the JavaScript code above and approve importing this template.</span>
                  </label>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-[var(--rf-line)] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                className="px-3 py-1.5 rounded border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  !importResult?.ok ||
                  (importResult.jsNodesToReview.length > 0 && !jsReviewChecked)
                }
                onClick={handleConfirmImport}
                className="px-3.5 py-1.5 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium disabled:opacity-40"
              >
                Import template
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
