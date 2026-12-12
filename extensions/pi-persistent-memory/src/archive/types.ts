import type { Scope } from '../types.ts';

export type WorkflowType = 'planned' | 'direct';

export type ArchivePromptScope = 'session' | 'window';

export type ArchiveSearchMode = 'hybrid' | 'semantic' | 'fts5';

export interface ArchiveManifestEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface WorkflowArchiveRecord {
  id: number;
  scope_key: string;
  project_key: string | null;
  workflow_type: WorkflowType;
  slug: string;
  commit_sha: string;
  summary: string;
  artifacts_markdown: string;
  artifacts_manifest_json: string;
  started_at: string;
  finished_at: string;
  linked_memory_ids_json: string;
  linked_prompt_ids_json: string;
  content_version: number;
  indexing_status: 'pending' | 'indexed' | 'failed';
  pending_reason: string | null;
  session_id: string;
  created_at: string;
  updated_at: string;
}

export interface ArchiveSourcePayload {
  workflowType: WorkflowType;
  slug: string;
  artifactsMarkdown: string;
  artifactsManifest: ArchiveManifestEntry[];
  derivedStartedAtMs: number | null;
  derivedSessionIds?: string[];
}

export interface CreateWorkflowArchiveInput {
  scopeKey: string;
  projectKey: string | null;
  workflowType: WorkflowType;
  slug: string;
  commitSha: string;
  summary: string;
  artifactsMarkdown: string;
  artifactsManifest: ArchiveManifestEntry[];
  startedAt: string;
  finishedAt: string;
  sessionId: string;
  promptScope?: ArchivePromptScope;
  promptSessionIds?: string[];
}

export interface SaveArchiveInput {
  changeDir?: string;
  markdownContent?: string;
  summary: string;
  commitSha: string;
  slug?: string;
  startedAt?: string;
  finishedAt?: string;
  promptScope?: ArchivePromptScope;
  sessionIds?: string[];
  promptSessionId?: string;
  cwd: string;
}

export interface SaveArchiveResult {
  archive: WorkflowArchiveRecord;
  linked_memory_ids: number[];
  linked_prompt_ids: number[];
  artifact_count: number;
  committed: boolean;
  indexed: boolean;
  stale?: boolean;
  pending_reason?: string | null;
  warnings: string[];
  error?: { category: string; code: string; message: string };
}

export interface ArchiveSearchResultItem {
  id: number;
  archive_id: number;
  workflow_type: WorkflowType;
  slug: string;
  commit_sha: string;
  summary: string;
  excerpt: string;
  started_at: string;
  finished_at: string;
  indexing_status: 'pending' | 'indexed' | 'failed';
  scope: Scope;
  score: number;
  artifact_count: number;
}

export interface ArchiveSearchEnvelope {
  domain: 'workflow_archive';
  action: 'search';
  status: 'ok';
  requested_mode: ArchiveSearchMode;
  actual_mode: ArchiveSearchMode;
  scope: {
    kind: 'global' | 'project';
    project?: string;
    explicit_global: boolean;
  };
  results: ArchiveSearchResultItem[];
  count: number;
  has_more: boolean;
  next_cursor: string | null;
  warnings: string[];
}

export interface ArchiveListResultItem {
  id: number;
  archive_id: number;
  workflow_type: WorkflowType;
  slug: string;
  commit_sha: string;
  summary: string;
  started_at: string;
  finished_at: string;
  indexing_status: 'pending' | 'indexed' | 'failed';
  scope: Scope;
  artifact_count: number;
  linked_memory_ids: number[];
  linked_prompt_ids: number[];
}

export interface ArchiveListEnvelope {
  domain: 'workflow_archive';
  action: 'list';
  items: ArchiveListResultItem[];
  count: number;
  scope: {
    kind: 'global' | 'project';
    project?: string;
    explicit_global: boolean;
  };
  filters: {
    slug?: string;
    commit?: string;
    workflow_type?: WorkflowType;
  };
  has_more: boolean;
  next_cursor: string | null;
}

export interface ArchiveGetResult {
  domain: 'workflow_archive';
  action: 'get';
  id: number;
  archive_id: number;
  workflow_type: WorkflowType;
  slug: string;
  commit_sha: string;
  summary: string;
  started_at: string;
  finished_at: string;
  indexing_status: 'pending' | 'indexed' | 'failed';
  scope_key: string;
  project_key: string | null;
  linked_memory_ids: number[];
  linked_prompt_ids: number[];
  artifacts_manifest: ArchiveManifestEntry[];
  artifacts_markdown: string;
  offset: number;
  page_bytes: number;
  total_bytes: number;
  has_more: boolean;
  next_cursor: string | null;
}

export interface ArchiveReindexOutcome {
  id: number;
  status: 'indexed' | 'failed' | 'stale' | 'skipped';
  reason?: string;
}

export interface ArchiveReindexResult {
  domain: 'workflow_archive';
  action: 'reindex';
  requested_scope: string;
  actual_scope: string;
  processed: number;
  succeeded: number;
  failed: number;
  stale: number;
  remaining: number;
  outcomes: ArchiveReindexOutcome[];
  has_more: boolean;
  next_cursor: string | null;
  notice: string;
  cancelled?: boolean;
}
