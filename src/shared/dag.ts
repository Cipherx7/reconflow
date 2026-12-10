import { hashJsCode } from './envelope';
import { checkEdgeCompatibility, getNodePlugin } from './nodes';
import type { WorkflowEdgeInstance, WorkflowGraph, WorkflowNodeInstance } from './types';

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
    | 'MISSING_SCOPE';
  nodeId?: string;
  edgeId?: string;
  message: string;
  fixHint: string;
}

export interface DagValidationWarning {
  code: 'NO_DOWNSTREAM_NODES';
  nodeId?: string;
  message: string;
  fixHint: string;
}

export interface DagValidationResult {
  valid: boolean;
  errors: DagValidationError[];
  warnings: DagValidationWarning[];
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
  options?: { serverIds?: Set<string>; targetNodeIds?: Set<string> },
): DagValidationResult {
  const errors: DagValidationError[] = [];
  const warnings: DagValidationWarning[] = [];
  const isPartialSubgraphRun = Boolean(options?.targetNodeIds);

  const activeNodes = options?.targetNodeIds
    ? graph.nodes.filter((n) => options.targetNodeIds!.has(n.id))
    : graph.nodes;
  const activeIds = new Set(activeNodes.map((n) => n.id));
  const activeEdges = graph.edges.filter((e) => activeIds.has(e.source) && activeIds.has(e.target));

  if (activeNodes.length === 0) {
    errors.push({
      code: 'EMPTY_WORKFLOW',
      message: 'Workflow is blank and has no nodes to run.',
      fixHint: 'Add a Target node from the Input section to initiate the workflow, then connect recon nodes to it.',
    });
    return { valid: false, errors, warnings, layers: [] };
  }

  // Full-workflow initiation logic: a Target node is mandatory to seed downstream recon nodes
  const targetNodes = activeNodes.filter((n) => n.data.type === 'target');
  if (!isPartialSubgraphRun && targetNodes.length === 0) {
    errors.push({
      code: 'MISSING_TARGET_NODE',
      message: 'A Target node is required to initiate this workflow.',
      fixHint: 'Add a Target node from the Input section and connect its output to your first recon node.',
    });
  }

  // Every Target node must contain at least one domain, IP, or CIDR
  for (const tNode of targetNodes) {
    const entries = extractTargetEntries(tNode.data.config?.targets);
    if (entries.length === 0) {
      errors.push({
        code: 'EMPTY_TARGET',
        nodeId: tNode.id,
        message: `Target node "${tNode.data.label}" has no targets configured.`,
        fixHint: `Select "${tNode.data.label}" and enter at least one authorized domain, IP, or CIDR.`,
      });
    }
  }

  const nodeMap = new Map<string, WorkflowNodeInstance>();
  for (const node of activeNodes) {
    nodeMap.set(node.id, node);
    const plugin = getNodePlugin(node.data.type);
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

    // Validate server binding for tool nodes
    if (plugin.requiresServer) {
      if (!node.data.serverId) {
        errors.push({
          code: 'MISSING_SERVER',
          nodeId: node.id,
          message: `Node "${node.data.label}" (${plugin.label}) has no server assigned.`,
          fixHint: `Select "${node.data.label}" and choose a connected server in the inspector.`,
        });
      } else if (options?.serverIds && !options.serverIds.has(node.data.serverId)) {
        errors.push({
          code: 'MISSING_SERVER',
          nodeId: node.id,
          message: `Node "${node.data.label}" references a server that no longer exists.`,
          fixHint: `Re-bind "${node.data.label}" to an active server in the inspector.`,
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

  // Reachability from Target nodes: every non-entry node must be fed downstream from a Target node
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
      if (!plugin || plugin.inputs.length === 0) continue;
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

    // Helpful warning if the user only placed a Target node with no downstream recon steps yet
    if (activeNodes.length === targetNodes.length) {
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

  return {
    valid: errors.length === 0,
    errors,
    warnings,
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
 * Deterministic left-to-right layered DAG auto-layout for the React Flow canvas.
 */
export function computeAutoLayout(
  nodes: WorkflowNodeInstance[],
  edges: WorkflowEdgeInstance[],
): WorkflowNodeInstance[] {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (adj.has(e.source) && inDegree.has(e.target)) {
      adj.get(e.source)!.push(e.target);
      inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
    }
  }

  const layers: string[][] = [];
  const placed = new Set<string>();
  let frontier = nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0).map((n) => n.id);

  while (frontier.length > 0) {
    layers.push(frontier);
    frontier.forEach((id) => placed.add(id));
    const next: string[] = [];
    for (const id of frontier) {
      for (const dst of adj.get(id) ?? []) {
        const d = (inDegree.get(dst) ?? 1) - 1;
        inDegree.set(dst, d);
        if (d === 0) next.push(dst);
      }
    }
    frontier = next;
  }

  // Append any remaining nodes (e.g. disconnected cycles) in a final column
  const orphans = nodes.filter((n) => !placed.has(n.id)).map((n) => n.id);
  if (orphans.length > 0) layers.push(orphans);

  const COL_GAP = 270;
  const ROW_GAP = 148;
  const posMap = new Map<string, { x: number; y: number }>();

  layers.forEach((col, colIdx) => {
    const totalH = (col.length - 1) * ROW_GAP;
    const startY = Math.max(40, 260 - totalH / 2);
    col.forEach((id, rowIdx) => {
      posMap.set(id, {
        x: 40 + colIdx * COL_GAP,
        y: Math.round(startY + rowIdx * ROW_GAP),
      });
    });
  });

  return nodes.map((n) => ({
    ...n,
    position: posMap.get(n.id) ?? n.position,
  }));
}
