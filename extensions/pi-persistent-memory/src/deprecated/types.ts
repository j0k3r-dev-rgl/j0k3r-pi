import type { Scope } from '../types.ts';

export type DeprecatedAction = 'search' | 'list' | 'get' | 'chain';

export interface DeprecatedScopeEnvelope {
  kind: 'global' | 'project';
  project?: string;
  explicit_global: boolean;
}

export interface DeprecatedListItem {
  id: number;
  title: string;
  type: string;
  topic_key: string | null;
  scope: Scope;
  created_at: string;
  superseded_at: string;
  superseded_by: number | null;
  archive_id: number | null;
}

export interface DeprecatedListEnvelope {
  domain: 'deprecated_memory';
  action: 'list';
  items: DeprecatedListItem[];
  count: number;
  scope: DeprecatedScopeEnvelope;
  filters: {
    topic_key?: string;
  };
  has_more: boolean;
  next_cursor: string | null;
}

export interface DeprecatedSearchResultItem {
  id: number;
  title: string;
  type: string;
  topic_key: string | null;
  scope: Scope;
  score: number;
  excerpt: string;
  created_at: string;
  superseded_at: string;
  superseded_by: number | null;
  archive_id: number | null;
}

export interface DeprecatedSearchEnvelope {
  domain: 'deprecated_memory';
  action: 'search';
  results: DeprecatedSearchResultItem[];
  count: number;
  scope: DeprecatedScopeEnvelope;
  filters: {
    query: string;
    topic_key?: string;
  };
  has_more: boolean;
  next_cursor: string | null;
}

export interface DeprecatedGetResult {
  domain: 'deprecated_memory';
  action: 'get';
  id: number;
  title: string;
  content: string;
  type: string;
  topic_key: string | null;
  scope: Scope;
  scope_key: string;
  content_version: number;
  created_at: string;
  updated_at: string;
  superseded_at: string;
  superseded_by: number | null;
  supersedes_id: number | null;
  archive_id: number | null;
  field: 'title' | 'content';
  offset: number;
  total_field_bytes: number;
  page_bytes: number;
  has_more: boolean;
  next_cursor: string | null;
  title_abbreviated?: boolean;
  title_guidance?: string;
}

export type DeprecatedChainStatus = 'active' | 'deprecated' | 'deleted';

export interface DeprecatedChainEntry {
  version: number;
  id: number;
  title: string;
  type: string;
  topic_key: string | null;
  status: DeprecatedChainStatus;
  archive_id: number | null;
  created_at: string;
  superseded_at: string | null;
  superseded_by: number | null;
}

export interface DeprecatedChainEnvelope {
  domain: 'deprecated_memory';
  action: 'chain';
  anchor_id: number;
  total_versions: number;
  chain: DeprecatedChainEntry[];
  count: number;
  scope: DeprecatedScopeEnvelope;
  has_more: boolean;
  next_cursor: string | null;
  warnings?: string[];
}
