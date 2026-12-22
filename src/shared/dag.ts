import { effectiveRisk } from '../../packages/nodes/risk';
import { hashJsCode } from './envelope';
import { getGeneratedRecipe, sortToolsByDependencyOrder } from './generatedRecipes';
import { computeLayeredLayout } from './layout';
import { checkEdgeCompatibility, getNodeManifest, getNodePlugin } from './nodes';
import { isVersionBelowMin } from './semver';
import type { ServerSummary, WorkflowEdgeInstance, WorkflowGraph, WorkflowNodeInstance } from './types';

export interface DagValidationError {
  code:
    | 'CYCLE'
    | 'UNKNOWN_NODE'
    | 'INCOMPATIBLE_PORTS'
    | 'MISSING_SERVER'
    | 'INVALID_CONFIG'
    | 'INVALID_JS_NODE'
    | 'EMPTY_WORKFLOW'
    | 'MISSING_TARGET_NODE'
    | 'EMPTY_TARGET'
    | 'DISCONNECTED_NODE'
    | 'MISSING_SCOPE'
    | 'EMPTY_SCOPE_TRIGGER'
    | 'MISSING_API_KEY'
    | 'RISKY_OPTION_CONFIRM'
    | 'SERVER_OFFLINE';
  nodeId?: string;
  edgeId?: string;
  message: string;
  fixHint: string;
}

export interface DagValidationWarning {
  code: 'NO_DOWNSTREAM_NODES' | 'TOOL_NOT_INSTALLED' | 'RISKY_OPTION_CONFIRM' | 'MISSING_API_KEY';
  nodeId?: string;
  message: string;
  fixHint: string;
}

export type ValidationGroupCause =
  | 'no_server'
  | 'server_offline'
  | 'tool_not_installed'
  | 'missing_api_key'
  | 'disconnected_node'
  | 'incompatible_connection'
  | 'empty_scope_trigger'
  | 'risky_option_confirm'
  | 'invalid_config'
  | 'invalid_js_node'
  | 'cycle'
  | 'missing_target'
  | 'empty_workflow';

export interface GroupedValidationIssue {
  id: string;
  cause: ValidationGroupCause;
  severity: 'blocking' | 'warning';
  title: string;
  description: string;
  fixHint: string;
  nodeIds: string[];
  edgeIds: string[];
  fixAction?:
    | { type: 'assign_server_bulk' }
    | { type: 'open_servers'; serverId?: string }
    | { type: 'install_tools'; tools: string[]; serverId?: string }
    | { type: 'open_api_keys'; keyIds: string[] }
    | { type: 'open_scope' }
    | { type: 'focus_node'; nodeId: string };
}

export interface DagValidationResult {
  valid: boolean;
  errors: DagValidationError[];
  warnings: DagValidationWarning[];
  issueGroups: GroupedValidationIssue[];
  layers: string[][];
}

export function isJsNodeValidated(config: Record<string, unknown>): {
  status: 'valid' | 'invalid' | 'not_run';
  stale: boolean;
} {
  const code = typeof config.code === 'string' ? config.code : '';
  const state = config.validationState;
  const hash = typeof config.validatedCodeHash === 'string' ? config.validatedCodeHash : '';
  const currentHash = hashJsCode(code);

  if (state === 'invalid') {
    return { status: 'invalid', stale: hash !== currentHash };
  }
  if (state === 'valid' && hash === currentHash) {
    return { status: 'valid', stale: false };
  }
  return { status: 'not_run', stale: Boolean(hash && hash !== currentHash) };
}

function extractTargetEntries(rawTargets: unknown): string[] {
  if (typeof rawTargets !== 'string') return [];
  return rawTargets
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function validateAndPlanDag(
  graph: WorkflowGraph,
  options?: {
    serverIds?: Set<string>;
    servers?: ServerSummary[];
    configuredApiKeyIds?: Set<string>;
    targetNodeIds?: Set<string>;
  },
): DagValidationResult {
  const errors: DagValidationError[] = [];
  const warnings: DagValidationWarning[] = [];
  const isPartialSubgraphRun = Boolean(options?.targetNodeIds);

  const serverMap = new Map<string, ServerSummary>((options?.servers ?? []).map((s) => [s.id, s]));
  const knownServerIds =
    options?.serverIds ?? (options?.servers ? new Set(options.servers.map((s) => s.id)) : undefined);

  const activeNodes = options?.targetNodeIds
    ? graph.nodes.filter((n) => options.targetNodeIds!.has(n.id))
    : graph.nodes;
  const activeIds = new Set(activeNodes.map((n) => n.id));
  const activeEdges = graph.edges.filter((e) => activeIds.has(e.source) && activeIds.has(e.target));

  if (activeNodes.length === 0) {
    errors.push({
      code: 'EMPTY_WORKFLOW',
      message: 'Workflow is blank and has no nodes to run.',
      fixHint: 'Add a Trigger and Target node to initiate the workflow, then connect recon nodes.',
    });
    return {
      valid: false,
      errors,
      warnings,
      issueGroups: [
        {
          id: 'group:empty_workflow',
          cause: 'empty_workflow',
          severity: 'blocking',
          title: 'Workflow has no nodes',
          description: 'Add a Trigger and a Target node to start building your recon pipeline.',
          fixHint: 'Choose a Trigger from the Start picker.',
          nodeIds: [],
          edgeIds: [],
        },
      ],
      layers: [],
    };
  }

  // Full-workflow initiation logic: a Target node is mandatory to seed downstream recon nodes
  const targetNodes = activeNodes.filter((n) => n.data.type === 'target');
  const triggerNodes = activeNodes.filter((n) => n.data.type.startsWith('trigger_'));

  if (!isPartialSubgraphRun && targetNodes.length === 0) {
    errors.push({
      code: 'MISSING_TARGET_NODE',
      message: 'A Target node is required to initiate this workflow.',
      fixHint: 'Add a Target node from the Input section and connect its output to your first recon node.',
    });
  }

  // Check Target nodes: must have targets if targetSource === 'fixed' (default), and scope check if trigger supplies targets
  const scopeInCount = (graph.scope?.inScope ?? []).filter((s) => s.trim().length > 0).length;
  const triggerSuppliesTargets =
    targetNodes.some((t) => t.data.config?.targetSource === 'trigger' || t.data.config?.targetSource === 'both') ||
    triggerNodes.some(
      (t) =>
        (t.data.type === 'trigger_webhook' && Boolean(t.data.config?.allowPayloadTargets)) ||
        t.data.type === 'trigger_telegram' ||
        t.data.type === 'trigger_whatsapp',
    );

  if (!isPartialSubgraphRun && triggerSuppliesTargets && scopeInCount === 0) {
    const affectedIds = [
      ...triggerNodes
        .filter((t) => t.data.type === 'trigger_webhook' || t.data.type === 'trigger_telegram' || t.data.type === 'trigger_whatsapp')
        .map((t) => t.id),
      ...targetNodes
        .filter((t) => t.data.config?.targetSource === 'trigger' || t.data.config?.targetSource === 'both')
        .map((t) => t.id),
    ];
    errors.push({
      code: 'EMPTY_SCOPE_TRIGGER',
      nodeId: affectedIds[0],
      message: 'Workflow accepts targets from a trigger but has an empty in-scope allowlist.',
      fixHint: 'Open Scope settings and add at least one authorized in-scope domain before activating.',
    });
  }

  for (const tNode of targetNodes) {
    const targetSource = String(tNode.data.config?.targetSource ?? 'fixed');
    const entries = extractTargetEntries(tNode.data.config?.targets);
    if (targetSource === 'fixed' && entries.length === 0) {
      errors.push({
        code: 'EMPTY_TARGET',
        nodeId: tNode.id,
        message: `Target node "${tNode.data.label}" has no targets configured.`,
        fixHint: `Select "${tNode.data.label}" and enter at least one authorized domain, IP, or CIDR.`,
      });
    }
  }

  // Tracking buckets for grouped issues
  const missingServerNodeIds: string[] = [];
  const offlineServersById = new Map<
    string,
    { serverId: string; serverName: string; revoked: boolean; nodeIds: string[] }
  >();
  const missingToolsByServer = new Map<
    string,
    { serverId: string; serverName: string; tools: Set<string>; outdated: Set<string>; nodeIds: string[]; isToolbox: boolean }
  >();
  const missingApiKeyNodeIds: string[] = [];
  const missingApiKeyIds = new Set<string>();
  const riskyConfirmNodeIds: string[] = [];
  const riskyConfirmMessages: string[] = [];

  const nodeMap = new Map<string, WorkflowNodeInstance>();
  for (const node of activeNodes) {
    nodeMap.set(node.id, node);
    const plugin = getNodePlugin(node.data.type);
    const manifest = getNodeManifest(node.data.type);
    if (!plugin) {
      errors.push({
        code: 'UNKNOWN_NODE',
        nodeId: node.id,
        message: `Unknown node plugin "${node.data.type}".`,
        fixHint: 'Remove the unrecognized node from the canvas.',
      });
      continue;
    }

    // Validate config with Zod schema
    const parsed = plugin.configSchema.safeParse(node.data.config);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      errors.push({
        code: 'INVALID_CONFIG',
        nodeId: node.id,
        message: `${plugin.label}: ${firstIssue?.path.join('.') || 'config'} — ${firstIssue?.message ?? 'invalid configuration'}`,
        fixHint: `Select "${node.data.label}" in the inspector and correct its settings.`,
      });
    }

    // JavaScript nodes MUST pass test validation before workflow execution can start
    if (node.data.type === 'javascript') {
      const jsState = isJsNodeValidated(node.data.config);
      if (jsState.status !== 'valid') {
        const reason =
          jsState.status === 'invalid'
            ? `JavaScript node "${node.data.label}" failed output validation.`
            : jsState.stale
              ? `JavaScript node "${node.data.label}" was edited since its last test run and must be re-validated.`
              : `JavaScript node "${node.data.label}" has not been tested yet.`;
        errors.push({
          code: 'INVALID_JS_NODE',
          nodeId: node.id,
          message: reason,
          fixHint: `Select "${node.data.label}", click "Open editor", and run a valid test before starting the workflow.`,
        });
      }
    }

    // Validate server binding ONLY for CLI tool nodes (requiresServer === true).
    // Local nodes, triggers, Webhook output, and built-in HTTP nodes (crtsh, shodan_subdomains) never need a server.
    const needsServer = plugin.requiresServer === true && manifest?.executionKind !== 'local' && manifest?.executionKind !== 'builtin-http';
    if (needsServer) {
      const resolvedServerId = node.data.serverId || graph.settings?.defaultServerId || null;
      if (!resolvedServerId) {
        missingServerNodeIds.push(node.id);
        errors.push({
          code: 'MISSING_SERVER',
          nodeId: node.id,
          message: `Node "${node.data.label}" (${plugin.label}) has no server assigned.`,
          fixHint: 'Assign a server on this node, set a Default server in Workflow Settings, or use Fix to assign in bulk.',
        });
      } else if (knownServerIds && !knownServerIds.has(resolvedServerId)) {
        missingServerNodeIds.push(node.id);
        errors.push({
          code: 'MISSING_SERVER',
          nodeId: node.id,
          message: `Node "${node.data.label}" references a server that no longer exists.`,
          fixHint: 'Re-bind this node to an active server or update Default server in Workflow Settings.',
        });
      } else if (serverMap.has(resolvedServerId)) {
        const srv = serverMap.get(resolvedServerId)!;
        const isRevoked = Boolean(srv.agentRevokedAt);
        const isOffline =
          srv.connectionType === 'agent'
            ? isRevoked ||
              srv.agentOnline === false ||
              (srv.agentOnline === undefined && (srv.status === 'offline' || srv.status === 'needs_attention'))
            : srv.status === 'offline' || srv.status === 'needs_attention';
        if (isOffline) {
          let entry = offlineServersById.get(srv.id);
          if (!entry) {
            entry = { serverId: srv.id, serverName: srv.name, revoked: isRevoked, nodeIds: [] };
            offlineServersById.set(srv.id, entry);
          }
          entry.nodeIds.push(node.id);
        }
        if (manifest?.binary) {
          const toolState = (srv.tools ?? srv.installedTools)?.[manifest.binary];
          const recipe = getGeneratedRecipe(manifest.binary);
          const isMissing = Boolean(toolState && toolState.installed === false);
          const isOutdated = Boolean(
            toolState &&
              toolState.installed === true &&
              recipe?.minVersion &&
              isVersionBelowMin(toolState.version, recipe.minVersion),
          );
          if (isMissing || isOutdated) {
            let bucket = missingToolsByServer.get(srv.id);
            if (!bucket) {
              bucket = {
                serverId: srv.id,
                serverName: srv.name,
                tools: new Set<string>(),
                outdated: new Set<string>(),
                nodeIds: [],
                isToolbox: Boolean(srv.isBuiltinToolbox),
              };
              missingToolsByServer.set(srv.id, bucket);
            }
            bucket.nodeIds.push(node.id);
            bucket.tools.add(manifest.binary);
            if (isOutdated) bucket.outdated.add(manifest.binary);
            warnings.push({
              code: 'TOOL_NOT_INSTALLED',
              nodeId: node.id,
              message: isOutdated
                ? `${manifest.binary} (${toolState?.version ?? 'old'}) is below recommended ${recipe?.minVersion} on "${srv.name}".`
                : `${manifest.binary} is not installed on "${srv.name}".`,
              fixHint: srv.isBuiltinToolbox
                ? `Managed by the Kali toolbox image. Upgrade the toolbox image in Servers > Kali toolbox.`
                : isOutdated
                  ? `Update ${manifest.binary} on "${srv.name}" from the inspector or Issues panel.`
                  : `Install ${manifest.binary} on "${srv.name}" from the inspector or Issues panel.`,
            });
          }
        }
      }
    }

    // Check required API keys (only when configuredApiKeyIds is provided by caller)
    if (options?.configuredApiKeyIds && manifest?.requiredApiKeys) {
      const missingRequired = manifest.requiredApiKeys.filter(
        (k) => k.required && !options.configuredApiKeyIds!.has(k.id),
      );
      if (missingRequired.length > 0) {
        missingApiKeyNodeIds.push(node.id);
        for (const k of missingRequired) missingApiKeyIds.add(k.id);
        warnings.push({
          code: 'MISSING_API_KEY',
          nodeId: node.id,
          message: `${node.data.label} requires ${missingRequired.map((k) => k.label).join(', ')}.`,
          fixHint: 'Add the required API key in Settings -> API Keys.',
        });
      }
    }

    // Check risky options that require explicit confirmation (e.g., Nuclei safeMode=false, cloud_enum/s3scanner third-party)
    if (manifest) {
      const riskResult = effectiveRisk(manifest, node.data.config);
      if (riskResult.dangerOverride && node.data.config?.confirmUnsafeNuclei !== true) {
        riskyConfirmNodeIds.push(node.id);
        riskyConfirmMessages.push(`${node.data.label}: ${riskResult.dangerReason ?? riskResult.reasons.join('; ')}`);
        errors.push({
          code: 'RISKY_OPTION_CONFIRM',
          nodeId: node.id,
          message: `${node.data.label}: Safe mode is turned off — explicit confirmation is required before running.`,
          fixHint: `Open "${node.data.label}" in the inspector to re-enable Safe mode or confirm intrusive templates.`,
        });
      }
      if (manifest.offByDefault && node.data.config?.confirmThirdPartyProbe === false) {
        riskyConfirmNodeIds.push(node.id);
        riskyConfirmMessages.push(`${node.data.label}: third-party cloud probe needs confirmation`);
        warnings.push({
          code: 'RISKY_OPTION_CONFIRM',
          nodeId: node.id,
          message: `${node.data.label} probes third-party cloud storage endpoints and requires confirmation before running.`,
          fixHint: `Enable "Confirm third-party probe" on "${node.data.label}" if in scope.`,
        });
      }
    }
  }

  // Validate port compatibility on edges
  for (const edge of activeEdges) {
    const srcNode = nodeMap.get(edge.source);
    const dstNode = nodeMap.get(edge.target);
    if (!srcNode || !dstNode) continue;
    const srcPlugin = getNodePlugin(srcNode.data.type);
    const dstPlugin = getNodePlugin(dstNode.data.type);
    if (!srcPlugin || !dstPlugin) continue;

    const srcPort = srcPlugin.outputs.find((p) => p.id === (edge.sourceHandle ?? 'out')) ?? srcPlugin.outputs[0];
    const dstPort = dstPlugin.inputs.find((p) => p.id === (edge.targetHandle ?? 'in')) ?? dstPlugin.inputs[0];
    if (!srcPort || !dstPort) {
      errors.push({
        code: 'INCOMPATIBLE_PORTS',
        edgeId: edge.id,
        message: `Cannot connect "${srcNode.data.label}" to "${dstNode.data.label}": missing port.`,
        fixHint: 'Remove the invalid connection.',
      });
      continue;
    }

    const edgeCheck = checkEdgeCompatibility(srcPort.type, dstPort.type, {
      sourceNodeType: srcNode.data.type,
      targetNodeType: dstNode.data.type,
      sourceLabel: srcNode.data.label,
      targetLabel: dstNode.data.label,
    });
    if (!edgeCheck.compatible) {
      errors.push({
        code: 'INCOMPATIBLE_PORTS',
        edgeId: edge.id,
        message:
          edgeCheck.reason ??
          `Incompatible ports: ${srcNode.data.label} (${srcPort.type}) -> ${dstNode.data.label} (${dstPort.type}).`,
        fixHint:
          edgeCheck.suggestion ??
          'Insert a Transform/JavaScript node or connect compatible typed ports.',
      });
    }
  }

  // Kahn's topological sort into parallel layers + cycle detection
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const node of activeNodes) {
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }
  for (const edge of activeEdges) {
    adjacency.get(edge.source)?.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  // Reachability from Target nodes: every non-entry, non-trigger node must be fed downstream from a Target node
  if (!isPartialSubgraphRun && targetNodes.length > 0) {
    const reachableFromTarget = new Set<string>();
    const queue: string[] = [];
    for (const t of targetNodes) {
      reachableFromTarget.add(t.id);
      queue.push(t.id);
    }
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nextId of adjacency.get(cur) ?? []) {
        if (!reachableFromTarget.has(nextId)) {
          reachableFromTarget.add(nextId);
          queue.push(nextId);
        }
      }
    }

    for (const node of activeNodes) {
      const plugin = getNodePlugin(node.data.type);
      if (!plugin) continue;
      // Triggers and Target nodes are valid entry points
      if (plugin.isTrigger || node.data.type === 'target' || plugin.inputs.length === 0) continue;
      if (!reachableFromTarget.has(node.id)) {
        const incomingCount = activeEdges.filter((e) => e.target === node.id).length;
        errors.push({
          code: 'DISCONNECTED_NODE',
          nodeId: node.id,
          message:
            incomingCount === 0
              ? `Node "${node.data.label}" has no upstream input and cannot run.`
              : `Node "${node.data.label}" is not reachable from any Target node.`,
          fixHint: `Connect a Target node (or an upstream node fed by Target) into "${node.data.label}".`,
        });
      }
    }

    // Helpful warning if the user only placed Trigger/Target nodes with no downstream recon steps yet
    const nonEntryCount = activeNodes.filter((n) => !n.data.type.startsWith('trigger_') && n.data.type !== 'target').length;
    if (nonEntryCount === 0) {
      warnings.push({
        code: 'NO_DOWNSTREAM_NODES',
        nodeId: targetNodes[0]?.id,
        message: 'Target node has no downstream recon nodes connected yet.',
        fixHint: 'Connect subfinder, amass, dnsrecon, or another tool node to run reconnaissance.',
      });
    }
  }

  const layers: string[][] = [];
  let visited = 0;
  let frontier = activeNodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0).map((n) => n.id);

  while (frontier.length > 0) {
    layers.push(frontier);
    visited += frontier.length;
    const next: string[] = [];
    for (const id of frontier) {
      for (const target of adjacency.get(id) ?? []) {
        const deg = (inDegree.get(target) ?? 1) - 1;
        inDegree.set(target, deg);
        if (deg === 0) next.push(target);
      }
    }
    frontier = next;
  }

  if (visited !== activeNodes.length) {
    errors.push({
      code: 'CYCLE',
      message: 'Workflow contains a cycle and cannot be executed as a DAG.',
      fixHint: 'Remove the circular edge so data flows strictly from Input to Output.',
    });
  }

  // Build grouped validation issues (one group per root cause)
  const issueGroups: GroupedValidationIssue[] = [];

  if (missingServerNodeIds.length > 0) {
    issueGroups.push({
      id: 'group:no_server',
      cause: 'no_server',
      severity: 'blocking',
      title:
        missingServerNodeIds.length === 1
          ? '1 node has no server assigned'
          : `${missingServerNodeIds.length} nodes have no server assigned`,
      description:
        'Tool nodes execute on your own server. Pick a server to apply to all unassigned nodes at once, or bind individual nodes in the inspector.',
      fixHint: 'Click Fix to assign a server to all unassigned nodes.',
      nodeIds: missingServerNodeIds,
      edgeIds: [],
      fixAction: { type: 'assign_server_bulk' },
    });
  }

  // Emit workflow-scoped offline server issues (intentionally no nodeId on errors so individual nodes stay clean)
  for (const offline of offlineServersById.values()) {
    const title = offline.revoked
      ? `Server "${offline.serverName}" has been revoked`
      : `Server "${offline.serverName}" is offline`;
    const fixHint = offline.revoked
      ? `Re-enroll "${offline.serverName}" in Servers or switch affected nodes to an online server.`
      : `Start the agent or bring "${offline.serverName}" online in Servers, or switch to an online server.`;
    errors.push({
      code: 'SERVER_OFFLINE',
      message: `${title}.`,
      fixHint,
    });
    issueGroups.push({
      id: `group:server_offline:${offline.serverId}`,
      cause: 'server_offline',
      severity: 'blocking',
      title,
      description: `${offline.nodeIds.length} ${offline.nodeIds.length === 1 ? 'node uses' : 'nodes use'} "${offline.serverName}".`,
      fixHint,
      nodeIds: offline.nodeIds,
      edgeIds: [],
      fixAction: { type: 'open_servers', serverId: offline.serverId },
    });
  }

  for (const bucket of missingToolsByServer.values()) {
    const orderedTools = sortToolsByDependencyOrder(Array.from(bucket.tools));
    const nodeCount = bucket.nodeIds.length;
    const onlyOutdated = orderedTools.every((t) => bucket.outdated.has(t));
    issueGroups.push({
      id: `group:tool_not_installed:${bucket.serverId}`,
      cause: 'tool_not_installed',
      severity: 'warning',
      title: onlyOutdated
        ? `Tool update available on ${bucket.serverName}: ${nodeCount} ${nodeCount === 1 ? 'node' : 'nodes'}`
        : `Tool not installed on ${bucket.serverName}: ${nodeCount} ${nodeCount === 1 ? 'node' : 'nodes'}`,
      description: `Missing or outdated (in install order): ${orderedTools.join(', ')}.`,
      fixHint: bucket.isToolbox
        ? 'Managed by the Kali toolbox image. Upgrade the toolbox container in Servers > Kali toolbox.'
        : `Click Fix to install ${orderedTools.join(', ')} sequentially in dependency order on "${bucket.serverName}".`,
      nodeIds: bucket.nodeIds,
      edgeIds: [],
      fixAction: bucket.isToolbox
        ? undefined
        : { type: 'install_tools', tools: orderedTools, serverId: bucket.serverId },
    });
  }

  if (missingApiKeyNodeIds.length > 0) {
    const keyIds = Array.from(missingApiKeyIds);
    issueGroups.push({
      id: 'group:missing_api_key',
      cause: 'missing_api_key',
      severity: 'warning',
      title:
        keyIds.length === 1
          ? '1 required API key is not configured'
          : `${keyIds.length} required API keys are not configured`,
      description: `Nodes need workspace API keys (${keyIds.join(', ')}) to query their provider APIs.`,
      fixHint: 'Add missing keys in Settings -> API Keys.',
      nodeIds: missingApiKeyNodeIds,
      edgeIds: [],
      fixAction: { type: 'open_api_keys', keyIds },
    });
  }

  const emptyScopeTriggerErrors = errors.filter((e) => e.code === 'EMPTY_SCOPE_TRIGGER');
  if (emptyScopeTriggerErrors.length > 0) {
    issueGroups.push({
      id: 'group:empty_scope_trigger',
      cause: 'empty_scope_trigger',
      severity: 'blocking',
      title: 'Trigger supplies targets but workflow Scope is empty',
      description:
        'A workflow that accepts targets from a Webhook or Chat trigger cannot be activated until at least one in-scope domain is configured.',
      fixHint: 'Open Scope settings and add your authorized target domains.',
      nodeIds: emptyScopeTriggerErrors.map((e) => e.nodeId).filter((id): id is string => Boolean(id)),
      edgeIds: [],
      fixAction: { type: 'open_scope' },
    });
  }

  if (riskyConfirmNodeIds.length > 0) {
    const isBlocking = errors.some((e) => e.code === 'RISKY_OPTION_CONFIRM');
    issueGroups.push({
      id: 'group:risky_option_confirm',
      cause: 'risky_option_confirm',
      severity: isBlocking ? 'blocking' : 'warning',
      title:
        riskyConfirmNodeIds.length === 1
          ? '1 node has a high-risk option needing confirmation'
          : `${riskyConfirmNodeIds.length} nodes have risky options needing confirmation`,
      description: riskyConfirmMessages.join(' · '),
      fixHint: 'Inspect the highlighted node to confirm or revert to safe defaults.',
      nodeIds: riskyConfirmNodeIds,
      edgeIds: [],
      fixAction: riskyConfirmNodeIds[0] ? { type: 'focus_node', nodeId: riskyConfirmNodeIds[0] } : undefined,
    });
  }

  const disconnectedErrors = errors.filter((e) => e.code === 'DISCONNECTED_NODE');
  if (disconnectedErrors.length > 0) {
    const nodeIds = disconnectedErrors.map((e) => e.nodeId).filter((id): id is string => Boolean(id));
    issueGroups.push({
      id: 'group:disconnected_node',
      cause: 'disconnected_node',
      severity: 'blocking',
      title:
        nodeIds.length === 1
          ? '1 node is not connected to a Target'
          : `${nodeIds.length} nodes are not connected to a Target`,
      description: 'Connect these nodes downstream of a Target node so they receive in-scope inputs.',
      fixHint: 'Draw an edge from an upstream node into each disconnected node.',
      nodeIds,
      edgeIds: [],
      fixAction: nodeIds[0] ? { type: 'focus_node', nodeId: nodeIds[0] } : undefined,
    });
  }

  const edgeErrors = errors.filter((e) => e.code === 'INCOMPATIBLE_PORTS');
  if (edgeErrors.length > 0) {
    issueGroups.push({
      id: 'group:incompatible_connection',
      cause: 'incompatible_connection',
      severity: 'blocking',
      title:
        edgeErrors.length === 1
          ? '1 incompatible connection'
          : `${edgeErrors.length} incompatible connections`,
      description: edgeErrors[0]?.message ?? 'Connected ports do not have compatible data types.',
      fixHint: edgeErrors[0]?.fixHint ?? 'Insert an adapter node (such as httpx) or remove the invalid edge.',
      nodeIds: [],
      edgeIds: edgeErrors.map((e) => e.edgeId).filter((id): id is string => Boolean(id)),
    });
  }

  const targetMissingErrors = errors.filter((e) => e.code === 'MISSING_TARGET_NODE' || e.code === 'EMPTY_TARGET');
  if (targetMissingErrors.length > 0) {
    const nodeIds = targetMissingErrors.map((e) => e.nodeId).filter((id): id is string => Boolean(id));
    issueGroups.push({
      id: 'group:missing_target',
      cause: 'missing_target',
      severity: 'blocking',
      title: targetMissingErrors[0]!.message,
      description: targetMissingErrors[0]!.fixHint,
      fixHint: targetMissingErrors[0]!.fixHint,
      nodeIds,
      edgeIds: [],
      fixAction: nodeIds[0] ? { type: 'focus_node', nodeId: nodeIds[0] } : undefined,
    });
  }

  const jsErrors = errors.filter((e) => e.code === 'INVALID_JS_NODE');
  if (jsErrors.length > 0) {
    const nodeIds = jsErrors.map((e) => e.nodeId).filter((id): id is string => Boolean(id));
    issueGroups.push({
      id: 'group:invalid_js_node',
      cause: 'invalid_js_node',
      severity: 'blocking',
      title:
        nodeIds.length === 1
          ? '1 JavaScript node needs test validation'
          : `${nodeIds.length} JavaScript nodes need test validation`,
      description: jsErrors[0]!.message,
      fixHint: jsErrors[0]!.fixHint,
      nodeIds,
      edgeIds: [],
      fixAction: nodeIds[0] ? { type: 'focus_node', nodeId: nodeIds[0] } : undefined,
    });
  }

  const configErrors = errors.filter((e) => e.code === 'INVALID_CONFIG' || e.code === 'UNKNOWN_NODE');
  if (configErrors.length > 0) {
    const nodeIds = configErrors.map((e) => e.nodeId).filter((id): id is string => Boolean(id));
    issueGroups.push({
      id: 'group:invalid_config',
      cause: 'invalid_config',
      severity: 'blocking',
      title:
        configErrors.length === 1
          ? configErrors[0]!.message
          : `${configErrors.length} nodes have invalid settings`,
      description: configErrors.map((e) => e.message).slice(0, 3).join(' · '),
      fixHint: configErrors[0]!.fixHint,
      nodeIds,
      edgeIds: [],
      fixAction: nodeIds[0] ? { type: 'focus_node', nodeId: nodeIds[0] } : undefined,
    });
  }

  const cycleErrors = errors.filter((e) => e.code === 'CYCLE');
  if (cycleErrors.length > 0) {
    issueGroups.push({
      id: 'group:cycle',
      cause: 'cycle',
      severity: 'blocking',
      title: 'Workflow contains a cycle',
      description: cycleErrors[0]!.message,
      fixHint: cycleErrors[0]!.fixHint,
      nodeIds: [],
      edgeIds: [],
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    issueGroups,
    layers,
  };
}

/**
 * Returns the set of node IDs reachable downstream from `startNodeId` (inclusive).
 */
export function getDownstreamSubgraph(
  edges: WorkflowEdgeInstance[],
  startNodeId: string,
): Set<string> {
  const result = new Set<string>([startNodeId]);
  const queue = [startNodeId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const edge of edges) {
      if (edge.source === cur && !result.has(edge.target)) {
        result.add(edge.target);
        queue.push(edge.target);
      }
    }
  }
  return result;
}

/**
 * Returns true if the node type executes as a remote CLI tool on a BYOS server.
 * Local nodes, triggers, Webhook output, and built-in HTTP nodes return false.
 */
export function isServerRequiringNode(nodeType: string): boolean {
  const plugin = getNodePlugin(nodeType);
  const manifest = getNodeManifest(nodeType);
  return Boolean(
    plugin?.requiresServer === true &&
      manifest?.executionKind !== 'local' &&
      manifest?.executionKind !== 'builtin-http',
  );
}

/**
 * Propagates a workflow's default execution server selection onto server-requiring CLI nodes.
 * - When `nextDefaultServerId` is set, all server-requiring CLI nodes receive it so changing the
 *   workflow default server immediately updates the workflow's tool nodes.
 * - When `nextDefaultServerId` is cleared to `null`, nodes that were bound to `previousDefaultServerId`
 *   are reset to `null` while any distinct per-node overrides remain untouched.
 * - Local, trigger, and built-in HTTP nodes always remain `serverId: null`.
 */
export function applyDefaultServerToWorkflowNodes(
  nodes: WorkflowNodeInstance[],
  nextDefaultServerId: string | null,
  previousDefaultServerId: string | null = null,
): WorkflowNodeInstance[] {
  return nodes.map((node) => {
    if (!isServerRequiringNode(node.data.type)) {
      return node;
    }
    if (nextDefaultServerId) {
      if (node.data.serverId === nextDefaultServerId) return node;
      return {
        ...node,
        data: {
          ...node.data,
          serverId: nextDefaultServerId,
        },
      };
    }
    if (previousDefaultServerId && node.data.serverId === previousDefaultServerId) {
      return {
        ...node,
        data: {
          ...node.data,
          serverId: null,
        },
      };
    }
    return node;
  });
}

export interface NodeIssueSummary {
  severity: 'blocking' | 'warning';
  errors: string[];
  warnings: string[];
  /** Ordered list of messages belonging strictly to this node (errors first, then warnings). */
  messages: string[];
  /** Concise single-string summary scoped strictly to this node. */
  tooltip: string;
}

/**
 * Builds a per-node issue map strictly from node-scoped errors and warnings.
 * Never copies workflow-wide grouped issue counts (e.g. "18 nodes have no server assigned")
 * onto an individual node's indicator tooltip.
 */
export function buildPerNodeIssuesMap(
  dagValidation: DagValidationResult | null | undefined,
): Map<string, NodeIssueSummary> {
  const map = new Map<string, NodeIssueSummary>();
  if (!dagValidation) return map;

  const ensureEntry = (nodeId: string, severity: 'blocking' | 'warning'): NodeIssueSummary => {
    let entry = map.get(nodeId);
    if (!entry) {
      entry = { severity, errors: [], warnings: [], messages: [], tooltip: '' };
      map.set(nodeId, entry);
    } else if (severity === 'blocking') {
      entry.severity = 'blocking';
    }
    return entry;
  };

  for (const err of dagValidation.errors) {
    if (!err.nodeId || err.code === 'SERVER_OFFLINE') continue;
    const entry = ensureEntry(err.nodeId, 'blocking');
    if (!entry.errors.includes(err.message)) {
      entry.errors.push(err.message);
    }
  }

  for (const warn of dagValidation.warnings) {
    if (!warn.nodeId) continue;
    const entry = ensureEntry(warn.nodeId, 'warning');
    if (!entry.warnings.includes(warn.message)) {
      entry.warnings.push(warn.message);
    }
  }

  for (const entry of map.values()) {
    entry.messages = [...entry.errors, ...entry.warnings];
    entry.tooltip = entry.messages.join(' · ');
  }

  return map;
}

/**
 * Deterministic left-to-right single-strip layered DAG auto-layout backed by elkjs.
 */
export async function computeAutoLayout(
  nodes: WorkflowNodeInstance[],
  edges: WorkflowEdgeInstance[],
): Promise<WorkflowNodeInstance[]> {
  const res = await computeLayeredLayout(nodes, edges);
  return res.nodes;
}
