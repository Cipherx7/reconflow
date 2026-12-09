import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { db } from '../../server/db';
import { startWorkflowRun } from '../../server/engine';
import { SshTransport } from '../../server/transport';
import {
  buildFullManualSetupScript,
  buildGoInstallScript,
  buildToolInstallScript,
  buildToolUninstallScript,
} from '../onboardingLogic';
import {
  DEFAULT_RUNS_FILTER_STATE,
  formatLocalTime,
  formatRunDuration,
  formatUnambiguousDate,
  matchesTimeOfDayWindow,
  parseRunsFilterFromSearchParams,
  RunsQueryInputSchema,
  serializeRunsFilterToSearchParams,
} from '../runsQuery';
import {
  buildPostInstallEnvCheckSnippet,
  classifyToolInstallScope,
  evaluateToolUninstallSafety,
  isProjectDiscoveryHttpx,
  planRepairInstall,
  upsertUserStandardPathBlock,
} from '../toolInstallPaths';
import type { RunRecord, WorkflowGraph } from '../types';

// ---------------------------------------------------------------------------
// PART A: Normal Manual Tool Installation & Repair Tests
// ---------------------------------------------------------------------------

test('Part A: Full (root/sudo) install recipes use standard system locations and NEVER ReconFlow directories', () => {
  const goScript = buildGoInstallScript({ mode: 'full', useSudo: true });
  assert.ok(goScript.includes('/usr/local/go'));
  assert.ok(goScript.includes('/etc/profile.d/go.sh'));
  assert.ok(goScript.includes('/usr/local/bin/go'));
  assert.ok(!goScript.includes('~/reconflow'));
  assert.ok(!goScript.includes('/var/lib/reconflow-agent'));

  for (const bin of ['subfinder', 'amass', 'gau', 'nuclei', 'httpx'] as const) {
    const plan = buildToolInstallScript(bin, { mode: 'full', useSudo: true });
    assert.equal(plan.scope, 'system');
    assert.equal(plan.expectedBinaryPath, `/usr/local/bin/${bin}`);
    assert.ok(plan.primaryScript.includes(`/usr/local/bin/${bin}`));
    assert.ok(!plan.primaryScript.includes(`reconflow/bin/${bin}`), `${bin} must not install under reconflow/bin`);
    assert.ok(!plan.primaryScript.includes('/var/lib/reconflow-agent'), `${bin} must not install under /var/lib/reconflow-agent`);
    if (bin === 'amass') {
      assert.ok(plan.primaryScript.includes('CGO_ENABLED=0'), 'amass must build with CGO_ENABLED=0');
    }
  }

  for (const bin of ['dnsrecon', 'theHarvester'] as const) {
    const plan = buildToolInstallScript(bin, { mode: 'full', useSudo: true });
    assert.equal(plan.scope, 'system');
    assert.equal(plan.expectedBinaryPath, `/usr/local/bin/${bin}`);
    assert.ok(plan.primaryScript.includes(`/opt/${bin}`));
    assert.ok(plan.primaryScript.includes(`/usr/local/bin/${bin}`));
    assert.ok(!plan.primaryScript.includes('reconflow/tools'));
    assert.ok(!plan.primaryScript.includes(`reconflow/bin/${bin}`));
  }

  const manualFull = buildFullManualSetupScript({
    mode: 'full',
    packageManager: 'apt',
    selectedTools: ['go', 'subfinder', 'nuclei', 'dnsrecon', 'theHarvester'],
  });
  assert.ok(!manualFull.includes('$HOME/reconflow/bin/subfinder'));
  assert.ok(!manualFull.includes('$HOME/reconflow/tools'));
});

test('Part A: User-only install recipes use standard ~/.local/go, ~/go/bin, ~/.local/share, ~/.local/bin with idempotent PATH', () => {
  const goScript = buildGoInstallScript({ mode: 'user_only', useSudo: false });
  assert.ok(goScript.includes('$HOME/.local/go'));
  assert.ok(goScript.includes('.profile'));
  assert.ok(goScript.includes('.bashrc'));

  const subfinderUser = buildToolInstallScript('subfinder', { mode: 'user_only', useSudo: false });
  assert.equal(subfinderUser.scope, 'user');
  assert.equal(subfinderUser.expectedBinaryPath, '$HOME/go/bin/subfinder');

  const dnsUser = buildToolInstallScript('dnsrecon', { mode: 'user_only', useSudo: false });
  assert.equal(dnsUser.scope, 'user');
  assert.equal(dnsUser.expectedBinaryPath, '$HOME/.local/bin/dnsrecon');
  assert.ok(dnsUser.primaryScript.includes('$HOME/.local/share/dnsrecon'));
  assert.ok(!dnsUser.primaryScript.includes('$HOME/reconflow/bin/dnsrecon'));

  // Idempotent PATH block writer: running twice produces identical output with zero duplicates
  const once = upsertUserStandardPathBlock('# existing bashrc\nexport EDITOR=vim\n');
  assert.equal(once.changed, true);
  const twice = upsertUserStandardPathBlock(once.content);
  assert.equal(twice.changed, false);
  assert.equal(once.content, twice.content);
  assert.equal(twice.content.split('# >>> ReconFlow standard user PATH >>>').length - 1, 1);
  assert.ok(twice.content.includes('$HOME/.local/go/bin:$HOME/go/bin:$HOME/.local/bin'));
});

test('Part A: Scope classifier, ProjectDiscovery httpx verifier, manifest-gated uninstall, and Repair install planner', () => {
  assert.equal(classifyToolInstallScope('/usr/local/bin/subfinder'), 'system');
  assert.equal(classifyToolInstallScope('/opt/dnsrecon/bin'), 'system');
  assert.equal(classifyToolInstallScope('/home/alice/go/bin/subfinder'), 'user');
  assert.equal(classifyToolInstallScope('/home/alice/.local/bin/dnsrecon'), 'user');
  assert.equal(classifyToolInstallScope('/home/alice/reconflow/bin/dnsrecon'), 'legacy');
  assert.equal(classifyToolInstallScope('/var/lib/reconflow-agent/bin/subfinder'), 'legacy');

  assert.equal(isProjectDiscoveryHttpx('[INF] Current Version: v1.6.10 (projectdiscovery)'), true);
  assert.equal(isProjectDiscoveryHttpx('Usage: httpx [OPTIONS] URL\nPython HTTP client'), false);

  const managedSafety = evaluateToolUninstallSafety('subfinder', {
    installed: true,
    version: 'v2.7.0',
    path: '/usr/local/bin/subfinder',
    checkedAt: new Date().toISOString(),
    managedByReconFlow: true,
  });
  assert.equal(managedSafety.requiresUnmanagedConfirmation, false);

  const unmanagedSafety = evaluateToolUninstallSafety('subfinder', {
    installed: true,
    version: 'v2.7.0',
    path: '/usr/local/bin/subfinder',
    checkedAt: new Date().toISOString(),
    managedByReconFlow: false,
  });
  assert.equal(unmanagedSafety.requiresUnmanagedConfirmation, true);
  assert.match(unmanagedSafety.warningMessage, /already installed|unmanaged/i);

  const repairPlan = planRepairInstall(
    {
      subfinder: { installed: true, version: 'v2.7.0', path: '/var/lib/reconflow-agent/bin/subfinder', checkedAt: new Date().toISOString() },
      nuclei: { installed: true, version: 'v3.4.1', path: '/usr/local/bin/nuclei', checkedAt: new Date().toISOString() },
      dnsrecon: { installed: true, version: '1.3.1', path: '/home/ubuntu/reconflow/bin/dnsrecon', checkedAt: new Date().toISOString() },
    },
    'system',
  );
  assert.equal(repairPlan.hasLegacyTools, true);
  assert.deepEqual(
    repairPlan.legacyTools.map((t) => t.tool).sort(),
    ['dnsrecon', 'subfinder'],
  );

  const uninstallSys = buildToolUninstallScript({
    toolId: 'dnsrecon',
    installedPath: '/usr/local/bin/dnsrecon',
    useSudo: true,
  });
  assert.ok(uninstallSys.includes('/usr/local/bin/dnsrecon'));
  assert.ok(uninstallSys.includes('/opt/dnsrecon'));
});

// ---------------------------------------------------------------------------
// PART B: Runs Page Filters, Timezones, URL Sync, Early Preflight & 10k Benchmark
// ---------------------------------------------------------------------------

test('Part B: Runs date/time formatting, duration formatting, timezone time-window filtering, and URL query sync', () => {
  const iso = '2026-12-08T10:15:30.000Z';
  assert.equal(formatUnambiguousDate(iso, 'UTC'), '08 Dec 2026');
  assert.equal(formatLocalTime(iso, 'UTC'), '10:15:30');
  assert.equal(formatLocalTime(iso, 'Asia/Kolkata'), '15:45:30');
  assert.equal(formatLocalTime(iso, 'America/New_York'), '05:15:30');

  assert.equal(formatRunDuration(40), '0.04 s');
  assert.equal(formatRunDuration(192_000), '3 m 12 s');
  assert.equal(formatRunDuration(8_040_000), '2 h 14 m');

  assert.equal(matchesTimeOfDayWindow(iso, '15:00', '16:00', 'Asia/Kolkata'), true);
  assert.equal(matchesTimeOfDayWindow(iso, '09:00', '10:00', 'Asia/Kolkata'), false);
  assert.equal(matchesTimeOfDayWindow(iso, '05:00', '06:00', 'America/New_York'), true);

  const qs = serializeRunsFilterToSearchParams({
    ...DEFAULT_RUNS_FILTER_STATE,
    workflowIds: ['wf-1', 'wf-2'],
    runId: 'run-abcd',
    statuses: ['failed', 'partial'],
    nodeTypes: ['subfinder', 'nuclei'],
    nodeStatus: 'failed',
    datePreset: 'custom',
    startDateFrom: '2026-12-01',
    startDateTo: '2026-12-08',
    startTimeFrom: '09:00',
    startTimeTo: '17:30',
    sort: 'duration',
    order: 'asc',
    limit: 50,
    offset: 100,
  });
  const roundTripped = parseRunsFilterFromSearchParams(qs, 'UTC');
  assert.deepEqual(roundTripped.workflowIds, ['wf-1', 'wf-2']);
  assert.equal(roundTripped.runId, 'run-abcd');
  assert.deepEqual(roundTripped.statuses, ['failed', 'partial']);
  assert.deepEqual(roundTripped.nodeTypes, ['subfinder', 'nuclei']);
  assert.equal(roundTripped.nodeStatus, 'failed');
  assert.equal(roundTripped.sort, 'duration');
  assert.equal(roundTripped.order, 'asc');
  assert.equal(roundTripped.limit, 50);
  assert.equal(roundTripped.offset, 100);
});

test('Part B: Early server preflight fails fast with single run failureReason and marks unstarted nodes skipped', async () => {
  const wsId = `ws-preflight-${Date.now()}`;
  const { server: offlineServer } = db.createAgentServer(wsId, {
    name: 're',
    agentMode: 'allow-installs',
  });

  const now = new Date().toISOString();
  const workflow: WorkflowGraph = {
    id: `wf-preflight-${Date.now()}`,
    workspaceId: wsId,
    name: 'Full Passive Subdomain Recon',
    description: 'Test workflow bound to offline agent',
    scope: {
      inScope: ['example.com'],
      outOfScope: [],
      notes: '',
      authorized: true,
      authorizedAt: now,
      authorizedBy: 'hunter@example.com',
    },
    nodes: [
      { id: 'n-target', type: 'reconNode', position: { x: 0, y: 0 }, data: { type: 'target', label: 'Target', serverId: null, config: { targets: 'example.com' } } },
      { id: 'n-sub', type: 'reconNode', position: { x: 200, y: 0 }, data: { type: 'subfinder', label: 'subfinder', serverId: offlineServer.id, config: {} } },
      { id: 'n-amass', type: 'reconNode', position: { x: 200, y: 120 }, data: { type: 'amass', label: 'amass', serverId: offlineServer.id, config: {} } },
      { id: 'n-nuc', type: 'reconNode', position: { x: 420, y: 0 }, data: { type: 'nuclei', label: 'nuclei', serverId: offlineServer.id, config: {} } },
    ],
    edges: [
      { id: 'e1', source: 'n-target', target: 'n-sub' },
      { id: 'e2', source: 'n-target', target: 'n-amass' },
      { id: 'e3', source: 'n-sub', target: 'n-nuc' },
    ],
    createdAt: now,
    updatedAt: now,
  };
  db.saveWorkflow(wsId, workflow);

  const run = await startWorkflowRun({
    workspaceId: wsId,
    userId: 'usr-test',
    userEmail: 'hunter@example.com',
    graph: workflow,
    trigger: 'manual',
    transport: new SshTransport(),
  });

  const finalRun = db.getRun(wsId, run.id)!;
  assert.equal(finalRun.status, 'failed');
  assert.ok(finalRun.failureReason, 'Run must record a clear run-level failureReason');
  assert.match(finalRun.failureReason, /re/);
  assert.match(finalRun.failureReason, /offline|not connected/i);

  // Unstarted nodes MUST be marked skipped (not unexplained failed with 0.00s and no reason)
  for (const nodeId of ['n-target', 'n-sub', 'n-amass', 'n-nuc']) {
    const nr = finalRun.nodeResults[nodeId];
    assert.ok(nr, `nodeResult for ${nodeId} must exist`);
    assert.equal(nr.status, 'skipped', `${nodeId} should be skipped when server preflight fails`);
    const reasonText = nr.error || nr.progressNote || finalRun.failureReason || '';
    assert.ok(reasonText.length > 0, `${nodeId} should carry a clear skip/failure reason`);
  }
});

test('Part B: Indexed SQLite queryRuns supports all 7 AND filters + EXPLAIN QUERY PLAN + 10,000-row benchmark', () => {
  const wsId = `ws-bench-${Date.now()}`;
  const wfAlpha = 'wf-alpha-recon';
  const wfBeta = 'wf-beta-nuclei';

  const baseTs = Date.parse('2026-12-01T00:00:00.000Z');
  const statuses: Array<RunRecord['status']> = ['done', 'failed', 'stopped', 'done', 'done'];

  const totalSeeded = 10_000;
  // Seed 10,000 runs rapidly in a single transaction via raw SQL for realistic benchmark scale
  const rawDb = (db as unknown as { db: Database.Database }).db;
  const insertRun = rawDb.prepare(`
    INSERT INTO runs (
      id, workspace_id, workflow_id, workflow_name, version_id, version_number,
      status, trigger, transport_mode, progress, counts_json, started_at, finished_at, duration_ms,
      failure_reason, items_count, failed_node_count, ok_node_count, run_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertRunNode = rawDb.prepare(`
    INSERT INTO run_nodes (
      id, run_id, node_id, node_type, node_label, status, server_id, progress,
      started_at, finished_at, exit_code, items_out, error_message, fix_hint, stderr_tail_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const benchTag = Date.now().toString(36);
  const seedTx = rawDb.transaction(() => {
    for (let i = 0; i < totalSeeded; i++) {
      const id = `run-${benchTag}-${i.toString(16).padStart(6, '0')}`;
      const isAlpha = i % 2 === 0;
      const wfId = isAlpha ? wfAlpha : wfBeta;
      const wfName = isAlpha ? 'Full Passive Subdomain Recon' : 'Quick Nuclei Triage';
      const status = statuses[i % statuses.length]!;
      const startMs = baseTs + i * 60_000; // 1 minute apart across ~7 days
      const durationMs = 500 + (i % 120) * 1000;
      const startedAt = new Date(startMs).toISOString();
      const finishedAt = new Date(startMs + durationMs).toISOString();
      const itemsCount = status === 'failed' ? 0 : (i % 45) + 1;
      const isPartial = status === 'failed' && !isAlpha && i % 5 === 1;
      const failedNodeCount = status === 'failed' ? 1 : 0;
      const okNodeCount = isPartial ? 2 : status === 'failed' ? 0 : 2;
      const failReason = isPartial
        ? 'Template timeout on nuclei'
        : status === 'failed'
          ? 'Server "re" is offline.'
          : null;
      const trigger = i % 7 === 0 ? 'schedule' : 'manual';
      const transportMode = i % 3 === 0 ? 'agent' : 'ssh';
      const versionNumber = isAlpha ? 1 : 2;

      const stubNodeResults = isPartial
        ? {
            'n-sub': {
              nodeId: 'n-sub',
              nodeType: 'subfinder',
              nodeLabel: 'subfinder',
              serverId: 'srv-1',
              serverName: 're',
              status: 'done',
              commandPreview: 'subfinder -silent -d example.com',
              startedAt,
              finishedAt,
              durationMs: 250,
              itemCount: 3,
              droppedOutOfScope: 0,
              error: null,
              fixHint: null,
              items: [],
              logs: [],
            },
            'n-nuc': {
              nodeId: 'n-nuc',
              nodeType: 'nuclei',
              nodeLabel: 'nuclei',
              serverId: 'srv-1',
              serverName: 're',
              status: 'failed',
              commandPreview: 'nuclei -silent',
              startedAt,
              finishedAt,
              durationMs: 250,
              itemCount: 0,
              droppedOutOfScope: 0,
              error: 'Template timeout',
              fixHint: null,
              items: [],
              logs: [],
            },
          }
        : {};

      const stubRun = {
        id,
        workspaceId: wsId,
        workflowId: wfId,
        workflowName: wfName,
        versionId: `ver-${versionNumber}`,
        versionNumber,
        status,
        trigger,
        transportMode,
        startedAt,
        finishedAt,
        durationMs,
        failureReason: failReason,
        failedReason: failReason,
        counts: { subdomains: itemsCount, urls: 0, findings: 0, emails: 0 },
        diffCounts: { subdomains: i % 5, urls: 0, findings: 0, emails: 0, totalAdded: i % 5, totalRemoved: 0 },
        nodeResults: stubNodeResults,
        mergedItems: [],
        diff: null,
        totalDroppedOutOfScope: 0,
        graphSnapshot: {
          id: wfId,
          name: wfName,
          description: '',
          nodes: [],
          edges: [],
          scope: { inScope: [], outOfScope: [], notes: '', authorized: true, authorizedAt: startedAt, authorizedBy: 'bench' },
          updatedAt: startedAt,
        },
      };

      insertRun.run(
        id,
        wsId,
        wfId,
        wfName,
        `ver-${versionNumber}`,
        versionNumber,
        status,
        trigger,
        transportMode,
        status === 'done' ? 100 : 0,
        JSON.stringify(stubRun.counts),
        startedAt,
        finishedAt,
        durationMs,
        failReason,
        itemsCount,
        failedNodeCount,
        okNodeCount,
        JSON.stringify(stubRun),
      );

      // Insert 2 run_nodes rows for the first 400 runs + every 20th run to test node join index cleanly
      if (i < 400 || i % 20 === 0) {
        const subStatus = isPartial ? 'done' : status === 'failed' ? 'failed' : 'done';
        insertRunNode.run(
          `${id}:n-sub`,
          id,
          'n-sub',
          'subfinder',
          'subfinder',
          subStatus,
          'srv-1',
          subStatus === 'done' ? 1 : 0,
          startedAt,
          finishedAt,
          subStatus === 'failed' ? 1 : 0,
          subStatus === 'failed' ? 0 : itemsCount,
          subStatus === 'failed' ? 'Server "re" is offline.' : null,
          subStatus === 'failed' ? 'Reconnect agent' : null,
          subStatus === 'failed' ? JSON.stringify(['err: dial timeout']) : '[]',
        );
        if (!isAlpha) {
          insertRunNode.run(
            `${id}:n-nuc`,
            id,
            'n-nuc',
            'nuclei',
            'nuclei',
            isPartial ? 'failed' : status === 'failed' ? 'skipped' : 'done',
            'srv-1',
            isPartial ? 0 : 1,
            startedAt,
            finishedAt,
            isPartial ? 1 : 0,
            0,
            isPartial ? 'Template timeout' : null,
            null,
            '[]',
          );
        }
      }
    }
  });
  seedTx();

  // 1. Verify EXPLAIN QUERY PLAN uses our composite indexes (no full table scan)
  const planByStatus = rawDb
    .prepare(
      `EXPLAIN QUERY PLAN SELECT id FROM runs WHERE workspace_id = ? AND status = ? ORDER BY started_at DESC LIMIT 25`,
    )
    .all(wsId, 'failed') as Array<{ detail: string }>;
  const planByNode = rawDb
    .prepare(
      `EXPLAIN QUERY PLAN SELECT r.id FROM runs r WHERE r.workspace_id = ? AND EXISTS (SELECT 1 FROM run_nodes rn WHERE rn.run_id = r.id AND rn.node_type IN ('subfinder') AND rn.status = 'failed') ORDER BY r.started_at DESC LIMIT 25`,
    )
    .all(wsId) as Array<{ detail: string }>;

  assert.ok(
    planByStatus.some((row) => row.detail.includes('idx_runs_ws_status_started') || row.detail.includes('idx_runs_ws_started')),
    `Expected composite index usage, got: ${JSON.stringify(planByStatus)}`,
  );
  assert.ok(
    planByNode.some((row) => row.detail.includes('idx_run_nodes_run_type_status') || row.detail.includes('idx_run_nodes_type_status_run')),
    `Expected run_nodes composite index usage, got: ${JSON.stringify(planByNode)}`,
  );

  // 2. Benchmark & verify combined filters over 10,000 rows
  const t0 = performance.now();
  const page1 = db.queryRuns(
    wsId,
    RunsQueryInputSchema.parse({
      workflowIds: [wfBeta],
      statuses: ['partial'],
      nodeTypes: ['nuclei'],
      nodeStatus: 'failed',
      startDateFrom: '2026-12-01',
      startDateTo: '2026-12-08',
      tz: 'UTC',
      limit: 25,
      offset: 0,
    }),
  );
  const queryCombinedMs = performance.now() - t0;

  assert.ok(page1.total > 0, 'Expected partial runs with failed nuclei node');
  assert.ok(page1.runs.length <= 25);
  assert.ok(
    page1.runs.every((r) => r.workflowId === wfBeta && r.status === 'failed'),
    'Partial filter must return failed runs where some nodes succeeded and nuclei failed',
  );

  // 3. Run ID substring filter
  const targetId = `run-${benchTag}-000010`;
  const t1 = performance.now();
  const byRunId = db.queryRuns(
    wsId,
    RunsQueryInputSchema.parse({
      runId: `${benchTag}-000010`,
      tz: 'UTC',
      limit: 25,
      offset: 0,
    }),
  );
  const queryByIdMs = performance.now() - t1;
  assert.equal(byRunId.total, 1);
  assert.equal(byRunId.runs[0]?.id, targetId);

  // 4. Time-of-day window filter in Asia/Kolkata
  const t2 = performance.now();
  const byWindow = db.queryRuns(
    wsId,
    RunsQueryInputSchema.parse({
      startDateFrom: '2026-12-01',
      startDateTo: '2026-12-01',
      startTimeFrom: '05:30',
      startTimeTo: '06:30',
      tz: 'Asia/Kolkata',
      limit: 25,
      offset: 0,
    }),
  );
  const queryTimeWindowMs = performance.now() - t2;
  assert.ok(byWindow.total >= 50 && byWindow.total <= 65, `Expected ~61 runs in 1h window, got ${byWindow.total}`);

  // 5. Default paginated page latency across all 10,000 runs
  const t3 = performance.now();
  const defaultPage = db.queryRuns(wsId, RunsQueryInputSchema.parse({ limit: 25, offset: 0, tz: 'UTC' }));
  const queryDefaultMs = performance.now() - t3;
  assert.equal(defaultPage.total, totalSeeded);
  assert.equal(defaultPage.runs.length, 25);
  assert.equal(defaultPage.hasMore, true);

  console.log(
    `[BENCHMARK 10,000 runs] defaultPage=${queryDefaultMs.toFixed(2)}ms | combinedFilter=${queryCombinedMs.toFixed(2)}ms | runIdSearch=${queryByIdMs.toFixed(2)}ms | tzTimeWindow=${queryTimeWindowMs.toFixed(2)}ms`,
  );
  console.log('[EXPLAIN status]', planByStatus.map((r) => r.detail).join(' ; '));
  console.log('[EXPLAIN nodeFilter]', planByNode.map((r) => r.detail).join(' ; '));
  assert.ok(queryDefaultMs < 500, `Default 10k paginated query too slow: ${queryDefaultMs}ms`);

  // Clean up benchmark rows so the dev SQLite file stays lean
  rawDb.prepare('DELETE FROM run_nodes WHERE run_id LIKE ?').run(`run-${benchTag}-%`);
  rawDb.prepare('DELETE FROM runs WHERE workspace_id = ?').run(wsId);
});

test('Part A: allow-installs systemd unit permits install-helper writes (ProtectSystem=no) while recon-only stays strict, and install-helper handles stray dirs & read-only /root', () => {
  const rootDir = process.cwd();
  const installSh = fs.readFileSync(path.join(rootDir, 'scripts/install.sh'), 'utf8');
  const systemdGo = fs.readFileSync(path.join(rootDir, 'apps/agent/internal/systemd/systemd.go'), 'utf8');

  // allow-installs must use ProtectSystem=no (not full/strict) so root-owned install-helper can write /usr/local/bin, /usr/local/go, /opt, /etc/profile.d
  assert.match(installSh, /if \[ "\$MODE" = "allow-installs" \]; then[\s\S]*?PROTECT_SYS="no"[\s\S]*?else[\s\S]*?PROTECT_SYS="strict"/);
  assert.match(systemdGo, /if mode == "allow-installs" \{[\s\S]*?protectSystem = "no"/);
  assert.match(systemdGo, /protectSystem := "strict"/);

  // Both install-helper copies must handle stray directory at /usr/local/bin/<tool>, atomic mv, UV_NO_MODIFY_PATH=1, and UV_CACHE_DIR/UV_PYTHON_INSTALL_DIR outside /root
  for (const [label, src] of [
    ['scripts/install.sh', installSh],
    ['apps/agent/internal/systemd/systemd.go', systemdGo],
  ] as const) {
    assert.ok(src.includes('UV_NO_MODIFY_PATH=1'), `${label} must set UV_NO_MODIFY_PATH=1 for uv installer`);
    assert.ok(src.includes('UV_CACHE_DIR="${UV_TMP}/cache"'), `${label} must keep uv cache in isolated mktemp dir outside read-only /root`);
    assert.ok(src.includes('XDG_CACHE_HOME="${UV_TMP}/cache"'), `${label} must keep XDG_CACHE_HOME outside read-only /root`);
    assert.ok(src.includes('HOME="${UV_TMP}/home"'), `${label} must keep HOME outside read-only /root during uv sync`);
    assert.ok(src.includes('UV_PYTHON_INSTALL_DIR="/opt/uv-python"'), `${label} must keep uv python outside read-only /root`);
    assert.ok(src.includes('if [ -x "/opt/${NAME}/.venv/bin/${ENTRY}" ]; then'), `${label} launcher must exec .venv/bin directly to avoid runtime uv cache locks`);
    assert.ok(src.includes('if [ -d "$TARGET" ] && [ ! -L "$TARGET" ]; then'), `${label} must clean stray directory at /usr/local/bin/<tool>`);
    assert.ok(src.includes('mv -f "${TARGET}.tmp.$$" "$TARGET"'), `${label} must atomically install into /usr/local/bin/<tool>`);
    assert.ok(src.includes('ensure_system_env'), `${label} must configure /etc/profile.d/go.sh with Go and tool PATHs`);
    assert.ok(src.includes('verify_tool_in_env'), `${label} must verify tool is resolvable in login PATH after install`);
  }

  const installerGo = fs.readFileSync(path.join(rootDir, 'apps/agent/internal/installer/installer.go'), 'utf8');
  assert.ok(installerGo.includes('func verifyPostInstallEnvironment'), 'agent installer must verify post-install environment PATH');
  assert.ok(installerGo.includes('.zshrc'), 'agent installer must also update ~/.zshrc when present');
});

test('Part A: post-install environment PATH check detects missing $HOME/go/bin, updates ~/.bashrc & ~/.profile, and verifies command -v subfinder', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-env-check-'));
  try {
    const goBin = path.join(tmpHome, 'go', 'bin');
    fs.mkdirSync(goBin, { recursive: true });
    const fakeSubfinder = path.join(goBin, 'subfinder');
    fs.writeFileSync(fakeSubfinder, '#!/bin/sh\necho "Current Version: v2.17.0"\n', { mode: 0o755 });

    // Start with empty ~/.bashrc and ~/.profile (no $HOME/go/bin in PATH)
    fs.writeFileSync(path.join(tmpHome, '.bashrc'), '# initial bashrc\n', 'utf8');
    fs.writeFileSync(path.join(tmpHome, '.profile'), '# initial profile\n', 'utf8');

    const snippet = buildPostInstallEnvCheckSnippet('subfinder', '$HOME/go/bin/subfinder', 'user', false);
    const out = execFileSync('sh', ['-c', snippet], {
      encoding: 'utf8',
      env: {
        HOME: tmpHome,
        PATH: '/usr/bin:/bin',
      },
    });

    assert.ok(
      out.includes(`Environment PATH check OK: subfinder -> ${fakeSubfinder}`),
      `Expected PATH check OK resolving ${fakeSubfinder}, got:\n${out}`,
    );
    const updatedBashrc = fs.readFileSync(path.join(tmpHome, '.bashrc'), 'utf8');
    const updatedProfile = fs.readFileSync(path.join(tmpHome, '.profile'), 'utf8');
    assert.ok(updatedBashrc.includes('$HOME/go/bin'), '~/.bashrc must include $HOME/go/bin after post-install check');
    assert.ok(updatedProfile.includes('$HOME/go/bin'), '~/.profile must include $HOME/go/bin after post-install check');

    // Also verify buildToolInstallScript wires the env check for both user and system modes
    const userScript = buildToolInstallScript('subfinder', { mode: 'user_only' });
    assert.ok(userScript.primaryScript.includes('Checking environment PATH for subfinder'));
    const sysScript = buildToolInstallScript('subfinder', { mode: 'full', useSudo: true });
    assert.ok(sysScript.primaryScript.includes('Checking environment PATH for subfinder'));
    assert.ok(sysScript.primaryScript.includes('/etc/profile.d/go.sh'));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
