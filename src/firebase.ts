import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type {
  ScopeConfig,
  WorkflowEdgeInstance,
  WorkflowGraph,
  WorkflowNodeInstance,
  WorkflowSettings,
} from './shared/types';

export const firebaseApp = initializeApp(firebaseConfig);
export const firestoreDb = getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId);
export const firebaseAuth = getAuth(firebaseApp);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: Array<{
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: firebaseAuth.currentUser?.uid,
      email: firebaseAuth.currentUser?.email,
      emailVerified: firebaseAuth.currentUser?.emailVerified,
      isAnonymous: firebaseAuth.currentUser?.isAnonymous,
      tenantId: firebaseAuth.currentUser?.tenantId,
      providerInfo:
        firebaseAuth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) ?? [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(firestoreDb, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration. Firestore client appears offline.');
    }
    // Permission-denied on test/connection is expected under default-deny rules and confirms connectivity.
  }
}
void testConnection();

export type CloudVersionTrigger = 'manual' | 'pre_navigate' | 'restore' | 'autosave';

export interface CloudWorkflowVersionSettings {
  schedule: string;
  defaultRate: number;
  concurrencyPerServer: number;
  nodeTimeoutMin: number;
  runTimeoutMin: number;
  notifyOnNew: boolean;
}

export interface CloudWorkflowVersionScope {
  inScope: string[];
  outOfScope: string[];
  notes: string;
  authorized: boolean;
}

export interface CloudWorkflowVersionRecord {
  versionId: string;
  workflowId: string;
  ownerId: string;
  versionNumber: number;
  label: string;
  trigger: CloudVersionTrigger;
  name: string;
  description: string;
  targetLabel: string;
  nodeCount: number;
  edgeCount: number;
  nodes: WorkflowNodeInstance[];
  edges: WorkflowEdgeInstance[];
  scope: CloudWorkflowVersionScope;
  settings: CloudWorkflowVersionSettings;
  createdAtIso: string;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function sanitizeIdSegment(raw: string, maxLen: number): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : 'wf';
}

/**
 * Deterministic per-user Cloud Firestore document ID so two users editing
 * workflows with identical local IDs (e.g. default templates) never collide.
 */
export function buildCloudWorkflowDocId(uid: string, localWorkflowId: string): string {
  const userPart = sanitizeIdSegment(uid, 32);
  const wfPart = sanitizeIdSegment(localWorkflowId, 90);
  const combined = `${userPart}__${wfPart}`.slice(0, 128);
  if (!VALID_ID_RE.test(combined)) {
    throw new Error('Invalid cloud workflow identifier.');
  }
  return combined;
}

function clampString(value: string | undefined | null, maxLen: number, fallback = ''): string {
  const str = typeof value === 'string' ? value.trim() : '';
  const resolved = str.length > 0 ? str : fallback;
  return resolved.slice(0, maxLen);
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function sanitizeFirestoreValue(value: unknown): unknown {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeFirestoreValue(item))
      .filter((item) => item !== undefined);
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      const sanitized = sanitizeFirestoreValue(v);
      if (sanitized !== undefined) {
        out[k] = sanitized;
      }
    }
    return out;
  }
  return undefined;
}

function buildValidatedScope(scope: ScopeConfig): CloudWorkflowVersionScope {
  const inScope = (Array.isArray(scope.inScope) ? scope.inScope : [])
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim().slice(0, 200))
    .filter((entry) => entry.length > 0)
    .slice(0, 100);
  const outOfScope = (Array.isArray(scope.outOfScope) ? scope.outOfScope : [])
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim().slice(0, 200))
    .filter((entry) => entry.length > 0)
    .slice(0, 100);
  return {
    inScope,
    outOfScope,
    notes: clampString(scope.notes, 1000, ''),
    authorized: Boolean(scope.authorized),
  };
}

function buildValidatedSettings(settings?: WorkflowSettings): CloudWorkflowVersionSettings {
  return {
    schedule: clampString(settings?.schedule, 100, 'manual'),
    defaultRate: clampInt(settings?.defaultRate, 1, 500, 50),
    concurrencyPerServer: clampInt(settings?.concurrencyPerServer, 1, 20, 3),
    nodeTimeoutMin: clampInt(settings?.nodeTimeoutMin, 1, 1440, 30),
    runTimeoutMin: clampInt(settings?.runTimeoutMin, 1, 2880, 180),
    notifyOnNew: Boolean(settings?.notifyOnNew),
  };
}

export function getCloudAuthUser(): User | null {
  return firebaseAuth.currentUser;
}

export function isCloudUserVerified(user: User | null = firebaseAuth.currentUser): boolean {
  return Boolean(user && user.emailVerified);
}

export function onCloudAuthChanged(callback: (user: User | null) => void): Unsubscribe {
  return onAuthStateChanged(firebaseAuth, callback);
}

export async function signInWithGoogleCloud(): Promise<User> {
  const result = await signInWithPopup(firebaseAuth, googleProvider);
  return result.user;
}

export async function signOutCloud(): Promise<void> {
  await signOut(firebaseAuth);
}

export async function saveWorkflowVersionToCloud(
  workflow: WorkflowGraph,
  opts?: { label?: string; trigger?: CloudVersionTrigger },
): Promise<CloudWorkflowVersionRecord> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Sign in with a verified Google account to save cloud version history.');
  }

  const cloudWorkflowId = buildCloudWorkflowDocId(user.uid, workflow.id);
  const parentPath = `cloudWorkflows/${cloudWorkflowId}`;
  const parentRef = doc(firestoreDb, 'cloudWorkflows', cloudWorkflowId);

  let existingLatestVersion = 0;
  let parentExists = false;

  try {
    const parentSnap = await getDoc(parentRef);
    if (parentSnap.exists()) {
      parentExists = true;
      const data = parentSnap.data() as { latestVersionNumber?: number };
      existingLatestVersion = typeof data.latestVersionNumber === 'number' ? data.latestVersionNumber : 0;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, parentPath);
  }

  const nextVersionNumber = Math.min(10000, Math.max(1, existingLatestVersion + 1));
  const randomSuffix = Math.random().toString(36).slice(2, 8);
  const versionId = sanitizeIdSegment(`v${nextVersionNumber}_${Date.now().toString(36)}_${randomSuffix}`, 120);
  const versionPath = `${parentPath}/versions/${versionId}`;
  const versionRef = doc(firestoreDb, 'cloudWorkflows', cloudWorkflowId, 'versions', versionId);

  const sanitizedNodes = workflow.nodes
    .slice(0, 200)
    .map((n) => sanitizeFirestoreValue(n) as WorkflowNodeInstance);
  const sanitizedEdges = workflow.edges
    .slice(0, 500)
    .map((e) => sanitizeFirestoreValue(e) as WorkflowEdgeInstance);

  const name = clampString(workflow.name, 140, 'Untitled workflow');
  const description = clampString(workflow.description, 1000, '');
  const targetLabel = clampString(workflow.targetLabel ?? workflow.scope.inScope[0] ?? '', 200, '');
  const trigger: CloudVersionTrigger = opts?.trigger ?? 'manual';
  const defaultLabel =
    trigger === 'pre_navigate'
      ? 'Saved before leaving editor'
      : trigger === 'restore'
        ? 'Restored snapshot'
        : `Snapshot v${nextVersionNumber}`;
  const label = clampString(opts?.label, 160, defaultLabel);
  const scope = buildValidatedScope(workflow.scope);
  const settings = buildValidatedSettings(workflow.settings);

  const batch = writeBatch(firestoreDb);

  if (parentExists) {
    batch.update(parentRef, {
      name,
      targetLabel,
      latestVersionNumber: nextVersionNumber,
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.set(parentRef, {
      workflowId: cloudWorkflowId,
      ownerId: user.uid,
      name,
      targetLabel,
      latestVersionNumber: nextVersionNumber,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  batch.set(versionRef, {
    versionId,
    workflowId: cloudWorkflowId,
    ownerId: user.uid,
    versionNumber: nextVersionNumber,
    label,
    trigger,
    name,
    description,
    targetLabel,
    nodeCount: sanitizedNodes.length,
    edgeCount: sanitizedEdges.length,
    nodes: sanitizedNodes,
    edges: sanitizedEdges,
    scope,
    settings,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, versionPath);
  }

  return {
    versionId,
    workflowId: cloudWorkflowId,
    ownerId: user.uid,
    versionNumber: nextVersionNumber,
    label,
    trigger,
    name,
    description,
    targetLabel,
    nodeCount: sanitizedNodes.length,
    edgeCount: sanitizedEdges.length,
    nodes: sanitizedNodes,
    edges: sanitizedEdges,
    scope,
    settings,
    createdAtIso: new Date().toISOString(),
  };
}

export function subscribeWorkflowVersions(
  localWorkflowId: string,
  onVersions: (versions: CloudWorkflowVersionRecord[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    onVersions([]);
    return () => {};
  }

  const cloudWorkflowId = buildCloudWorkflowDocId(user.uid, localWorkflowId);
  const versionsPath = `cloudWorkflows/${cloudWorkflowId}/versions`;
  const versionsCol = collection(firestoreDb, 'cloudWorkflows', cloudWorkflowId, 'versions');
  const q = query(versionsCol, where('ownerId', '==', user.uid));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: CloudWorkflowVersionRecord[] = snapshot.docs.map((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        const rawTs = d.createdAt;
        const createdAtIso =
          rawTs instanceof Timestamp
            ? rawTs.toDate().toISOString()
            : typeof rawTs === 'string'
              ? rawTs
              : new Date().toISOString();

        return {
          versionId: String(d.versionId ?? docSnap.id),
          workflowId: String(d.workflowId ?? cloudWorkflowId),
          ownerId: String(d.ownerId ?? user.uid),
          versionNumber: typeof d.versionNumber === 'number' ? d.versionNumber : 1,
          label: typeof d.label === 'string' ? d.label : 'Snapshot',
          trigger: (d.trigger as CloudVersionTrigger) ?? 'manual',
          name: typeof d.name === 'string' ? d.name : 'Untitled workflow',
          description: typeof d.description === 'string' ? d.description : '',
          targetLabel: typeof d.targetLabel === 'string' ? d.targetLabel : '',
          nodeCount: typeof d.nodeCount === 'number' ? d.nodeCount : 0,
          edgeCount: typeof d.edgeCount === 'number' ? d.edgeCount : 0,
          nodes: Array.isArray(d.nodes) ? (d.nodes as WorkflowNodeInstance[]) : [],
          edges: Array.isArray(d.edges) ? (d.edges as WorkflowEdgeInstance[]) : [],
          scope: (d.scope as CloudWorkflowVersionScope) ?? {
            inScope: [],
            outOfScope: [],
            notes: '',
            authorized: false,
          },
          settings: (d.settings as CloudWorkflowVersionSettings) ?? {
            schedule: 'manual',
            defaultRate: 50,
            concurrencyPerServer: 3,
            nodeTimeoutMin: 30,
            runTimeoutMin: 180,
            notifyOnNew: false,
          },
          createdAtIso,
        };
      });

      items.sort((a, b) => b.versionNumber - a.versionNumber);
      onVersions(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, versionsPath);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function deleteWorkflowVersionFromCloud(
  localWorkflowId: string,
  versionId: string,
): Promise<void> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Sign in with a verified Google account to manage cloud version history.');
  }
  const cloudWorkflowId = buildCloudWorkflowDocId(user.uid, localWorkflowId);
  const safeVersionId = sanitizeIdSegment(versionId, 128);
  const path = `cloudWorkflows/${cloudWorkflowId}/versions/${safeVersionId}`;
  try {
    await deleteDoc(doc(firestoreDb, 'cloudWorkflows', cloudWorkflowId, 'versions', safeVersionId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
