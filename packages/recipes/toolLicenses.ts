// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Third-party tool license & commercial redistribution policy map.
 *
 * RULE (A2): Paid editions and any commercial image MUST NOT bundle a tool whose
 * license forbids commercial redistribution (e.g. Nmap / NPSL). Such tools are
 * marked `downloaded-at-install` so they are installed directly from upstream on
 * the user's own server after showing the license notice.
 */

export type RedistributionPolicy = 'bundled' | 'downloaded-at-install';

export interface ToolLicenseMeta {
  license: string;
  licenseUrl: string;
  redistribution: RedistributionPolicy;
  commercialFlag: boolean;
  flagReason?: string;
}

const MIT = (repo: string): ToolLicenseMeta => ({
  license: 'MIT',
  licenseUrl: `https://github.com/${repo}/blob/HEAD/LICENSE`,
  redistribution: 'bundled',
  commercialFlag: false,
});

export const TOOL_LICENSES: Record<string, ToolLicenseMeta> = {
  subfinder: MIT('projectdiscovery/subfinder'),
  amass: {
    license: 'Apache-2.0',
    licenseUrl: 'https://github.com/owasp-amass/amass/blob/HEAD/LICENSE',
    redistribution: 'bundled',
    commercialFlag: false,
  },
  gau: MIT('lc/gau'),
  nuclei: MIT('projectdiscovery/nuclei'),
  httpx: MIT('projectdiscovery/httpx'),
  dnsrecon: {
    license: 'GPL-2.0-only',
    licenseUrl: 'https://github.com/darkoperator/dnsrecon/blob/HEAD/LICENSE',
    redistribution: 'downloaded-at-install',
    commercialFlag: true,
    flagReason: 'Copyleft GPL-2.0: keep separate or install from upstream to avoid linking/bundling obligations in commercial images.',
  },
  theHarvester: {
    license: 'GPL-2.0-only',
    licenseUrl: 'https://github.com/laramies/theHarvester/blob/HEAD/COPYING',
    redistribution: 'downloaded-at-install',
    commercialFlag: true,
    flagReason: 'Copyleft GPL-2.0: install from upstream on user server rather than bundling in commercial images.',
  },
  dnsx: MIT('projectdiscovery/dnsx'),
  assetfinder: MIT('tomnomnom/assetfinder'),
  chaos: MIT('projectdiscovery/chaos-client'),
  waybackurls: MIT('tomnomnom/waybackurls'),
  katana: MIT('projectdiscovery/katana'),
  gf: MIT('tomnomnom/gf'),
  unfurl: MIT('tomnomnom/unfurl'),
  subjs: MIT('lc/subjs'),
  getJS: MIT('003random/getJS'),
  webanalyze: MIT('rverton/webanalyze'),
  naabu: MIT('projectdiscovery/naabu'),
  gowitness: {
    license: 'GPL-3.0-only',
    licenseUrl: 'https://github.com/sensepost/gowitness/blob/HEAD/LICENSE',
    redistribution: 'downloaded-at-install',
    commercialFlag: true,
    flagReason: 'Copyleft GPL-3.0 (plus Chromium dependency): install from upstream on user server when screenshots are enabled.',
  },
  subzy: {
    license: 'GPL-2.0-only',
    licenseUrl: 'https://github.com/PentestPad/subzy/blob/HEAD/LICENSE',
    redistribution: 'downloaded-at-install',
    commercialFlag: true,
    flagReason: 'Copyleft GPL-2.0: prefer upstream install on user server in commercial images.',
  },
  socialhunter: MIT('utkusen/socialhunter'),
  s3scanner: MIT('sa7mon/S3Scanner'),
  bbot: {
    license: 'AGPL-3.0-only',
    licenseUrl: 'https://github.com/blacklanternsecurity/bbot/blob/HEAD/LICENSE',
    redistribution: 'downloaded-at-install',
    commercialFlag: true,
    flagReason: 'Network copyleft AGPL-3.0: safe for Community AGPL; commercial/proprietary images should install from upstream.',
  },
  waymore: MIT('xnl-h4ck3r/waymore'),
  paramspider: MIT('devanshbatham/ParamSpider'),
  uro: MIT('s0md3v/uro'),
  arjun: {
    license: 'AGPL-3.0-only',
    licenseUrl: 'https://github.com/s0md3v/Arjun/blob/HEAD/LICENSE',
    redistribution: 'downloaded-at-install',
    commercialFlag: true,
    flagReason: 'Network copyleft AGPL-3.0: safe for Community AGPL; commercial/proprietary images should install from upstream.',
  },
  wafw00f: {
    license: 'BSD-3-Clause (modified endorsement clause)',
    licenseUrl: 'https://github.com/EnableSecurity/wafw00f/blob/HEAD/LICENSE',
    redistribution: 'bundled',
    commercialFlag: true,
    flagReason: 'BSD-3-Clause variant restricts using author/project name for commercial endorsement without permission.',
  },
  linkfinder: MIT('GerbenJavado/LinkFinder'),
  secretfinder: {
    license: 'GPL-3.0-only',
    licenseUrl: 'https://github.com/m4ll0k/SecretFinder/blob/HEAD/LICENSE',
    redistribution: 'downloaded-at-install',
    commercialFlag: true,
    flagReason: 'Copyleft GPL-3.0: prefer upstream install on user server in commercial images.',
  },
  cloud_enum: MIT('initstring/cloud_enum'),
  nikto: {
    license: 'GPL-3.0-only',
    licenseUrl: 'https://github.com/sullo/nikto/blob/HEAD/LICENSE',
    redistribution: 'downloaded-at-install',
    commercialFlag: true,
    flagReason: 'Copyleft GPL-3.0: prefer upstream install on user server in commercial images.',
  },
  nmap: {
    license: 'NPSL (Nmap Public Source License)',
    licenseUrl: 'https://nmap.org/npsl/',
    redistribution: 'downloaded-at-install',
    commercialFlag: true,
    flagReason: 'RESTRICTED: NPSL strictly prohibits free redistribution inside proprietary/commercial software or appliances without an Nmap OEM License (nmap.org/oem). NEVER bundle in paid/commercial images — always install from upstream on the user server.',
  },
};

export function getToolLicenseMeta(toolId: string): ToolLicenseMeta {
  return (
    TOOL_LICENSES[toolId] ?? {
      license: 'Unknown (verify upstream before bundling)',
      licenseUrl: '',
      redistribution: 'downloaded-at-install',
      commercialFlag: true,
      flagReason: 'License not verified — default to downloaded-at-install.',
    }
  );
}

export function getFlaggedCommercialTools(): Array<{ tool: string } & ToolLicenseMeta> {
  return Object.entries(TOOL_LICENSES)
    .filter(([, meta]) => meta.commercialFlag)
    .map(([tool, meta]) => ({ tool, ...meta }));
}
