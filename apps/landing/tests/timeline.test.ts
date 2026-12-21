import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAPTERS,
  clamp,
  computeColdOpenState,
  computeListeningState,
  computeNoiseState,
  computeOneWordState,
  computeOsintState,
  computeRemoteState,
  computeTableState,
  computeToolbeltState,
  segment,
} from '../src/lib/timeline';
import {
  LISTENING_SUBDOMAINS,
  MINI_RUN_DATASETS,
  RAW_NOISE_LINES,
  STORY_TABLE_MERGED,
  STORY_TABLE_RAW_DUPLICATES,
} from '../src/lib/demoData';
import * as CONTENT from '../src/content';

test('chapters registry defines all 15 ordered chapters with unique hashes', () => {
  assert.equal(CHAPTERS.length, 15);
  const ids = new Set(CHAPTERS.map((c) => c.id));
  assert.equal(ids.size, 15);
  CHAPTERS.forEach((ch, idx) => {
    assert.equal(ch.index, idx);
  });
});

test('generated catalog reports real AGPL-3.0-only license and non-empty manifests/templates', () => {
  assert.equal(CONTENT.CATALOG.license, 'AGPL-3.0-only');
  assert.equal(CONTENT.CATALOG.toolCount, 48);
  assert.equal(CONTENT.CATALOG.templateCount, 10);
  assert.equal(CONTENT.CATALOG.categoryCount, 14);
  assert.ok(CONTENT.CATALOG.plans.length >= 4);
});

test('timeline helpers clamp and segment deterministically', () => {
  assert.equal(clamp(-0.5), 0);
  assert.equal(clamp(1.7), 1);
  assert.equal(clamp(Number.NaN), 0);
  assert.equal(segment(0.5, 0.25, 0.75), 0.5);
  assert.equal(segment(0.1, 0.25, 0.75), 0);
  assert.equal(segment(0.9, 0.25, 0.75), 1);
});

test('every chapter timeline state is pure and scrub-reversible (0 -> 1 -> 0)', () => {
  const cold0 = computeColdOpenState(0);
  const cold1 = computeColdOpenState(1);
  assert.equal(cold0.typedDomain, '');
  assert.equal(cold1.typedDomain, 'example.com');
  assert.deepEqual(computeColdOpenState(0), cold0);

  const word0 = computeOneWordState(0);
  const wordMid = computeOneWordState(0.5);
  assert.equal(word0.rings[0].opacity, 0);
  assert.ok(wordMid.rings[0].scale > word0.rings[0].scale);
  assert.deepEqual(computeOneWordState(0), word0);

  const list0 = computeListeningState(0, LISTENING_SUBDOMAINS.length);
  const listMid = computeListeningState(0.6, LISTENING_SUBDOMAINS.length);
  const list1 = computeListeningState(1, LISTENING_SUBDOMAINS.length);
  assert.equal(list0.visibleCount, 0);
  assert.ok(listMid.visibleCount > 0 && listMid.visibleCount < LISTENING_SUBDOMAINS.length);
  assert.equal(list1.visibleCount, LISTENING_SUBDOMAINS.length);
  assert.deepEqual(computeListeningState(0, LISTENING_SUBDOMAINS.length), list0);

  const noise0 = computeNoiseState(0);
  const noise1 = computeNoiseState(1);
  assert.equal(noise0.combedRatio, 0);
  assert.equal(noise1.combedRatio, 1);

  assert.equal(computeTableState(0.1).stage, 0);
  assert.equal(computeTableState(0.35).stage, 1);
  assert.equal(computeTableState(0.6).stage, 2);
  assert.equal(computeTableState(0.85).stage, 3);
  assert.equal(computeTableState(0.85).highlightFinding, true);
  assert.equal(computeTableState(0.1).highlightFinding, false);

  const remote0 = computeRemoteState(0, 80);
  const remote1 = computeRemoteState(1, 80);
  assert.equal(remote0.vpsLit, false);
  assert.equal(remote1.vpsLit, true);
  assert.equal(remote1.typedChars, 80);

  assert.equal(computeToolbeltState(1, 8).visibleCount, 8);
  assert.equal(computeOsintState(1, 7).visiblePlanned, 7);
});

test('all demo domains strictly use RFC 2606 / RFC 6761 reserved or fictional hosts', () => {
  const allowedSuffixes = ['.example.com', 'example.com', '.example', '.test'];
  const isReservedHost = (value: string) => {
    const clean = value.replace(/^https?:\/\//, '').split('/')[0] ?? value;
    return allowedSuffixes.some((suffix) => clean === suffix || clean.endsWith(suffix));
  };

  for (const pt of LISTENING_SUBDOMAINS) {
    assert.ok(isReservedHost(pt.host), `Unexpected non-reserved host: ${pt.host}`);
  }

  for (const row of [...STORY_TABLE_RAW_DUPLICATES, ...STORY_TABLE_MERGED]) {
    assert.ok(isReservedHost(row.value), `Unexpected non-reserved table value: ${row.value}`);
  }

  for (const [domain, ds] of Object.entries(MINI_RUN_DATASETS)) {
    assert.ok(isReservedHost(domain), `Unexpected non-reserved target: ${domain}`);
    assert.equal(ds.rows.length, 12, `Expected 12 deterministic rows for ${domain}`);
    const findings = ds.rows.filter((r) => r.isFinding);
    assert.equal(findings.length, 1, `Expected exactly 1 amber finding for ${domain}`);
    for (const row of ds.rows) {
      assert.ok(isReservedHost(row.value), `Unexpected non-reserved MiniRun row: ${row.value}`);
    }
  }

  assert.ok(RAW_NOISE_LINES.length >= 12);
});

test('editorial copy contains zero forbidden marketing buzzwords', () => {
  const forbidden = [
    'revolutionary',
    'seamless',
    'cutting-edge',
    'next-gen',
    'leverage',
    'supercharge',
    'unlock',
    'game-changing',
    'empower',
  ];
  const { CATALOG: _catalog, ...editorial } = CONTENT;
  const serialized = JSON.stringify(editorial).toLowerCase();
  for (const word of forbidden) {
    assert.equal(
      serialized.includes(word),
      false,
      `Forbidden marketing word "${word}" found in content.ts`,
    );
  }
});
