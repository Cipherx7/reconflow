/**
 * Pure state machine & gating logic for the AddServerWizard.
 *
 * Guarantees that:
 *  - Navigating forward never falsely marks uncompleted steps as "completed".
 *  - Skipped optional steps (Preflight check, Connection test) render as "skipped",
 *    never as green completed checkmarks.
 *  - Users cannot jump past required prerequisites (Step 1 server creation,
 *    Step 3 permissions confirmation, Step 5 live agent authentication).
 */

export type WizardStep = 1 | 2 | 3 | 4 | 5 | 6 | 7;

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
  { num: 4, shortTitle: 'Install', title: 'Install agent' },
  { num: 5, shortTitle: 'Connect', title: 'Connect' },
  { num: 6, shortTitle: 'Verify', title: 'Test connection', optional: true },
  { num: 7, shortTitle: 'Tools', title: 'Install tools', optional: true },
];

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
    return state.serverCreated && state.permissionsConfirmed;
  }
  if (targetStep === 6) {
    return state.serverCreated && state.permissionsConfirmed && state.agentAuthenticated;
  }
  if (targetStep === 7) {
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
 * Never infers completion from `currentStep > stepNum`.
 */
export function getWizardStepStatus(stepNum: WizardStep, state: WizardProgressSnapshot): WizardStepStatus {
  if (!canNavigateToStep(stepNum, state)) {
    return 'locked';
  }

  const isCompleted = (() => {
    switch (stepNum) {
      case 1:
        return state.serverCreated;
      case 2:
        return state.preflightReceived;
      case 3:
        return state.permissionsConfirmed;
      case 4:
        return state.agentEnrolledOrConnected;
      case 5:
        return state.agentAuthenticated;
      case 6:
        return state.connectionTestPassed;
      case 7:
        return state.anyToolInstalled;
    }
  })();

  if (stepNum === state.currentStep) {
    return 'current';
  }

  if (isCompleted) {
    return 'completed';
  }

  if (stepNum === 2 && state.preflightSkipped && state.currentStep > 2) {
    return 'skipped';
  }

  if (stepNum === 6 && state.connectionTestSkipped && state.currentStep > 6) {
    return 'skipped';
  }

  if (stepNum === 4 && state.currentStep > 4 && !state.agentEnrolledOrConnected) {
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
  if (!state.agentAuthenticated && stepNum >= 6) {
    return 'Install and connect the agent in Steps 4–5 before testing or installing tools.';
  }
  if (stepNum === 7 && !state.connectionTestPassed && !state.connectionTestSkipped) {
    return 'Run (or explicitly skip) the connection test in Step 6 first.';
  }
  return 'Complete previous required steps first.';
}
