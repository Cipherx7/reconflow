/* Single editorial copy file for ReconFlow landing page.
 * Tone: calm, sharp editor — short sentences, plain words, zero marketing clichés.
 */

const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : ({} as Record<string, string | undefined>);

export const LINKS = {
  appUrl: env.VITE_APP_URL || 'https://YOUR-LIVE-SITE',
  repoUrl: env.VITE_REPO_URL || 'https://github.com/YOUR-ORG/reconflow',
  responsibleUseUrl: `${env.VITE_REPO_URL || 'https://github.com/YOUR-ORG/reconflow'}/blob/main/RESPONSIBLE_USE.md`,
  securityUrl: `${env.VITE_REPO_URL || 'https://github.com/YOUR-ORG/reconflow'}/blob/main/SECURITY.md`,
  roadmapUrl: `${env.VITE_REPO_URL || 'https://github.com/YOUR-ORG/reconflow'}/issues`,
  licenseUrl: `${env.VITE_REPO_URL || 'https://github.com/YOUR-ORG/reconflow'}/blob/main/LICENSE`,
} as const;

export const SITE = {
  name: 'ReconFlow',
  headerTagline: 'Visual recon workflows for security testing',
  nav: [
    { label: 'How it works', href: '#listening' },
    { label: 'Try it', href: '#try-it' },
    { label: 'Tools', href: '#toolbelt' },
    { label: 'Self-host', href: '#close' },
  ],
  ctaOpen: 'Open ReconFlow',
  ctaGithub: 'GitHub',
} as const;

export const COLD_OPEN = {
  domain: 'example.com',
  question: 'How much of a company can you see from one word?',
  cue: 'Keep going',
} as const;

export const ONE_WORD = {
  kicker: '01 · Surface',
  heading: 'A website is only the front door.',
  body: 'Behind a single domain sit staging clusters, API gateways, mail relays, build runners, and forgotten preview hosts. Before you test anything, you have to map what is actually there.',
  openQuestion: 'Who is listening?',
} as const;

export const LISTENING = {
  kicker: '02 · Discovery',
  heading: 'ReconFlow is where you wire those listeners together.',
  body: 'Drag proven open-source discovery tools onto a canvas, connect their outputs, and map the public footprint of a domain you are authorised to test. Every tool runs on your own server — never on ours.',
  beats: [
    {
      title: 'Passive listeners connect to the target',
      text: 'subfinder and amass query public certificate logs, DNS archives, and passive sources without touching the target directly.',
    },
    {
      title: 'The map fills in live',
      text: 'Each discovered host streams back onto the canvas and into a structured inventory as the run progresses.',
    },
  ],
  openQuestion: 'What happens when ten tools talk at once?',
} as const;

export const NOISE = {
  kicker: '03 · Signal',
  heading: 'Raw recon output is mostly noise.',
  body: 'Duplicate hosts, wildcard DNS traps, static image URLs, and out-of-scope third-party domains bury the few hosts worth reading. Normally that means fragile shell pipes and temporary text files.',
  beats: [
    {
      title: 'Filter and JavaScript nodes comb the stream',
      text: 'Drop static assets, normalise hostnames, or write a small JavaScript transform directly inside the graph.',
    },
    {
      title: 'Structured JSON between every edge',
      text: 'No more broken awk scripts. Every node passes typed records to the next step.',
    },
  ],
  openQuestion: 'What does that look like once it settles?',
} as const;

export const TABLE_CHAPTER = {
  kicker: '04 · Inventory',
  heading: 'One calm table instead of six terminal tabs.',
  body: 'Every host is deduplicated, tagged with the tools that found it, checked against your scope rules, and stored with its first-seen timestamp.',
  stages: [
    {
      title: 'Raw records arrive',
      text: 'Multiple tools report the same host within seconds of each other.',
    },
    {
      title: 'Duplicates merge automatically',
      text: 'api.example.com and auth.example.com collapse into single rows showing every source tool.',
    },
    {
      title: 'Scope guard drops anything outside bounds',
      text: 'Hosts outside your authorised target list are struck out and logged before downstream nodes see them.',
    },
    {
      title: 'One finding stands out',
      text: 'Amber is reserved for findings. Hover or focus any row to inspect its full JSON record.',
    },
  ],
  diffStrip: 'Since last run (example): +12 new assets · 1 new finding',
  openQuestion: 'Where does all this actually run?',
} as const;

export const REMOTE_CHAPTER = {
  kicker: '05 · Your server',
  heading: 'Not on our machine. Always on yours.',
  body: 'Install a small open-source agent on a Linux VPS or WSL2 box you own. The agent opens an outbound connection to the relay and accepts only browser-signed, allowlisted tool jobs. Missing binaries are installed and verified automatically on your server.',
  installCommand: 'curl -fsSL https://YOUR-LIVE-SITE/agent/install.sh | sudo bash -s -- --token rf_pair_example',
  installCaption: 'Copy and paste, once. Idempotent on Linux and WSL2.',
  signatureNote: 'Every job payload is signed with an Ed25519 key in your browser before it crosses the wire.',
  safetyLinkLabel: 'How the agent stays safe',
  safetySummary: [
    'Outbound-only connection: your server never needs an open SSH port to the internet.',
    'Allowlisted binaries only: the agent runs fixed command templates with strict argument validation, never arbitrary shell strings.',
    'Browser-signed jobs: the platform relay cannot forge or alter a command without your workspace key.',
    'Self-host option: private deployments can also use direct SSH inside their own network.',
  ],
  openQuestion: 'Want to watch a workflow run right now?',
} as const;

export const TRY_IT = {
  kicker: '06 · Interactive demo',
  heading: 'Watch a four-node workflow run end to end.',
  body: 'Pick a fictional target and start the run. Watch each node hand off to the next while the console streams output and the results table fills in.',
  disclaimer: 'Simulated demo. No network requests are made.',
  openQuestion: 'Which tools can you wire onto the canvas?',
} as const;

export interface ToolCredit {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly role: string;
  readonly configSummary: string;
  readonly repoUrl: string;
  readonly repoLabel: string;
  readonly col: number;
  readonly row: number;
}

export const TOOLBELT = {
  kicker: '07 · The toolbelt',
  heading: 'Built around the open-source tools hunters already trust.',
  body: 'ReconFlow does not replace the ecosystem — it connects it. Each node wraps an existing open-source tool with explicit rate limits, timeouts, and structured parsing.',
  tools: [
    {
      id: 'subfinder',
      name: 'subfinder',
      category: 'DISCOVERY',
      role: 'Fast passive subdomain enumeration from public sources.',
      configSummary: '-silent -all · timeout 120s',
      repoUrl: 'https://github.com/projectdiscovery/subfinder',
      repoLabel: 'projectdiscovery/subfinder',
      col: 0,
      row: 0,
    },
    {
      id: 'amass',
      name: 'amass',
      category: 'DISCOVERY',
      role: 'Deep passive DNS and ASN asset mapping.',
      configSummary: 'enum -passive · rate 20/s',
      repoUrl: 'https://github.com/owasp-amass/amass',
      repoLabel: 'owasp-amass/amass',
      col: 0,
      row: 1,
    },
    {
      id: 'dnsrecon',
      name: 'dnsrecon',
      category: 'DNS',
      role: 'Structured DNS record checks (A, AAAA, MX, TXT, NS).',
      configSummary: '-t std · threads 8',
      repoUrl: 'https://github.com/darkoperator/dnsrecon',
      repoLabel: 'darkoperator/dnsrecon',
      col: 1,
      row: 0,
    },
    {
      id: 'theHarvester',
      name: 'theHarvester',
      category: 'OSINT',
      role: 'Public host and organisational metadata gathering.',
      configSummary: '-b crtsh,rapiddns · limit 200',
      repoUrl: 'https://github.com/laramies/theHarvester',
      repoLabel: 'laramies/theHarvester',
      col: 1,
      row: 1,
    },
    {
      id: 'gau',
      name: 'gau',
      category: 'URLS',
      role: 'Fetch historical URLs from public web archives.',
      configSummary: '--threads 4 · exclude static',
      repoUrl: 'https://github.com/lc/gau',
      repoLabel: 'lc/gau',
      col: 2,
      row: 0,
    },
    {
      id: 'httpx',
      name: 'httpx',
      category: 'PROBE',
      role: 'Probe live HTTP servers, TLS details, titles, and tech.',
      configSummary: '-status-code -title · rl 50',
      repoUrl: 'https://github.com/projectdiscovery/httpx',
      repoLabel: 'projectdiscovery/httpx',
      col: 2,
      row: 1,
    },
    {
      id: 'javascript',
      name: 'JavaScript',
      category: 'TRANSFORM',
      role: 'Filter, reshape, or enrich JSON records in a sandbox.',
      configSummary: 'pure transform · validated',
      repoUrl: LINKS.repoUrl,
      repoLabel: 'built into ReconFlow',
      col: 3,
      row: 0,
    },
    {
      id: 'nuclei',
      name: 'nuclei',
      category: 'SCAN',
      role: 'Non-intrusive exposure and misconfiguration checks.',
      configSummary: '-tags exposure,misconfig · rl 25',
      repoUrl: 'https://github.com/projectdiscovery/nuclei',
      repoLabel: 'projectdiscovery/nuclei',
      col: 3,
      row: 1,
    },
  ] as readonly ToolCredit[],
  openQuestion: 'How do people actually use this on a real engagement?',
} as const;

export interface UseCaseItem {
  readonly id: string;
  readonly indexLabel: string;
  readonly title: string;
  readonly context: string;
  readonly outcome: string;
  readonly nodes: readonly { readonly id: string; readonly label: string; readonly category: string; readonly finding?: boolean }[];
}

export const USE_CASES = {
  kicker: '08 · Use cases',
  heading: 'Four quiet ways to put a graph to work.',
  body: 'Fictional scenarios illustrating the patterns security testers build most often.',
  items: [
    {
      id: 'sunday-wildcard',
      indexLabel: 'Scenario 01',
      title: 'A Sunday night wildcard programme',
      context: 'A hunter picks up a broad *.acme-store.example scope and wants a clean baseline before morning.',
      outcome: 'Passive discovery feeds live HTTP probing, archived URLs get filtered down to API endpoints, and nuclei checks only non-intrusive exposure templates.',
      nodes: [
        { id: 't', label: 'Target', category: 'INPUT' },
        { id: 'sf', label: 'subfinder', category: 'DISCOVERY' },
        { id: 'hx', label: 'httpx', category: 'PROBE' },
        { id: 'ga', label: 'gau', category: 'URLS' },
        { id: 'fl', label: 'Filter', category: 'FILTER' },
        { id: 'nu', label: 'nuclei', category: 'SCAN', finding: true },
      ],
    },
    {
      id: 'inherited-scope',
      indexLabel: 'Scenario 02',
      title: 'An inherited corporate scope',
      context: 'A consultant starts a two-week assessment with a spreadsheet of 40 apex domains and tight exclusion rules.',
      outcome: 'Scope guard drops third-party hosts automatically while amass and dnsrecon produce a single deduplicated table ready for CSV or JSON export.',
      nodes: [
        { id: 't', label: 'Target list', category: 'INPUT' },
        { id: 'am', label: 'amass', category: 'DISCOVERY' },
        { id: 'dn', label: 'dnsrecon', category: 'DNS' },
        { id: 'tb', label: 'Table export', category: 'OUTPUT' },
      ],
    },
    {
      id: 'daily-diff',
      indexLabel: 'Scenario 03',
      title: 'What changed since yesterday',
      context: 'A defender or continuous bug bounty hunter cares less about the whole inventory than about what appeared overnight.',
      outcome: 'A scheduled daily run diffs against the previous snapshot and surfaces only newly resolved hosts and newly flagged exposures.',
      nodes: [
        { id: 'sc', label: 'Daily schedule', category: 'TRIGGER' },
        { id: 'sf', label: 'subfinder', category: 'DISCOVERY' },
        { id: 'df', label: 'Snapshot diff', category: 'COMPARE' },
        { id: 'nt', label: 'New assets only', category: 'OUTPUT', finding: true },
      ],
    },
    {
      id: 'first-recon',
      indexLabel: 'Scenario 04',
      title: 'The first recon',
      context: 'A student learning web security opens a guided starter workflow against an authorised lab domain.',
      outcome: 'Every node shows its exact flags, rate limits, and output schema on screen so the pipeline is legible rather than a black box.',
      nodes: [
        { id: 't', label: 'Lab target', category: 'INPUT' },
        { id: 'sf', label: 'subfinder', category: 'DISCOVERY' },
        { id: 'hx', label: 'httpx', category: 'PROBE' },
        { id: 'tb', label: 'Inspector table', category: 'OUTPUT' },
      ],
    },
  ] as readonly UseCaseItem[],
  openQuestion: 'What happens when a run grows beyond one graph?',
} as const;

export const CONTROL = {
  kicker: '09 · Control',
  heading: 'Calm when ten runs are in flight.',
  body: 'ReconFlow keeps every workflow versioned, every run resumable from the node that failed, and every schedule diffed against the last snapshot.',
  workflows: [
    {
      name: 'acme-store.example · baseline',
      schedule: 'Manual · v4',
      progress: 72,
      status: 'running' as const,
      detail: 'httpx probing 48 hosts on eu-recon-01',
    },
    {
      name: 'northwind.test · deep dns',
      schedule: 'Manual · v2',
      progress: 38,
      status: 'failed' as const,
      detail: 'amass timed out after 300s on your-vps',
      actionLabel: 'Retry from amass',
    },
    {
      name: 'example.com · monday diff',
      schedule: 'Every Mon 02:00 UTC',
      progress: 100,
      status: 'scheduled' as const,
      detail: 'Monday (example): +12 new subdomains, 2 new findings',
    },
  ],
  moments: [
    {
      title: 'Scope guard before execution',
      text: 'Out-of-scope domains bounce off the boundary and are recorded in the audit log before a tool ever receives them.',
    },
    {
      title: 'Immutable run snapshots',
      text: 'Edit a workflow freely tomorrow without losing the exact graph, flags, and output produced during last week’s engagement.',
    },
    {
      title: 'Scheduled runs with asset diffs',
      text: 'Compare any two runs side by side to isolate newly exposed hosts instead of re-reading the same inventory.',
    },
  ],
  openQuestion: 'Can you trust it with your own infrastructure?',
} as const;

export const TRUST = {
  kicker: '10 · Boundaries & trust',
  heading: 'Built with clear lines it does not cross.',
  body: 'Reconnaissance software should be inspectable, constrained, and honest about what it sends across a network.',
  statements: [
    {
      label: 'Authorised testing only',
      text: 'ReconFlow is built for bug bounty programmes, penetration tests, and organisations mapping their own assets. First-run authorisation is explicit and logged.',
    },
    {
      label: 'Recon only, non-intrusive defaults',
      text: 'No exploitation modules, no credential brute-forcing, no DoS tooling. Nuclei defaults to passive and non-intrusive exposure tags with explicit rate limits.',
    },
    {
      label: 'No credentials stored on the public platform',
      text: 'In agent mode, your server dials out to the relay. SSH keys never leave your machine, and jobs are signed locally in your browser.',
    },
    {
      label: 'Open source and self-hostable',
      text: 'Licensed under Apache-2.0. Run the entire stack locally with SQLite and Docker Compose — zero cloud account required.',
    },
    {
      label: 'No trackers, no telemetry',
      text: 'This site sets zero cookies and loads zero third-party scripts, fonts, or analytics beacons.',
    },
  ],
  openQuestion: 'Where is the canvas going next?',
} as const;

export const OSINT = {
  kicker: '11 · Roadmap · Planned',
  heading: 'What is coming next: organisational OSINT.',
  body: 'The same node-and-edge canvas extends naturally to broader public-record reconnaissance. Every item below is labelled Planned — no dates, no promises.',
  guardrail: 'Scoped to domains and organisations you are authorised to assess. Not for tracking private individuals.',
  plannedNodes: [
    {
      id: 'ct-records',
      title: 'CT & public records',
      category: 'PLANNED',
      summary: 'Certificate transparency streams and historical SAN diffs.',
    },
    {
      id: 'whois-asn',
      title: 'WHOIS & ASN',
      category: 'PLANNED',
      summary: 'Autonomous system ownership, CIDR blocks, and registrar links.',
    },
    {
      id: 'code-leaks',
      title: 'Public repo search',
      category: 'PLANNED',
      summary: 'Domain and internal host mentions in public code repositories.',
    },
    {
      id: 'cloud-storage',
      title: 'Cloud storage checks',
      category: 'PLANNED',
      summary: 'Publicly listed buckets tied strictly to authorised org names.',
    },
    {
      id: 'org-exposure',
      title: 'Org email exposure',
      category: 'PLANNED',
      summary: 'Domain-level MX, SPF/DMARC, and corporate breach counts.',
    },
    {
      id: 'tech-clues',
      title: 'Job & stack clues',
      category: 'PLANNED',
      summary: 'Public technology footprint inferred from org engineering pages.',
    },
    {
      id: 'community-nodes',
      title: 'Community nodes',
      category: 'PLANNED',
      summary: 'Signed plugin manifest for custom team-written recon nodes.',
    },
  ],
  ctaLabel: 'Follow the roadmap on GitHub',
  openQuestion: 'Ready to wire your first graph?',
} as const;

export const CLOSE = {
  kicker: '12 · Start',
  heading: 'Start with one domain. Keep everything on your own server.',
  body: 'Try the live hosted workspace with an agent on your VPS, or clone the repository and self-host the entire stack in three commands.',
  primaryCta: 'Open ReconFlow',
  secondaryLabel: 'Self-host in three commands',
  tertiaryCta: 'Star on GitHub',
  selfHostCommands: `git clone https://github.com/YOUR-ORG/reconflow.git && cd reconflow
cp .env.example .env
docker compose up -d`,
} as const;

export const FOOTER = {
  privacyNote: 'No trackers. No cookies. All fonts and assets are self-hosted.',
  license: 'Apache-2.0 Licence',
  securityContact: 'security@YOUR-DOMAIN (placeholder)',
  toolCreditsNote: 'Open-source tools are independent projects maintained by their respective authors.',
} as const;
