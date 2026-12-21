import { z } from 'zod';

/**
 * Single source of truth schema for ReconFlow tool install recipes.
 *
 * Every CLI tool node manifest references a recipe via `installRecipeId`.
 * From this Zod-validated catalog, `scripts/generate-recipes.mjs` generates:
 *   1. Go agent allowlist (`apps/agent/internal/allowlist/generated_tools.go`)
 *   2. Go agent installer tables (`apps/agent/internal/installer/generated_recipes.go`)
 *   3. SSH/BYOS & UI metadata (`src/shared/generatedRecipes.ts`)
 *   4. Root install-helper script (`scripts/generated/install-helper.sh`)
 *   5. Kali Toolbox Dockerfile (`docker/kali-toolbox/Dockerfile`)
 *   6. Kali Toolbox tool list doc section (`docs/generated-toolbox-tools.md`)
 */

export const RecipeMethodSchema = z.enum([
  'go-install',
  'uv-tool',
  'git-clone-venv',
  'apt',
  'release-binary',
  'builtin',
]);
export type RecipeMethod = z.infer<typeof RecipeMethodSchema>;

export const RecipeArchSchema = z.enum(['amd64', 'arm64']);
export type RecipeArch = z.infer<typeof RecipeArchSchema>;

export const PostInstallStepSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]+$/),
  label: z.string().min(1),
  /** Fixed allowlisted step kind so both Go and POSIX generators emit safe non-concatenated steps. */
  kind: z.enum(['run_tool_flag', 'git_clone_pinned', 'copy_dir']),
  args: z.array(z.string()).default([]),
  repoUrl: z.string().url().optional(),
  pinnedCommit: z.string().regex(/^[a-f0-9]{40}$/).optional(),
  targetSubdir: z.string().optional(),
  sourceSubdir: z.string().optional(),
  fileGlob: z.string().optional(),
  optional: z.boolean().default(false),
  timeoutSec: z.number().int().min(10).max(600).default(180),
});
export type PostInstallStep = z.infer<typeof PostInstallStepSchema>;

export const ReleaseFallbackSchema = z.object({
  githubRepo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  binaryName: z.string().min(1),
  pinnedTag: z.string().optional(),
  reason: z.string().min(1),
});
export type ReleaseFallback = z.infer<typeof ReleaseFallbackSchema>;

export const InstallPathsSchema = z.object({
  system: z.string().min(1),
  user: z.string().min(1),
  dataSystem: z.string().optional(),
  dataUser: z.string().optional(),
});

export const ToolRecipeSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  tool: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  binary: z.string().min(1),
  label: z.string().min(1),
  description: z.string().min(1),
  category: z.string().min(1),
  method: RecipeMethodSchema,
  /** Primary upstream source URL (repo, Go module, PyPI package, or distro page). */
  sourceUrl: z.string().min(1),
  /** Pinned tag/commit/version rule, e.g. "latest", "main", or 40-char commit SHA. */
  pinnedRef: z.string().min(1),
  /** Package identifier used directly by the installer (Go import path, PyPI spec, apt package, or git URL). */
  packageSpec: z.string().min(1),
  /** Optional CLI entrypoint inside a uv venv or git repo script path. */
  entryPoint: z.string().optional(),
  /** Runtime for `git-clone-venv` repos. */
  scriptRuntime: z.enum(['python', 'perl']).optional(),
  /** Use `CGO_ENABLED=1` for Go builds (default true for tools needing libpcap/sqlite/etc., false for amass). */
  cgoEnabled: z.boolean().default(true),
  /** True when this is a core tool included in default onboarding selection. */
  coreTool: z.boolean().default(false),
  /** Minimum Go version required for `go-install`. */
  minGoVersion: z.string().optional(),
  /** Minimum Python version required for `uv-tool` / python `git-clone-venv`. */
  minPythonVersion: z.string().optional(),
  /** Minimum tool version expected by node manifests. */
  minVersion: z.string().optional(),
  /** Apt package names required for build or runtime (installed together in one apt call). */
  systemPackages: z.array(z.string()).default([]),
  /** Apt package names required ONLY when WITH_SCREENSHOTS=true in toolbox builds. */
  optionalSystemPackages: z.array(z.string()).default([]),
  /** Supported CPU architectures. */
  archSupport: z.array(RecipeArchSchema).min(1).default(['amd64', 'arm64']),
  /** Whether the recipe installs into system scope requiring root/sudo (user-only shows needs-sudo). */
  needsRoot: z.boolean().default(false),
  /** Whether default active scans benefit from CAP_NET_RAW (connect scans always work without it). */
  needsRawSockets: z.boolean().default(false),
  /** Whether this tool requires Chromium/Chrome (optional build arg in Kali toolbox). */
  requiresBrowser: z.boolean().default(false),
  /** Post-install steps (e.g. webanalyze -update, pinned gf patterns, nuclei templates). */
  postInstallSteps: z.array(PostInstallStepSchema).default([]),
  /** Verification command run after install to confirm the binary works. */
  verifyCommand: z.string().min(1),
  versionArgs: z.array(z.string()).min(1),
  versionRegex: z.string().min(1),
  /** Explicit uninstall commands/paths descriptions. */
  uninstallSteps: z.array(z.string()).min(1),
  /** Optional GitHub release binary fallback when system packages / compilers are unavailable. */
  releaseFallback: ReleaseFallbackSchema.optional(),
  /** Human-friendly estimates shown in UI & Issues panel. */
  sizeEstimate: z.string().min(1),
  sizeMb: z.number().int().positive(),
  timeEstimate: z.string().min(1),
  /** Standard install locations (never under ~/reconflow or /var/lib/reconflow-agent). */
  installPaths: InstallPathsSchema,
  /** Optional warning/note displayed in UI & docs (e.g. httpx name clash, connect-scan fallback). */
  notes: z.string().optional(),
  /** When true, included in `ALLOWLISTED_TOOLS` and Go agent allowlist. */
  agentAllowlisted: z.boolean().default(true),
  /** Dependency ordering tier: 1=system/apt, 2=go-install, 3=uv-tool, 4=git-clone-venv, 5=release-binary. */
  installOrderTier: z.number().int().min(1).max(5).default(2),
  /** SPDX or upstream license identifier (populated from packages/recipes/toolLicenses.ts). */
  license: z.string().optional(),
  /** Upstream license URL shown before install in UI. */
  licenseUrl: z.string().optional(),
  /** Redistribution policy: commercial images MUST NOT bundle `downloaded-at-install` tools. */
  redistribution: z.enum(['bundled', 'downloaded-at-install']).optional(),
});

export type ToolRecipe = z.infer<typeof ToolRecipeSchema>;
export type ToolRecipeInput = z.input<typeof ToolRecipeSchema>;

export function validateToolRecipe(recipe: ToolRecipeInput): ToolRecipe {
  return ToolRecipeSchema.parse(recipe);
}
