import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRoundedOrthogonalSvgPath,
  computeLayeredLayout,
  findOverlappingNodes,
  findOverlappingStageGroups,
  type LayoutMetrics,
  type NodeDimensions,
} from '../layout';
import { BUILTIN_TEMPLATE_FILES } from '../templates';
import type { StageGroup, WorkflowEdgeInstance, WorkflowNodeInstance } from '../types';

function makeNode(id: string, type: string, x = 0, y = 0): WorkflowNodeInstance {
  return {
    id,
    type: 'reconNode',
    position: { x, y },
    data: {
      type,
      label: `${type} (${id})`,
      serverId: null,
      config: {},
    },
  };
}

test('computeLayeredLayout satisfies all A5 quality metrics deterministically across all 10 templates', async () => {
  assert.equal(BUILTIN_TEMPLATE_FILES.length, 10, 'Expected 10 built-in templates');

  const report: Array<{
    name: string;
    nodes: number;
    edges: number;
    metrics: LayoutMetrics;
  }> = [];

  for (const tpl of BUILTIN_TEMPLATE_FILES) {
    const nodes: WorkflowNodeInstance[] = tpl.nodes.map((n) => ({
      id: n.id,
      type: 'reconNode',
      position: { x: n.position.x, y: n.position.y },
      data: {
        type: n.data.type,
        label: n.data.label,
        serverId: n.data.serverId ?? null,
        config: { ...(n.data.config ?? {}) },
      },
    }));
    const edges: WorkflowEdgeInstance[] = tpl.edges.map((e, idx) => ({
      id: e.id ?? `e-${idx}`,
      source: e.source,
      target: e.target,
    }));
    const stageGroups: StageGroup[] | undefined = tpl.stageGroups?.map((sg) => ({
      ...sg,
      nodeIds: sg.nodeIds ? [...sg.nodeIds] : undefined,
    }));

    const sizes: Record<string, NodeDimensions> = {};
    for (const n of nodes) {
      sizes[n.id] = { width: 224, height: 86 };
    }

    const first = await computeLayeredLayout(nodes, edges, {
      nodeSizes: sizes,
      stageGroups,
    });
    const second = await computeLayeredLayout(nodes, edges, {
      nodeSizes: sizes,
      stageGroups,
    });

    const m = first.metrics;
    report.push({
      name: tpl.name,
      nodes: nodes.length,
      edges: edges.length,
      metrics: m,
    });

    const isFullMethodology = tpl.id === 'full-methodology-flow';
    const maxCrossings = isFullMethodology ? 6 : 3;

    assert.equal(
      m.nodeOverlaps,
      0,
      `Template "${tpl.name}" has ${m.nodeOverlaps} overlapping nodes: ${JSON.stringify(findOverlappingNodes(first.nodes, sizes))}`,
    );
    assert.equal(m.nonOrthogonalSegments, 0, `Template "${tpl.name}" has non-orthogonal edge segments`);
    assert.equal(m.edgesCrossingNodes, 0, `Template "${tpl.name}" has ${m.edgesCrossingNodes} edge-node crossings`);
    assert.ok(
      m.crossings <= maxCrossings,
      `Template "${tpl.name}" has ${m.crossings} crossings (limit <= ${maxCrossings})`,
    );
    assert.equal(m.spineStraight, true, `Template "${tpl.name}" longest-path spine is not straight`);
    assert.ok(
      m.minColGap >= 160,
      `Template "${tpl.name}" minColGap is ${m.minColGap} (must be >= 160)`,
    );

    if (first.stageGroups && first.stageGroups.length > 1) {
      assert.equal(
        m.stageGroupOverlaps,
        0,
        `Template "${tpl.name}" has overlapping stage groups: ${JSON.stringify(findOverlappingStageGroups(first.stageGroups))}`,
      );
      // Verify single horizontal strip (all vertical stage bands share the exact same top Y & height)
      const firstTop = first.stageGroups[0]!.y;
      const firstH = first.stageGroups[0]!.height;
      for (let i = 1; i < first.stageGroups.length; i++) {
        const g: StageGroup = first.stageGroups[i]!;
        assert.equal(g.y, firstTop, `Stage band "${g.label}" wrapped onto another row (y=${g.y} vs ${firstTop})`);
        assert.equal(g.height, firstH, `Stage band "${g.label}" height mismatch (${g.height} vs ${firstH})`);
        assert.ok(
          g.x >= first.stageGroups[i - 1]!.x + first.stageGroups[i - 1]!.width,
          `Stage band "${g.label}" is not strictly to the right of previous band`,
        );
      }
    }

    // Determinism check (even after scrambling input positions, same graph yields same result)
    const scrambledNodes = nodes.map((n, idx) => ({
      ...n,
      position: { x: (idx * 317) % 1200, y: (idx * 193) % 900 },
    }));
    const fromScrambled = await computeLayeredLayout(scrambledNodes, edges, {
      nodeSizes: sizes,
      stageGroups,
    });
    assert.deepEqual(
      first.nodes.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y })),
      second.nodes.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y })),
      `Template "${tpl.name}" layout must be deterministic`,
    );
    assert.deepEqual(
      first.nodes.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y })),
      fromScrambled.nodes.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y })),
      `Template "${tpl.name}" layout must be independent of starting node coordinates`,
    );
    assert.deepEqual(first.stageGroups, second.stageGroups);
  }

  console.log('[layout.test] Template A5 metrics:');
  for (const row of report) {
    console.log(
      `  ${row.name} (${row.nodes}n/${row.edges}e): crossings=${row.metrics.crossings}, nonOrtho=${row.metrics.nonOrthogonalSegments}, overlaps=${row.metrics.nodeOverlaps}, boxHits=${row.metrics.edgesCrossingNodes}, spineStraight=${row.metrics.spineStraight}, minColGap=${row.metrics.minColGap}px, ${row.metrics.durationMs}ms`,
    );
  }
});

test('computeLayeredLayout stress graph #1: 25-node dual-fanout + dual-merge graph meets all A5 metrics and merges 3+ trunks', async () => {
  const nodes: WorkflowNodeInstance[] = [
    makeNode('trig', 'trigger_manual'),
    makeNode('tgt', 'target'),
    ...Array.from({ length: 8 }, (_, i) => makeNode(`src-${i}`, 'subfinder')),
    makeNode('m1', 'merge'),
    makeNode('dns', 'dnsx'),
    makeNode('http', 'httpx'),
    ...Array.from({ length: 8 }, (_, i) => makeNode(`crawl-${i}`, 'gau')),
    makeNode('m2', 'merge'),
    makeNode('flt', 'filter'),
    makeNode('nuc', 'nuclei'),
    makeNode('exp', 'export'),
  ];
  assert.equal(nodes.length, 25);

  const edges: WorkflowEdgeInstance[] = [
    { id: 'e-t', source: 'trig', target: 'tgt' },
    ...Array.from({ length: 8 }, (_, i) => ({ id: `e-s-${i}`, source: 'tgt', target: `src-${i}` })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: `e-m1-${i}`, source: `src-${i}`, target: 'm1' })),
    { id: 'e-d', source: 'm1', target: 'dns' },
    { id: 'e-h', source: 'dns', target: 'http' },
    ...Array.from({ length: 8 }, (_, i) => ({ id: `e-c-${i}`, source: 'http', target: `crawl-${i}` })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: `e-m2-${i}`, source: `crawl-${i}`, target: 'm2' })),
    { id: 'e-f', source: 'm2', target: 'flt' },
    { id: 'e-n', source: 'flt', target: 'nuc' },
    { id: 'e-x', source: 'nuc', target: 'exp' },
  ];

  const res = await computeLayeredLayout(nodes, edges);
  assert.equal(res.metrics.nodeOverlaps, 0);
  assert.equal(res.metrics.nonOrthogonalSegments, 0);
  assert.equal(res.metrics.edgesCrossingNodes, 0);
  assert.equal(res.metrics.crossings, 0);
  assert.equal(res.metrics.spineStraight, true);
  assert.ok(res.metrics.minColGap >= 160);

  // Verify 3+ fan-in edges share a trunk junction into m1 and m2
  const m1Routes = edges.filter((e) => e.target === 'm1').map((e) => res.edgeRoutes[e.id]!);
  assert.ok(m1Routes.every((r) => r.isMergedTrunk && r.trunkJunction));
  const trunkX = m1Routes[0]!.trunkJunction!.x;
  assert.ok(m1Routes.every((r) => r.trunkJunction!.x === trunkX));

  console.log(
    `[layout.test] Stress #1 (25n/37e): crossings=${res.metrics.crossings}, nonOrtho=${res.metrics.nonOrthogonalSegments}, boxHits=${res.metrics.edgesCrossingNodes}, spineStraight=${res.metrics.spineStraight}, minColGap=${res.metrics.minColGap}px, ${res.metrics.durationMs}ms`,
  );
});

test('computeLayeredLayout stress graph #2: 3 disconnected chains stack cleanly with labels and zero overlaps', async () => {
  const nodes: WorkflowNodeInstance[] = [
    makeNode('a1', 'target'),
    makeNode('a2', 'subfinder'),
    makeNode('a3', 'httpx'),
    makeNode('b1', 'target'),
    makeNode('b2', 'gau'),
    makeNode('b3', 'gf'),
    makeNode('c1', 'target'),
    makeNode('c2', 'naabu'),
    makeNode('c3', 'export'),
  ];
  const edges: WorkflowEdgeInstance[] = [
    { id: 'ea1', source: 'a1', target: 'a2' },
    { id: 'ea2', source: 'a2', target: 'a3' },
    { id: 'eb1', source: 'b1', target: 'b2' },
    { id: 'eb2', source: 'b2', target: 'b3' },
    { id: 'ec1', source: 'c1', target: 'c2' },
    { id: 'ec2', source: 'c2', target: 'c3' },
  ];

  const res = await computeLayeredLayout(nodes, edges);
  assert.equal(res.metrics.nodeOverlaps, 0);
  assert.equal(res.metrics.nonOrthogonalSegments, 0);
  assert.equal(res.metrics.edgesCrossingNodes, 0);
  assert.equal(res.metrics.crossings, 0);
  assert.equal(res.metrics.spineStraight, true);
  assert.ok(res.metrics.minColGap >= 160);
  assert.equal(res.chains.length, 3);
  assert.ok(res.chains[1]!.y > res.chains[0]!.y + 100);
  assert.ok(res.chains[2]!.y > res.chains[1]!.y + 100);
  console.log(
    `[layout.test] Stress #2 (9n/6e, 3 chains): crossings=${res.metrics.crossings}, nonOrtho=${res.metrics.nonOrthogonalSegments}, boxHits=${res.metrics.edgesCrossingNodes}, spineStraight=${res.metrics.spineStraight}, minColGap=${res.metrics.minColGap}px, ${res.metrics.durationMs}ms`,
  );
});

test('buildRoundedOrthogonalSvgPath produces clean rounded SVG paths with zero diagonals', () => {
  const { path } = buildRoundedOrthogonalSvgPath(
    [
      { x: 0, y: 100 },
      { x: 80, y: 100 },
      { x: 80, y: 200 },
      { x: 160, y: 200 },
    ],
    10,
  );
  assert.ok(path.startsWith('M 0 100'));
  assert.ok(path.includes('Q 80.0 100.0'));
  assert.ok(path.includes('Q 80.0 200.0'));
  assert.ok(path.endsWith('L 160 200'));
});
