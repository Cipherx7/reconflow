import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_TEMPLATE_FILES, buildTemplates } from '../templates';
import {
  WorkflowTemplateFileSchema,
  sanitizeWorkflowForTemplateExport,
  validateImportedTemplate,
} from '../templateSchema';
import type { WorkflowGraph } from '../types';

describe('Workflow Template System & Safe Import/Export (Part F)', () => {
  it('loads and validates all 10 built-in JSON templates with clean DAGs and safe defaults', () => {
    assert.equal(BUILTIN_TEMPLATE_FILES.length, 10);
    for (const tpl of BUILTIN_TEMPLATE_FILES) {
      const parsed = WorkflowTemplateFileSchema.safeParse(tpl);
      assert.equal(parsed.success, true, `Template ${tpl.id} failed schema validation`);

      const importCheck = validateImportedTemplate(JSON.stringify(tpl));
      assert.equal(
        importCheck.ok,
        true,
        `Template ${tpl.id} failed safety check: ${importCheck.errors.join('; ')}`,
      );
    }

    // Verify 9-stage Full Methodology Flow includes coloured stage groups and Attack Surface Map export
    const fullFlow = BUILTIN_TEMPLATE_FILES.find((t) => t.id === 'full-methodology-flow');
    assert.ok(fullFlow, 'full-methodology-flow template must exist');
    assert.ok((fullFlow.stageGroups?.length ?? 0) >= 6, 'full-methodology-flow must declare contiguous vertical stage bands');
    assert.ok(
      fullFlow.nodes.some((n) => n.data.type === 'export' && n.data.config.format === 'attack_surface_map'),
      'full-methodology-flow must end in Attack Surface Map export',
    );

    // Verify buildTemplates preserves backward compatibility for existing tests ([0] classic, [2] quick-recon)
    const built = buildTemplates('test-srv');
    assert.equal(built.length, 10);
    assert.equal(built[0]!.id, 'classic-methodology');
    assert.equal(built[2]!.id, 'quick-recon');
  });

  it('rejects oversized, unknown-node, unsafe-nuclei, third-party-enabled, and over-cap imported templates', () => {
    // 1. Oversized (> 256 KiB)
    const big = validateImportedTemplate(' '.repeat(300 * 1024));
    assert.equal(big.ok, false);
    assert.match(big.errors[0]!, /256 KiB/);

    // 2. Unknown / banned node type
    const badNode = validateImportedTemplate(
      JSON.stringify({
        ...BUILTIN_TEMPLATE_FILES[2]!,
        id: 'bad-node-test',
        nodes: [
          ...BUILTIN_TEMPLATE_FILES[2]!.nodes,
          { id: 'evil', type: 'reconNode', position: { x: 0, y: 0 }, data: { type: 'dalfox', label: 'Dalfox', serverId: null, config: {} } },
        ],
      }),
    );
    assert.equal(badNode.ok, false);

    // 3. Nuclei safeMode: false blocked in templates
    const unsafeNuclei = validateImportedTemplate(
      JSON.stringify({
        ...BUILTIN_TEMPLATE_FILES[0]!,
        id: 'unsafe-nuclei',
        nodes: BUILTIN_TEMPLATE_FILES[0]!.nodes.map((n) =>
          n.data.type === 'nuclei' ? { ...n, data: { ...n.data, config: { ...n.data.config, safeMode: false } } } : n,
        ),
      }),
    );
    assert.equal(unsafeNuclei.ok, false);
    assert.match(unsafeNuclei.errors.join(' '), /Safe Mode/i);

    // 4. Third-party pre-confirmed blocked in templates
    const cloudTpl = BUILTIN_TEMPLATE_FILES.find((t) => t.id === 'cloud-edge-recon')!;
    const preConfirmed = validateImportedTemplate(
      JSON.stringify({
        ...cloudTpl,
        id: 'unsafe-cloud',
        nodes: cloudTpl.nodes.map((n) =>
          n.data.type === 'cloud_enum'
            ? { ...n, data: { ...n.data, config: { ...n.data.config, confirmThirdPartyProbe: true } } }
            : n,
        ),
      }),
    );
    assert.equal(preConfirmed.ok, false);
    assert.match(preConfirmed.errors.join(' '), /third-party/i);

    // 5. JS nodes are extracted for mandatory review before saving
    const withJs = validateImportedTemplate(
      JSON.stringify({
        ...BUILTIN_TEMPLATE_FILES[2]!,
        id: 'with-js-node',
        nodes: [
          ...BUILTIN_TEMPLATE_FILES[2]!.nodes,
          {
            id: 'n_js',
            type: 'reconNode',
            position: { x: 200, y: 200 },
            data: { type: 'javascript', label: 'Custom JS', serverId: null, config: { code: 'return items;' } },
          },
        ],
      }),
    );
    assert.equal(withJs.ok, true);
    assert.equal(withJs.jsNodesToReview.length, 1);
    assert.equal(withJs.jsNodesToReview[0]!.code, 'return items;');
  });

  it('sanitizes workflows on template export by stripping targets, serverIds, webhook URLs, and unsafe toggles', () => {
    const wf: WorkflowGraph = {
      id: 'wf_live',
      name: 'Client Secret Recon',
      description: 'Live engagement workflow',
      updatedAt: new Date().toISOString(),
      scope: {
        inScope: ['secret-client.com'],
        outOfScope: [],
        notes: 'Private NDA',
        authorized: true,
        authorizedAt: new Date().toISOString(),
        authorizedBy: 'analyst@example.com',
      },
      nodes: [
        { id: 'n1', type: 'reconNode', position: { x: 0, y: 0 }, data: { type: 'target', label: 'Target', serverId: null, config: { targets: 'secret-client.com' } } },
        {
          id: 'n2',
          type: 'reconNode',
          position: { x: 200, y: 0 },
          data: {
            type: 'nuclei',
            label: 'Nuclei',
            serverId: 'srv-prod-01',
            config: { safeMode: false, safeModeOverridePhrase: 'I CONFIRM AUTHORIZED TESTING' },
          },
        },
        {
          id: 'n3',
          type: 'reconNode',
          position: { x: 200, y: 120 },
          data: {
            type: 'cloud_enum',
            label: 'Cloud Enum',
            serverId: 'srv-prod-01',
            config: { confirmThirdPartyProbe: true },
          },
        },
        {
          id: 'n4',
          type: 'reconNode',
          position: { x: 400, y: 0 },
          data: {
            type: 'webhook',
            label: 'Notify',
            serverId: null,
            config: { endpointUrl: 'https://hooks.slack.com/services/T00/B00/SECRET' },
          },
        },
      ],
      edges: [{ id: 'e1', source: 'n1', sourceHandle: 'out', target: 'n2', targetHandle: 'in' }],
    };

    const exported = sanitizeWorkflowForTemplateExport(wf, {
      name: 'Clean Export Template',
      description: 'Sanitized template for sharing',
      category: 'General',
      difficulty: 'intermediate',
      estimatedTime: '5 min',
    });

    const rawStr = JSON.stringify(exported);
    assert.ok(!rawStr.includes('secret-client.com'), 'Target domain must be stripped');
    assert.ok(!rawStr.includes('srv-prod-01'), 'serverId must be stripped');
    assert.ok(!rawStr.includes('hooks.slack.com'), 'Webhook URL must be stripped');
    assert.ok(!rawStr.includes('Private NDA'), 'Authorization note must be stripped');

    const nuc = exported.nodes.find((n) => n.data.type === 'nuclei')!;
    assert.equal(nuc.data.config.safeMode, true);
    const ce = exported.nodes.find((n) => n.data.type === 'cloud_enum')!;
    assert.equal(ce.data.config.confirmThirdPartyProbe, false);

    // Exported template must pass import validation cleanly
    const reimport = validateImportedTemplate(rawStr);
    assert.equal(reimport.ok, true, `Re-import failed: ${reimport.errors.join('; ')}`);
  });
});
