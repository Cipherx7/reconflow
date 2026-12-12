import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { ALL_NODE_MANIFESTS, getNodeManifest } from '../../../packages/nodes/registry';
import { validateNodeManifest } from '../../../packages/nodes/schema';
import { deriveZodSchemaFromManifest } from '../../../packages/nodes/commandBuilder';
import { checkOptionSupport, filterSupportedArgs, parseHelpFlags } from '../../../packages/nodes/versionProbe';
import { validateTypedEdge } from '../../../packages/nodes/edgeValidator';
import { ALLOWLISTED_TOOLS } from '../../../packages/core/agentProtocol';
import type { ItemKind, ReconItem } from '../types';

function mkItem(kind: ItemKind, value: string, source = 'n1'): ReconItem {
  return {
    key: `${kind}:${value.toLowerCase()}`,
    kind,
    value,
    source,
    sources: [source],
    firstSeen: new Date().toISOString(),
    metadata: {},
  };
}

describe('Node Manifest Registry & Part A1 Safety Policy', () => {
  it('validates all 48 registered node manifests (43 recon + 5 triggers) via Zod and verified provenance', () => {
    assert.equal(ALL_NODE_MANIFESTS.length, 48);
    const seen = new Set<string>();
    for (const m of ALL_NODE_MANIFESTS) {
      assert.ok(!seen.has(m.id), `Duplicate manifest id: ${m.id}`);
      seen.add(m.id);
      validateNodeManifest(m);
      assert.match(m.provenance.verifiedOn, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(m.outputSchema.fields.length > 0, `${m.id} must declare outputSchema.fields`);
      assert.ok(m.manDocUrl.length > 0, `${m.id} must declare manDocUrl`);
    }
  });

  it('excludes all Part A1 banned exploitation/evasion tools from registry and allowlist', () => {
    const banned = [
      'dalfox',
      'qsreplace',
      'byp4xx',
      'masscan',
      'cdk',
      'cdk-go',
      'cdk_go',
      'recon_correlator',
      'dnsobserver',
      'reconx',
      'shosubgo',
    ];
    for (const id of banned) {
      assert.equal(getNodeManifest(id), undefined, `Banned tool ${id} must not be registered`);
      assert.ok(!ALLOWLISTED_TOOLS.includes(id as never), `Banned tool ${id} must not be in ALLOWLISTED_TOOLS`);
      assert.throws(
        () =>
          validateNodeManifest({
            ...ALL_NODE_MANIFESTS[0]!,
            id: id.replace(/-/g, '_'),
          }),
        /Part A1/,
      );
    }
  });

  it('builds safe argv-only commands for new and upgraded recon nodes with hard bounds', () => {
    const domainInput = [mkItem('domain', 'example.com')];
    const urlInput = [mkItem('url', 'https://app.example.com/api?id=1')];
    const hostInput = [mkItem('host', 'app.example.com')];

    // BBOT passive enforces -rf passive
    const bbot = getNodeManifest('bbot')!;
    const bbotCmd = bbot.buildCommand!({ mode: 'passive', timeoutSec: 180 }, domainInput);
    assert.equal(bbotCmd.binary, 'bbot');
    assert.ok(bbotCmd.args.includes('-rf'));
    assert.ok(bbotCmd.args.includes('passive'));

    // Waymore enforces -mode U
    const waymore = getNodeManifest('waymore')!;
    const waymoreCmd = waymore.buildCommand!({ noSubs: false, timeoutSec: 120 }, domainInput);
    assert.equal(waymoreCmd.binary, 'waymore');
    const modeIdx = waymoreCmd.args.indexOf('-mode');
    assert.ok(modeIdx >= 0 && waymoreCmd.args[modeIdx + 1] === 'U');

    // Katana never enables headless
    const katana = getNodeManifest('katana')!;
    const katanaCmd = katana.buildCommand!({ depth: 2, jsCrawl: true, concurrency: 10 }, urlInput);
    assert.ok(!katanaCmd.args.includes('-headless') && !katanaCmd.args.includes('-hl'));

    // Naabu caps rate at 5000 (Zod rejects >5000 and argv clamps <= 5000) and supports top-ports
    const naabu = getNodeManifest('naabu')!;
    const naabuCmd = naabu.buildCommand!({ portPreset: '100', rate: 1000 }, hostInput);
    assert.ok(naabuCmd.args.includes('-top-ports'));
    assert.equal(deriveZodSchemaFromManifest(naabu).safeParse({ portPreset: '100', rate: 9000 }).success, false);
    const clampedNaabu = naabu.buildCommand!({ portPreset: '100', rate: 9000 }, hostInput);
    const rateIdx = clampedNaabu.args.indexOf('-rate');
    assert.ok(rateIdx >= 0 && Number(clampedNaabu.args[rateIdx + 1]) <= 5000);

    // Nikto restricts tuning strictly to subset of 1,2,3,b and rejects unsafe tuning
    const nikto = getNodeManifest('nikto')!;
    const niktoCmd = nikto.buildCommand!({ tuning: '123b', maxTimeSec: 120 }, urlInput);
    assert.ok(niktoCmd.args.includes('-Tuning'));
    assert.ok(!niktoCmd.args.includes('-evasion'));
    assert.throws(() => nikto.buildCommand!({ tuning: '1234', maxTimeSec: 120 }, urlInput));

    // S3Scanner is read-only and never emits -enumerate
    const s3 = getNodeManifest('s3scanner')!;
    assert.throws(() => s3.buildCommand!({ confirmThirdPartyProbe: false }, domainInput));
    const s3Cmd = s3.buildCommand!({ confirmThirdPartyProbe: true, provider: 'aws' }, domainInput);
    assert.ok(!s3Cmd.args.includes('-enumerate') && !s3Cmd.args.includes('--enumerate'));

    // Nuclei enforces Safe Mode by default and blocks intrusive tags
    const nuclei = getNodeManifest('nuclei')!;
    const nucCmd = nuclei.buildCommand!({ safeMode: true, severities: 'info,low', rateLimit: 50 }, urlInput);
    assert.ok(nucCmd.args.includes('-etags'));
    assert.throws(() =>
      nuclei.buildCommand!({ safeMode: true, severities: 'high', tags: 'dos' }, urlInput),
    );
  });

  it('supports B3 version-aware option gating and flag stripping (including gowitness v2 vs v3)', () => {
    const flags = parseHelpFlags('Usage:\n  -rl, --rate-limit int\n  -top-ports string\n  -json\n');
    assert.ok(flags.includes('-rl'));
    assert.ok(flags.includes('-top-ports'));

    const httpx = getNodeManifest('httpx')!;
    const rateOpt = httpx.options.find((o) => o.key === 'rateLimit')!;
    const unsupported = checkOptionSupport(rateOpt, { version: 'v1.0.0', supportedFlags: ['-json', '-silent'] });
    assert.equal(unsupported.supported, false);
    assert.match(unsupported.reason ?? '', /not supported/);

    const filtered = filterSupportedArgs(['-silent', '-json', '-unknown-flag', '42', '-rl', '50'], ['-silent', '-json', '-rl']);
    assert.deepEqual(filtered.args, ['-silent', '-json', '-rl', '50']);
    assert.deepEqual(filtered.strippedFlags, ['-unknown-flag']);

    // Gowitness v2 vs v3 argv switch
    const gw = getNodeManifest('gowitness')!;
    const urls = [mkItem('url', 'https://example.com')];
    const v3Cmd = gw.buildCommand!({ threads: 4, timeoutSec: 15 }, urls, { detectedVersion: 'v3.0.5' });
    assert.equal(v3Cmd.args[0], 'scan');
    const v2Cmd = gw.buildCommand!({ threads: 4, timeoutSec: 15 }, urls, { detectedVersion: 'v2.5.1' });
    assert.equal(v2Cmd.args[0], 'file');
  });

  it('enforces B6 strict typed edges with explicit refusal suggestions', () => {
    // domain -> url direct connection to URL-only tool refused, suggesting httpx
    const bad = validateTypedEdge({
      sourcePortType: 'domains',
      targetPortType: 'urls',
      sourceNodeType: 'subfinder',
      targetNodeType: 'arjun',
      sourceLabel: 'Subfinder',
      targetLabel: 'Arjun',
    });
    assert.equal(bad.compatible, false);
    assert.match(bad.suggestion ?? '', /httpx/i);

    // domain -> httpx (explicit adapter node) allowed
    const goodAdapter = validateTypedEdge({
      sourcePortType: 'domains',
      targetPortType: 'urls',
      sourceNodeType: 'subfinder',
      targetNodeType: 'httpx',
    });
    assert.equal(goodAdapter.compatible, true);

    // host -> domain allowed via explicit adapter
    const hostToDomain = validateTypedEdge({
      sourcePortType: 'hosts',
      targetPortType: 'domains',
    });
    assert.equal(hostToDomain.compatible, true);
  });

  it('delivers API keys exclusively via process env and NEVER in argv or /proc/self/cmdline (Part B5)', () => {
    const chaos = getNodeManifest('chaos')!;
    const fakeSecret = 'TEST_PDCP_KEY_NEVER_IN_ARGV_998877';
    const domainInput = [mkItem('domain', 'example.com')];
    const cmd = chaos.buildCommand!({ count: false }, domainInput, {
      apiKeys: { PDCP_API_KEY: fakeSecret },
    });

    // Verify SafeCommand never places key in argv or preview
    assert.ok(!cmd.args.some((a) => a.includes(fakeSecret)));
    assert.ok(!JSON.stringify({ binary: cmd.binary, args: cmd.args, preview: (cmd as { preview?: string }).preview ?? '' }).includes(fakeSecret));

    // Spawn a real child process with env injection and inspect process.argv & /proc/self/cmdline
    const stdout = execFileSync(
      process.execPath,
      [
        '-e',
        `const fs = require('node:fs');
         const cmdline = fs.existsSync('/proc/self/cmdline') ? fs.readFileSync('/proc/self/cmdline', 'utf8') : '';
         console.log(JSON.stringify({ argv: process.argv, cmdline, envVal: process.env.PDCP_API_KEY || '' }));`,
        '--',
        ...cmd.args,
      ],
      {
        env: { ...process.env, PDCP_API_KEY: fakeSecret },
        encoding: 'utf8',
      },
    );
    const report = JSON.parse(stdout.trim()) as { argv: string[]; cmdline: string; envVal: string };
    assert.equal(report.envVal, fakeSecret);
    assert.ok(!report.argv.join(' ').includes(fakeSecret), 'Secret leaked into process.argv!');
    assert.ok(!report.cmdline.includes(fakeSecret), 'Secret leaked into /proc/self/cmdline!');
  });
});
