// SPDX-License-Identifier: AGPL-3.0-only
/**
 * ReconFlow Plans & Limits Configuration — Single Editable Source of Truth.
 *
 * IMPORTANT: Do NOT hard-code prices in UI components. Ship placeholders
 * (`price: null` → displayed as "Coming soon" or "Contact sales") until you
 * finalize pricing and enter your provider plan IDs in `BILLING_PRODUCT_IDS`.
 */

export const PLAN_IDS = ['community', 'pro', 'team', 'enterprise'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const BILLING_INTERVALS = ['monthly', 'annual'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const SUPPORTED_CURRENCIES = ['INR', 'USD'] as const;
export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];

/** Shared API & UI enum of every gated feature key (matching Matrix B1). */
export const FEATURE_KEYS = [
  'workflow_builder',
  'byos_agent_toolbox',
  'notifications_basic',
  'notifications_automated',
  'continuous_monitoring',
  'reports_text_export',
  'reports_branded_pdf',
  'reports_client_logo',
  'reports_white_label',
  'roles_and_shared_workspaces',
  'custom_roles',
  'engagement_workspaces',
  'approval_before_active',
  'approval_multi_step',
  'org_policies_basic',
  'org_policies_full',
  'integrations_webhook_out',
  'integrations_github_issues',
  'integrations_jira_defectdojo',
  'integrations_servicenow_custom',
  'api_access_read_only',
  'api_access_full',
  'api_access_scoped',
  'audit_log_view',
  'audit_log_export',
  'audit_log_tamper_evident',
  'siem_streaming',
  'sso_saml_oidc',
  'scim_provisioning',
  'external_secrets_byok',
  'fleet_management_basic',
  'fleet_management_full',
  'ha_multi_worker_airgap',
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

export const LIMIT_KEYS = [
  'maxUsers',
  'maxWorkflows',
  'maxRunsPerMonth',
  'runRetentionDays',
  'maxSchedules',
  'minScheduleIntervalMin',
  'maxMonitoredTargets',
  'auditRetentionDays',
  'storageGb',
  'maxFilesPerWorkflow',
  'seatSoftOverageMargin',
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

export type PlanLimits = Record<LimitKey, number>;

export interface PlanPricePlaceholder {
  monthly: number | null;
  annual: number | null;
}

export interface PlanDefinition {
  id: PlanId;
  name: string;
  tagline: string;
  audience: string;
  editionLabel: string;
  selfHostLicenseRequired: boolean;
  trialDays: number;
  contactSales: boolean;
  /** Editable price placeholders (null = show "Coming soon" / "Contact sales"). */
  prices: Record<CurrencyCode, PlanPricePlaceholder>;
  supportTier: string;
  features: Record<FeatureKey, boolean>;
  limits: PlanLimits;
}

export const PLANS_CONFIG: Record<PlanId, PlanDefinition> = {
  community: {
    id: 'community',
    name: 'Community',
    tagline: 'Free forever for solo hunters & self-hosters.',
    audience: 'Individual researchers (AGPL-3.0)',
    editionLabel: 'Community (AGPL-3.0)',
    selfHostLicenseRequired: false,
    trialDays: 0,
    contactSales: false,
    prices: {
      INR: { monthly: 0, annual: 0 },
      USD: { monthly: 0, annual: 0 },
    },
    supportTier: 'Community (GitHub & Discord)',
    features: {
      workflow_builder: true,
      byos_agent_toolbox: true,
      notifications_basic: true,
      notifications_automated: false,
      continuous_monitoring: false,
      reports_text_export: true,
      reports_branded_pdf: false,
      reports_client_logo: false,
      reports_white_label: false,
      roles_and_shared_workspaces: false,
      custom_roles: false,
      engagement_workspaces: false,
      approval_before_active: false,
      approval_multi_step: false,
      org_policies_basic: false,
      org_policies_full: false,
      integrations_webhook_out: true,
      integrations_github_issues: false,
      integrations_jira_defectdojo: false,
      integrations_servicenow_custom: false,
      api_access_read_only: true,
      api_access_full: false,
      api_access_scoped: false,
      audit_log_view: true,
      audit_log_export: false,
      audit_log_tamper_evident: false,
      siem_streaming: false,
      sso_saml_oidc: false,
      scim_provisioning: false,
      external_secrets_byok: false,
      fleet_management_basic: false,
      fleet_management_full: false,
      ha_multi_worker_airgap: false,
    },
    limits: {
      maxUsers: 1,
      maxWorkflows: 10,
      maxRunsPerMonth: 150,
      runRetentionDays: 30,
      maxSchedules: 2,
      minScheduleIntervalMin: 1440, // daily
      maxMonitoredTargets: 0,
      auditRetentionDays: 7,
      storageGb: 1,
      maxFilesPerWorkflow: 1000,
      seatSoftOverageMargin: 0,
    },
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    tagline: 'Hosted convenience & monitoring for one researcher.',
    audience: 'Solo bug bounty hunters & freelancers',
    editionLabel: 'Pro',
    selfHostLicenseRequired: true,
    trialDays: 0,
    contactSales: false,
    prices: {
      INR: { monthly: null, annual: null },
      USD: { monthly: null, annual: null },
    },
    supportTier: 'Email support',
    features: {
      workflow_builder: true,
      byos_agent_toolbox: true,
      notifications_basic: true,
      notifications_automated: true,
      continuous_monitoring: true,
      reports_text_export: true,
      reports_branded_pdf: true,
      reports_client_logo: false,
      reports_white_label: false,
      roles_and_shared_workspaces: false,
      custom_roles: false,
      engagement_workspaces: false,
      approval_before_active: false,
      approval_multi_step: false,
      org_policies_basic: false,
      org_policies_full: false,
      integrations_webhook_out: true,
      integrations_github_issues: true,
      integrations_jira_defectdojo: false,
      integrations_servicenow_custom: false,
      api_access_read_only: true,
      api_access_full: true,
      api_access_scoped: false,
      audit_log_view: true,
      audit_log_export: false,
      audit_log_tamper_evident: false,
      siem_streaming: false,
      sso_saml_oidc: false,
      scim_provisioning: false,
      external_secrets_byok: false,
      fleet_management_basic: false,
      fleet_management_full: false,
      ha_multi_worker_airgap: false,
    },
    limits: {
      maxUsers: 1,
      maxWorkflows: 50,
      maxRunsPerMonth: 1500,
      runRetentionDays: 90,
      maxSchedules: 10,
      minScheduleIntervalMin: 60, // hourly
      maxMonitoredTargets: 5,
      auditRetentionDays: 30,
      storageGb: 10,
      maxFilesPerWorkflow: 10000,
      seatSoftOverageMargin: 0,
    },
  },
  team: {
    id: 'team',
    name: 'Team',
    tagline: 'Shared workspaces, RBAC, scope records & approvals.',
    audience: 'Security teams & VAPT consultancies',
    editionLabel: 'Team',
    selfHostLicenseRequired: true,
    trialDays: 14,
    contactSales: false,
    prices: {
      INR: { monthly: null, annual: null },
      USD: { monthly: null, annual: null },
    },
    supportTier: 'Priority email support',
    features: {
      workflow_builder: true,
      byos_agent_toolbox: true,
      notifications_basic: true,
      notifications_automated: true,
      continuous_monitoring: true,
      reports_text_export: true,
      reports_branded_pdf: true,
      reports_client_logo: true,
      reports_white_label: false,
      roles_and_shared_workspaces: true,
      custom_roles: false,
      engagement_workspaces: true,
      approval_before_active: true,
      approval_multi_step: false,
      org_policies_basic: true,
      org_policies_full: false,
      integrations_webhook_out: true,
      integrations_github_issues: true,
      integrations_jira_defectdojo: true,
      integrations_servicenow_custom: false,
      api_access_read_only: true,
      api_access_full: true,
      api_access_scoped: false,
      audit_log_view: true,
      audit_log_export: true,
      audit_log_tamper_evident: false,
      siem_streaming: false,
      sso_saml_oidc: false,
      scim_provisioning: false,
      external_secrets_byok: false,
      fleet_management_basic: true,
      fleet_management_full: false,
      ha_multi_worker_airgap: false,
    },
    limits: {
      maxUsers: 10,
      maxWorkflows: 250,
      maxRunsPerMonth: 10000,
      runRetentionDays: 365,
      maxSchedules: 50,
      minScheduleIntervalMin: 15, // 15 min
      maxMonitoredTargets: 50,
      auditRetentionDays: 365,
      storageGb: 100,
      maxFilesPerWorkflow: 50000,
      seatSoftOverageMargin: 1, // soft warn at 100%, block adding beyond seats+1
    },
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    tagline: 'SSO, SCIM, BYOK, tamper-evident SIEM audit & air-gap.',
    audience: 'Large organizations & regulated teams',
    editionLabel: 'Enterprise',
    selfHostLicenseRequired: true,
    trialDays: 0,
    contactSales: true,
    prices: {
      INR: { monthly: null, annual: null },
      USD: { monthly: null, annual: null },
    },
    supportTier: 'SLA, onboarding & security review',
    features: {
      workflow_builder: true,
      byos_agent_toolbox: true,
      notifications_basic: true,
      notifications_automated: true,
      continuous_monitoring: true,
      reports_text_export: true,
      reports_branded_pdf: true,
      reports_client_logo: true,
      reports_white_label: true,
      roles_and_shared_workspaces: true,
      custom_roles: true,
      engagement_workspaces: true,
      approval_before_active: true,
      approval_multi_step: true,
      org_policies_basic: true,
      org_policies_full: true,
      integrations_webhook_out: true,
      integrations_github_issues: true,
      integrations_jira_defectdojo: true,
      integrations_servicenow_custom: true,
      api_access_read_only: true,
      api_access_full: true,
      api_access_scoped: true,
      audit_log_view: true,
      audit_log_export: true,
      audit_log_tamper_evident: true,
      siem_streaming: true,
      sso_saml_oidc: true,
      scim_provisioning: true,
      external_secrets_byok: true,
      fleet_management_basic: true,
      fleet_management_full: true,
      ha_multi_worker_airgap: true,
    },
    limits: {
      maxUsers: 1000,
      maxWorkflows: 5000,
      maxRunsPerMonth: 250000,
      runRetentionDays: 3650,
      maxSchedules: 500,
      minScheduleIntervalMin: 5,
      maxMonitoredTargets: 5000,
      auditRetentionDays: 3650,
      storageGb: 1000,
      maxFilesPerWorkflow: 500000,
      seatSoftOverageMargin: 5,
    },
  },
};

export const PLAN_LIST: PlanDefinition[] = PLAN_IDS.map((id) => PLANS_CONFIG[id]);

export function minimumPlanForFeature(feature: FeatureKey): PlanId {
  for (const id of PLAN_IDS) {
    if (PLANS_CONFIG[id].features[feature]) return id;
  }
  return 'enterprise';
}

export function formatPlanPrice(
  planId: PlanId,
  currency: CurrencyCode,
  interval: BillingInterval,
): string {
  const plan = PLANS_CONFIG[planId];
  if (plan.contactSales) return 'Contact sales';
  const amount = plan.prices[currency][interval];
  if (amount === null) return 'Coming soon';
  if (amount === 0) return currency === 'INR' ? '₹0' : '$0';
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}

/** Human-readable metadata for locked-feature panels & upgrade hints. */
export const FEATURE_DESCRIPTIONS: Record<
  FeatureKey,
  { title: string; summary: string; example: string }
> = {
  workflow_builder: { title: 'Workflow builder', summary: 'Visual node-based recon DAG builder.', example: 'Chain subfinder → httpx → nuclei.' },
  byos_agent_toolbox: { title: 'BYOS, Agent & Toolbox', summary: 'Run on SSH servers, agents, or Kali toolbox.', example: 'Isolate scans on your own VPS.' },
  notifications_basic: { title: 'Basic notifications', summary: 'Notify Slack/Discord/email on manual runs.', example: 'Ping Slack when a manual run finishes.' },
  notifications_automated: { title: 'Automated notifications', summary: 'Alerts for scheduled and background runs.', example: 'Send Telegram alerts on hourly diffs.' },
  continuous_monitoring: { title: 'Continuous monitoring', summary: 'Scheduled re-runs with diff detection and alerts.', example: 'Alert when new subdomains or ports appear.' },
  reports_text_export: { title: 'JSON / CSV / Markdown export', summary: 'Download structured results and summaries.', example: 'Export Attack Surface Map as Markdown.' },
  reports_branded_pdf: { title: 'Branded PDF reports', summary: 'Generate formatted PDF reports directly.', example: 'Export a clean weekly recon PDF.' },
  reports_client_logo: { title: 'Client-ready reports', summary: 'Embed your consultancy logo and engagement summary.', example: 'Deliver Acme Corp VAPT recon PDF.' },
  reports_white_label: { title: 'White-label reports', summary: 'Custom templates with zero ReconFlow branding.', example: 'Match your enterprise reporting template.' },
  roles_and_shared_workspaces: { title: 'Shared workspaces & RBAC', summary: 'Collaborate with Owner, Admin, Member, and Viewer roles.', example: 'Invite a teammate as read-only Viewer.' },
  custom_roles: { title: 'Custom roles', summary: 'Define granular per-action permissions.', example: 'Allow QA to run passive nodes only.' },
  engagement_workspaces: { title: 'Engagement workspaces', summary: 'One workspace per client with scope & ROE records.', example: 'Track signed SOW dates and approved scope.' },
  approval_before_active: { title: 'Approval before active nodes', summary: 'Require review before active scanners execute.', example: 'Admin approves nmap/nuclei runs first.' },
  approval_multi_step: { title: 'Multi-step approvals', summary: 'Require sequential sign-off from security leads.', example: 'Engagement Lead + Client Owner sign-off.' },
  org_policies_basic: { title: 'Basic org policies', summary: 'Mandatory scope guards and blocked flags.', example: 'Require scope list before any run.' },
  org_policies_full: { title: 'Full org policies', summary: 'Allowed server lists, tool bans, and enforced guardrails.', example: 'Disallow active scans outside EU nodes.' },
  integrations_webhook_out: { title: 'Outbound webhooks', summary: 'POST run events to your own HTTP endpoint.', example: 'Push JSON payloads to n8n or Zapier.' },
  integrations_github_issues: { title: 'GitHub Issues integration', summary: 'Open issues automatically from findings.', example: 'Create an issue for high-severity hits.' },
  integrations_jira_defectdojo: { title: 'Jira & DefectDojo', summary: 'Sync findings to Jira tickets or DefectDojo.', example: 'Import nuclei hits into DefectDojo.' },
  integrations_servicenow_custom: { title: 'ServiceNow & custom', summary: 'Enterprise ticketing and custom connectors.', example: 'Route findings to ServiceNow incidents.' },
  api_access_read_only: { title: 'Read-only API', summary: 'Query runs and exports programmatically.', example: 'Fetch latest subdomain list via API.' },
  api_access_full: { title: 'Full API & personal tokens', summary: 'Trigger workflows and manage resources via API.', example: 'Trigger recon from CI pipelines.' },
  api_access_scoped: { title: 'Scoped API tokens', summary: 'Restrict tokens to specific engagements and actions.', example: 'Grant read-only token for one client.' },
  audit_log_view: { title: 'Audit log', summary: 'Every event is recorded in all editions.', example: 'Inspect who ran nuclei against example.com.' },
  audit_log_export: { title: 'Audit log export', summary: 'Export audit history for client or SOC review.', example: 'Download 1-year CSV audit bundle.' },
  audit_log_tamper_evident: { title: 'Tamper-evident audit log', summary: 'Hash-chained audit entries for compliance.', example: 'Cryptographically verify log integrity.' },
  siem_streaming: { title: 'SIEM streaming', summary: 'Stream audit logs to Splunk, Elastic, or Sentinel.', example: 'Forward JSON lines over TLS webhook.' },
  sso_saml_oidc: { title: 'SSO (SAML / OIDC)', summary: 'Single sign-on with Okta, Entra ID, or Google Workspace.', example: 'Enforce SAML login for all employees.' },
  scim_provisioning: { title: 'SCIM provisioning', summary: 'Automatically sync users and groups from your IdP.', example: 'Deprovision departing analysts instantly.' },
  external_secrets_byok: { title: 'External secrets & BYOK', summary: 'Vault/cloud secret managers and customer-managed keys.', example: 'Wrap org DEK with AWS KMS CMK.' },
  fleet_management_basic: { title: 'Basic fleet management', summary: 'Share servers and agents across teammates.', example: 'Assign a shared scanner pool to a team.' },
  fleet_management_full: { title: 'Full fleet management', summary: 'Central agent updates, quotas, and pool routing.', example: 'Roll out agent upgrades organization-wide.' },
  ha_multi_worker_airgap: { title: 'HA & Air-gapped install', summary: 'Multiple workers and offline deployment support.', example: 'Run air-gapped with signed Ed25519 key.' },
};
