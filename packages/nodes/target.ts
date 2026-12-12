import { validateNodeManifest, type NodeManifest } from './schema';

export const targetManifest: NodeManifest = validateNodeManifest({
  id: 'target',
  label: 'Target',
  description: 'Entry node supplying authorized domains, IPs, CIDRs, or ASNs for the recon workflow.',
  category: 'Input',
  legacyCategory: 'Input',
  riskClass: 'none',
  binary: null,
  executionKind: 'local',
  manDocUrl: 'reconflow://docs/target',
  manIsExternal: false,
  installRecipeId: null,
  minVersion: null,
  inputTypes: ['trigger'],
  outputItemType: 'domain',
  outputSchema: {
    summary: 'Validated domain, IP, CIDR, or ASN targets checked against workflow scope.',
    fields: [
      { path: 'type', type: '"domain"', description: 'Target entity type' },
      { path: 'value', type: 'string', description: 'Normalized target domain, IP, or CIDR' },
    ],
    sample: { type: 'domain', value: 'example.com', source: 'Target', firstSeen: '2026-12-09T12:00:00.000Z', meta: {} },
  },
  options: [
    {
      key: 'targetSource',
      label: 'Source of targets',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['fixed', 'trigger', 'both'],
      default: 'fixed',
      helpText: 'Choose Fixed list, From trigger payload (always scope-checked), or Both.',
    },
    {
      key: 'targets',
      label: 'Targets (one per line)',
      group: 'Basic',
      type: 'string',
      multiline: true,
      default: 'example.com',
      placeholder: 'example.com\n*.staging.example.com\n93.184.216.0/24',
      helpText: 'Authorized domains, wildcards, IPs, or CIDRs to feed into the workflow.',
    },
    {
      key: 'deduplicate',
      label: 'Deduplicate entries',
      group: 'Advanced',
      type: 'bool',
      default: true,
      helpText: 'Collapse duplicate target entries before passing downstream.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Works only on configured or trigger-supplied target lists; never touches a target network itself. Trigger targets are strictly filtered by workflow scope.',
  provenance: {
    installRecipeId: null,
    installMethod: 'none',
    installSource: 'built-in',
    verifiedOn: '2026-12-10',
    verifiedVersion: '1.1.0',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    const src = String(cfg.targetSource ?? 'fixed');
    const entries = String(cfg.targets ?? '')
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (src === 'trigger') return 'from trigger (scope-checked)';
    const base =
      entries.length === 0 ? 'no targets' : entries.length === 1 ? entries[0]! : `${entries[0]} (+${entries.length - 1})`;
    return src === 'both' ? `${base} + trigger` : base;
  },
});
