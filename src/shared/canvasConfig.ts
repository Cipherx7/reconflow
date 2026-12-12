/**
 * Single configuration switch controlling React Flow's corner attribution badge.
 *
 * NOTE: React Flow (@xyflow/react) is licensed under MIT, and its maintainers
 * request a React Flow Pro subscription (https://reactflow.dev/pro) when hiding
 * the attribution badge in production. Flip this single constant to `false` to
 * restore the corner attribution label at any time.
 */
export const HIDE_REACT_FLOW_ATTRIBUTION = true;

export interface OpenSourceCredit {
  name: string;
  pkg: string;
  license: string;
  url: string;
  role: string;
  note?: string;
}

export const OPEN_SOURCE_CREDITS: OpenSourceCredit[] = [
  {
    name: 'React Flow',
    pkg: '@xyflow/react',
    license: 'MIT',
    url: 'https://reactflow.dev',
    role: 'Interactive node-based workflow canvas and edge routing',
    note: 'React Flow is MIT-licensed. The maintainers request a React Flow Pro subscription (https://reactflow.dev/pro) to remove the corner attribution badge.',
  },
  {
    name: 'Dagre',
    pkg: '@dagrejs/dagre',
    license: 'MIT',
    url: 'https://github.com/dagrejs/dagre',
    role: 'Layered directed graph auto-layout and crossing minimization',
  },
  {
    name: 'React',
    pkg: 'react',
    license: 'MIT',
    url: 'https://react.dev',
    role: 'User interface component framework',
  },
  {
    name: 'Zustand',
    pkg: 'zustand',
    license: 'MIT',
    url: 'https://zustand-demo.pmnd.rs',
    role: 'Client state management and undo/redo history',
  },
  {
    name: 'Zod',
    pkg: 'zod',
    license: 'MIT',
    url: 'https://zod.dev',
    role: 'Runtime schema validation for node options, API payloads, and templates',
  },
  {
    name: 'Lucide Icons',
    pkg: 'lucide-react',
    license: 'ISC',
    url: 'https://lucide.dev',
    role: 'Minimal technical iconography',
  },
  {
    name: 'Monaco Editor',
    pkg: '@monaco-editor/react',
    license: 'MIT',
    url: 'https://microsoft.github.io/monaco-editor/',
    role: 'Code editor for sandboxed JavaScript transform nodes',
  },
  {
    name: 'Tailwind CSS',
    pkg: 'tailwindcss',
    license: 'MIT',
    url: 'https://tailwindcss.com',
    role: 'Utility-first styling and dark/light design tokens',
  },
  {
    name: 'Express',
    pkg: 'express',
    license: 'MIT',
    url: 'https://expressjs.com',
    role: 'HTTP API server, webhook receiver, and SSE streaming',
  },
  {
    name: 'better-sqlite3',
    pkg: 'better-sqlite3',
    license: 'MIT',
    url: 'https://github.com/WiseLibs/better-sqlite3',
    role: 'Embedded SQLite database for workflows, runs, and audit logs',
  },
  {
    name: 'ssh2',
    pkg: 'ssh2',
    license: 'MIT',
    url: 'https://github.com/mscdex/ssh2',
    role: 'BYOS SSH transport for executing recon tools on user-owned servers',
  },
];
