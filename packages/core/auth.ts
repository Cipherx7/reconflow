/**
 * Pluggable Authentication Provider contract.
 *
 * ReconFlow defaults to anonymous recovery-key workspaces (zero sign-up, zero
 * third-party identity providers) plus an optional single-password instance gate
 * (`AUTH_MODE=password`). If multi-user accounts are needed later, implement this
 * interface without modifying route handlers.
 */

import type { WorkspaceUser } from '../../src/shared/types';

export interface AuthRequestContext {
  workspaceIdHeader?: string;
  workspaceIdQuery?: string;
  authorizationHeader?: string;
  authVerifierQuery?: string;
  cookieHeader?: string;
  adminTokenHeader?: string;
}

export interface AuthVerificationResult {
  authenticated: boolean;
  principal?: WorkspaceUser;
  error?: string;
  statusCode?: 401 | 403;
}

export interface AuthProvider {
  readonly name: string;
  authenticate(ctx: AuthRequestContext): Promise<AuthVerificationResult>;
}
