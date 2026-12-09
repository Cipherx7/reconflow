/**
 * Pure state machine & gating logic for the AddServerWizard (6 steps).
 *
 * Guarantees that:
 *  - Navigating forward never falsely marks uncompleted steps as "completed".
 *  - Clicking back on an already-completed step keeps its "completed" status
 *    instead of reverting it to "In progress".
 *  - Skipped optional steps (Preflight check, Connection test) render as "skipped",
 *    never as green completed checkmarks.
 *  - Users cannot jump past required prerequisites (Step 1 server creation,
 *    Step 3 permissions confirmation, Step 4 live agent authentication).
 */

export type WizardStep = 1 | 2 | 3 | 4 | 5 | 6;

export const TOTAL_WIZARD_STEPS = 6 as const;

export type WizardStepStatus = 'completed' | 'skipped' | 'current' | 'awaiting' | 'pending' | 'locked';

export interface WizardProgressSnapshot {
  currentStep: WizardStep;
  serverCreated: boolean;
  preflightReceived: boolean;
  preflightSkipped: boolean;
  permissionsConfirmed: boolean;
  installCommandCopied: boolean;
  agentEnrolledOrConnected: boolean;
  agentAuthenticated: boolean;
  connectionTestPassed: boolean;
  connectionTestSkipped: boolean;
  anyToolInstalled: boolean;
}

export interface StepMeta {
  num: WizardStep;
  shortTitle: string;
  title: string;
  optional?: boolean;
}

export const WIZARD_STEPS: StepMeta[] = [
  { num: 1, shortTitle: 'Identity', title: 'Name & system' },
  { num: 2, shortTitle: 'Preflight', title: 'Check server', optional: true },
  { num: 3, shortTitle: 'Permissions', title: 'Permissions' },
  { num: 4, shortTitle: 'Install & connect', title: 'Install & connect' },
  { num: 5, shortTitle: 'Verify', title: 'Test connection', optional: true },
  { num: 6, shortTitle: 'Tools', title: 'Install tools', optional: true },
];

/**
 * Normalizes a persisted step number into the current 6-step wizard numbering.
 * Legacy v1 drafts used 7 steps (4=Install, 5=Connect, 6=Test, 7=Tools).
 */
export function normalizeWizardStep(rawStep: number, schemaVersion?: number): WizardStep {
  const n = Math.floor(Number.isFinite(rawStep) ? rawStep : 1);
  if (schemaVersion !== 2) {
    if (n <= 1) return 1;
    if (n === 2) return 2;
    if (n === 3) return 3;
    if (n === 4 || n === 5) return 4;
    if (n === 6) return 5;
    return 6;
  }
  if (n <= 1) return 1;
  if (n >= 6) return 6;
  return n as WizardStep;
}

/**
 * Returns whether a specific step's actual work is completed.
 */
export function isWizardStepCompleted(stepNum: WizardStep, state: WizardProgressSnapshot): boolean {
  switch (stepNum) {
    case 1:
      return state.serverCreated;
    case 2:
      return state.preflightReceived;
    case 3:
      return state.permissionsConfirmed;
    case 4:
      return state.agentAuthenticated;
    case 5:
      return state.connectionTestPassed;
    case 6:
      return state.anyToolInstalled;
  }
}

/**
 * Returns whether the user is allowed to open/navigate to `targetStep`.
 */
export function canNavigateToStep(targetStep: WizardStep, state: WizardProgressSnapshot): boolean {
  if (targetStep === 1) return true;
  if (targetStep === 2 || targetStep === 3) {
    return state.serverCreated;
  }
  if (targetStep === 4) {
    return state.serverCreated && state.permissionsConfirmed;
  }
  if (targetStep === 5) {
    return state.serverCreated && state.permissionsConfirmed && state.agentAuthenticated;
  }
  if (targetStep === 6) {
    return (
      state.serverCreated &&
      state.permissionsConfirmed &&
      state.agentAuthenticated &&
      (state.connectionTestPassed || state.connectionTestSkipped)
    );
  }
  return false;
}

/**
 * Returns the truthful visual status for a given step in the progress rail.
 * Never infers completion from `currentStep > stepNum`, and never downgrades
 * an already-completed step back to `current` ("In progress") when selected.
 */
export function getWizardStepStatus(stepNum: WizardStep, state: WizardProgressSnapshot): WizardStepStatus {
  if (!canNavigateToStep(stepNum, state)) {
    return 'locked';
  }

  if (isWizardStepCompleted(stepNum, state)) {
    return 'completed';
  }

  if (stepNum === state.currentStep) {
    return 'current';
  }

  if (stepNum === 2 && state.preflightSkipped && state.currentStep > 2) {
    return 'skipped';
  }

  if (stepNum === 5 && state.connectionTestSkipped && state.currentStep > 5) {
    return 'skipped';
  }

  if (stepNum === 4 && state.currentStep > 4 && !state.agentAuthenticated) {
    return 'awaiting';
  }

  return 'pending';
}

/**
 * Explains why a locked step cannot be opened yet (used for tooltips & helper hints).
 */
export function getLockedStepReason(stepNum: WizardStep, state: WizardProgressSnapshot): string | null {
  if (canNavigateToStep(stepNum, state)) return null;
  if (!state.serverCreated) {
    return 'Enter a server name in Step 1 first.';
  }
  if (!state.permissionsConfirmed && stepNum >= 4) {
    return 'Confirm agent permissions in Step 3 first.';
  }
  if (!state.agentAuthenticated && stepNum >= 5) {
    return 'Install and connect the agent in Step 4 before testing or installing tools.';
  }
  if (stepNum === 6 && !state.connectionTestPassed && !state.connectionTestSkipped) {
    return 'Run (or explicitly skip) the connection test in Step 5 first.';
  }
  return 'Complete previous required steps first.';
}

export interface ServerSetupDraft {
  schemaVersion?: 2;
  serverId: string;
  serverName: string;
  step: WizardStep;
  completed: boolean;
  systemChoice?: 'linux' | 'windows' | 'macos' | 'unknown';
  linuxDistro?: string;
  agentMode: 'recon-only' | 'allow-installs';
  preflightSkipped: boolean;
  permissionsConfirmed: boolean;
  installCommandCopied: boolean;
  connectionTestPassed: boolean;
  connectionTestSkipped: boolean;
  customServerUrl: string | null;
  selectedTools?: string[];
  updatedAt: string;
}

export interface ResumableServerSetup {
  serverId: string;
  serverName: string;
  step: WizardStep;
  stepTitle: string;
  reason: string;
  fromDraft: boolean;
}

export interface ServerResumeSubject {
  id: string;
  name: string;
  connectionType?: 'agent' | 'ssh';
  status?: 'pending' | 'onboarding' | 'online' | 'offline' | 'needs_attention';
  onboarded?: boolean;
  agentOnline?: boolean;
  agentPublicKey?: string | null;
  agentRevokedAt?: string | null;
  agentMode?: 'recon-only' | 'allow-installs';
  tools?: Record<string, { installed?: boolean } | undefined>;
}

/**
 * Determines whether an agent server has an unfinished setup and computes the
 * exact WizardStep to resume on when the user clicks "Continue setup".
 */
export function getResumableServerSetup(
  server: ServerResumeSubject,
  draft?: ServerSetupDraft | null,
): ResumableServerSetup | null {
  if (server.connectionType !== 'agent') return null;
  if (server.agentRevokedAt) return null;

  const agentAuthenticated = Boolean(server.agentOnline || server.status === 'online');
  const agentEnrolled = Boolean(server.agentPublicKey || agentAuthenticated);
  const installedToolCount = Object.values(server.tools ?? {}).filter((t) => Boolean(t?.installed)).length;

  const stepTitleFor = (step: WizardStep): string =>
    WIZARD_STEPS.find((s) => s.num === step)?.title ?? `Step ${step}`;

  // Explicit unfinished draft saved when wizard was closed mid-setup
  if (draft && !draft.completed) {
    let resumeStep: WizardStep = normalizeWizardStep(draft.step, draft.schemaVersion);

    if (resumeStep <= 4 && agentAuthenticated) {
      resumeStep = draft.connectionTestPassed || server.onboarded ? 6 : 5;
    } else if (resumeStep >= 5 && !agentAuthenticated) {
      resumeStep = 4;
    }

    const reason =
      resumeStep === 6
        ? 'Resume tool installation'
        : resumeStep === 5
          ? 'Agent connected — verify connection & install tools'
          : resumeStep === 4
            ? 'Waiting for agent installation & connection'
            : `Paused at Step ${resumeStep} of ${TOTAL_WIZARD_STEPS}`;

    return {
      serverId: server.id,
      serverName: server.name,
      step: resumeStep,
      stepTitle: stepTitleFor(resumeStep),
      reason,
      fromDraft: true,
    };
  }

  // Explicitly finished setup
  if (draft?.completed && agentAuthenticated) {
    return null;
  }

  // Heuristic fallback when no local draft exists (e.g. fresh browser or cleared storage)
  if (!agentEnrolled || server.status === 'onboarding' || server.status === 'pending') {
    return {
      serverId: server.id,
      serverName: server.name,
      step: 4,
      stepTitle: stepTitleFor(4),
      reason: 'Agent not yet installed or connected',
      fromDraft: false,
    };
  }

  if (agentAuthenticated && !server.onboarded) {
    return {
      serverId: server.id,
      serverName: server.name,
      step: 5,
      stepTitle: stepTitleFor(5),
      reason: 'Agent connected — run connection test & install tools',
      fromDraft: false,
    };
  }

  if (agentAuthenticated && server.agentMode === 'allow-installs' && installedToolCount === 0) {
    return {
      serverId: server.id,
      serverName: server.name,
      step: 6,
      stepTitle: stepTitleFor(6),
      reason: 'No recon tools installed yet',
      fromDraft: false,
    };
  }

  return null;
}
