import type { PortSpec, PortType, ReconNodePlugin } from '../../src/shared/types';
import {
  deriveDefaultConfigFromManifest,
  deriveFieldDescriptorsFromManifest,
  deriveZodSchemaFromManifest,
} from './commandBuilder';
import { CANONICAL_TO_PORT_TYPE } from './edgeValidator';
import type { NodeManifest, RequiredApiKeySpec } from './schema';

// Part 14 Trigger manifests
import { triggerManualManifest } from './trigger_manual';
import { triggerScheduleManifest } from './trigger_schedule';
import { triggerWebhookManifest } from './trigger_webhook';
import { triggerTelegramManifest } from './trigger_telegram';
import { triggerWhatsappManifest } from './trigger_whatsapp';

// Existing 16 node manifests
import { targetManifest } from './target';
import { scopeGuardManifest } from './scope_guard';
import { subfinderManifest } from './subfinder';
import { amassManifest } from './amass';
import { dnsreconManifest } from './dnsrecon';
import { theharvesterManifest } from './theharvester';
import { gauManifest } from './gau';
import { httpxManifest } from './httpx';
import { nucleiManifest } from './nuclei';
import { javascriptManifest } from './javascript';
import { filterManifest } from './filter';
import { mergeManifest } from './merge';
import { sortLimitManifest } from './sort_limit';
import { exportManifest } from './export';
import { webhookManifest } from './webhook';
import { saveWorkspaceManifest } from './save_workspace';

// Part C 27 new recon tool manifests
import { assetfinderManifest } from './assetfinder';
import { crtshManifest } from './crtsh';
import { chaosManifest } from './chaos';
import { shodanSubdomainsManifest } from './shodan_subdomains';
import { bbotManifest } from './bbot';
import { dnsxManifest } from './dnsx';
import { waybackurlsManifest } from './waybackurls';
import { waymoreManifest } from './waymore';
import { katanaManifest } from './katana';
import { paramspiderManifest } from './paramspider';
import { uroManifest } from './uro';
import { gfManifest } from './gf';
import { unfurlManifest } from './unfurl';
import { arjunManifest } from './arjun';
import { jsFinderManifest } from './js_finder';
import { linkfinderManifest } from './linkfinder';
import { secretfinderManifest } from './secretfinder';
import { webanalyzeManifest } from './webanalyze';
import { wafw00fManifest } from './wafw00f';
import { naabuManifest } from './naabu';
import { nmapManifest } from './nmap';
import { gowitnessManifest } from './gowitness';
import { subzyManifest } from './subzy';
import { socialhunterManifest } from './socialhunter';
import { niktoManifest } from './nikto';
import { cloudEnumManifest } from './cloud_enum';
import { s3scannerManifest } from './s3scanner';

export const ALL_NODE_MANIFESTS: NodeManifest[] = [
  // Triggers (first in palette)
  triggerManualManifest,
  triggerScheduleManifest,
  triggerWebhookManifest,
  triggerTelegramManifest,
  triggerWhatsappManifest,
  // Input
  targetManifest,
  // Sources
  subfinderManifest,
  amassManifest,
  assetfinderManifest,
  crtshManifest,
  chaosManifest,
  shodanSubdomainsManifest,
  bbotManifest,
  theharvesterManifest,
  // Resolve and probe
  dnsxManifest,
  dnsreconManifest,
  httpxManifest,
  // Ports
  naabuManifest,
  nmapManifest,
  // Crawl and URLs
  gauManifest,
  waybackurlsManifest,
  waymoreManifest,
  katanaManifest,
  // Params
  paramspiderManifest,
  uroManifest,
  gfManifest,
  unfurlManifest,
  arjunManifest,
  // JavaScript
  jsFinderManifest,
  linkfinderManifest,
  secretfinderManifest,
  // Fingerprint
  webanalyzeManifest,
  wafw00fManifest,
  // Screenshots
  gowitnessManifest,
  // Takeover and hijack
  subzyManifest,
  socialhunterManifest,
  // Cloud (off by default behind explicit confirmation)
  cloudEnumManifest,
  s3scannerManifest,
  // Checks
  nucleiManifest,
  niktoManifest,
  // Utilities
  scopeGuardManifest,
  filterManifest,
  mergeManifest,
  sortLimitManifest,
  javascriptManifest,
  saveWorkspaceManifest,
  exportManifest,
  webhookManifest,
];

export const NODE_MANIFEST_REGISTRY: Record<string, NodeManifest> = Object.fromEntries(
  ALL_NODE_MANIFESTS.map((m) => [m.id, m]),
);

export function getNodeManifest(id: string): NodeManifest | undefined {
  return NODE_MANIFEST_REGISTRY[id];
}

/**
 * Deduplicated catalog of all provider API keys referenced by any manifest (Part B5).
 */
export const WORKSPACE_API_KEY_CATALOG: RequiredApiKeySpec[] = (() => {
  const map = new Map<string, RequiredApiKeySpec>();
  for (const m of ALL_NODE_MANIFESTS) {
    for (const keySpec of m.requiredApiKeys ?? []) {
      if (!map.has(keySpec.id)) {
        map.set(keySpec.id, keySpec);
      }
    }
  }
  // Add common optional passive provider keys for subfinder/amass/theHarvester/waymore
  const extras: RequiredApiKeySpec[] = [
    {
      id: 'virustotal_api_key',
      label: 'VirusTotal API Key',
      envVar: 'VIRUSTOTAL_API_KEY',
      providerUrl: 'https://www.virustotal.com/',
      required: false,
      description: 'Optional passive subdomain/URL source for subfinder, amass, waymore, and theHarvester.',
      delivery: 'temp-file',
    },
    {
      id: 'securitytrails_api_key',
      label: 'SecurityTrails API Key',
      envVar: 'SECURITYTRAILS_API_KEY',
      providerUrl: 'https://securitytrails.com/',
      required: false,
      description: 'Optional passive DNS source for subfinder and amass.',
      delivery: 'temp-file',
    },
    {
      id: 'censys_api_key',
      label: 'Censys API Token',
      envVar: 'CENSYS_API_SECRET',
      providerUrl: 'https://search.censys.io/',
      required: false,
      description: 'Optional certificate & host intel source for subfinder and theHarvester.',
      delivery: 'temp-file',
    },
    {
      id: 'urlscan_api_key',
      label: 'URLScan.io API Key',
      envVar: 'URLSCAN_API_KEY',
      providerUrl: 'https://urlscan.io/',
      required: false,
      description: 'Optional archive URL source for waymore and gau.',
      delivery: 'env',
    },
  ];
  for (const extra of extras) {
    if (!map.has(extra.id)) map.set(extra.id, extra);
  }
  return Array.from(map.values());
})();

function deriveInputPorts(manifest: NodeManifest): PortSpec[] {
  if (manifest.inputTypes.length === 0) return [];
  if (manifest.id === 'target') {
    return [{ id: 'in', label: 'trigger', type: 'trigger', multiple: true }];
  }
  if (manifest.inputTypes.length >= 6 || manifest.executionKind === 'local') {
    return [{ id: 'in', label: 'Items', type: 'any', multiple: true }];
  }
  const primary: PortType = CANONICAL_TO_PORT_TYPE[manifest.inputTypes[0]!] ?? 'any';
  return [
    {
      id: 'in',
      label: manifest.inputTypes.join(' / '),
      type: primary,
      multiple: true,
    },
  ];
}

function deriveOutputPorts(manifest: NodeManifest): PortSpec[] {
  if (!manifest.outputItemType) return [];
  if (manifest.isTrigger || manifest.outputItemType === 'trigger') {
    return [{ id: 'out', label: 'trigger', type: 'trigger' }];
  }
  if (manifest.executionKind === 'local' && manifest.id !== 'target') {
    return [{ id: 'out', label: 'Items', type: 'any' }];
  }
  const primary: PortType = CANONICAL_TO_PORT_TYPE[manifest.outputItemType] ?? 'any';
  return [{ id: 'out', label: manifest.outputItemType, type: primary }];
}

/**
 * Converts a Zod-validated NodeManifest into a full ReconNodePlugin usable across
 * the workflow canvas, DAG validator, inspector, and execution engine.
 */
export function manifestToReconPlugin(manifest: NodeManifest): ReconNodePlugin<Record<string, unknown>> {
  const configSchema = deriveZodSchemaFromManifest(manifest);
  const defaultConfig = deriveDefaultConfigFromManifest(manifest);
  const fields = deriveFieldDescriptorsFromManifest(manifest.options);

  return {
    type: manifest.id,
    category: manifest.legacyCategory,
    paletteCategory: manifest.category,
    riskClass: manifest.riskClass,
    executionKind: manifest.executionKind,
    isTrigger: manifest.isTrigger,
    comingSoon: manifest.comingSoon,
    label: manifest.label,
    description: manifest.description,
    docs: {
      man: manifest.manDocUrl,
      help: manifest.notes || manifest.description,
      isExternal: manifest.manIsExternal,
    },
    tool: manifest.tool,
    requiresServer: manifest.executionKind === 'cli',
    requiresSudo: manifest.requiresSudo,
    offByDefault: manifest.offByDefault,
    configSchema,
    defaultConfig,
    fields,
    inputs: deriveInputPorts(manifest),
    outputs: deriveOutputPorts(manifest),
    summarizeConfig: (cfg) =>
      manifest.summarizeConfig ? manifest.summarizeConfig(cfg) : manifest.description.slice(0, 48),
    buildCommand: manifest.buildCommand,
    parseOutput: manifest.parseOutput,
  };
}
