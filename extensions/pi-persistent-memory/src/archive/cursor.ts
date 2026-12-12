import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ArchiveSearchMode, WorkflowType } from './types.ts';

export interface ArchiveSearchCursorData {
  op: 'archive_search';
  scope_key: string;
  explicit_global: boolean;
  query_hash: string;
  requested_mode: ArchiveSearchMode;
  actual_mode: ArchiveSearchMode;
  limit: number;
  offset: number;
  dataset_fingerprint: string;
}

export interface ArchiveListCursorData {
  op: 'archive_list';
  scope_key: string;
  explicit_global: boolean;
  slug: string | null;
  commit: string | null;
  workflow_type: WorkflowType | null;
  limit: number;
  last_finished_at: string;
  last_id: number;
  dataset_fingerprint: string;
}

export interface ArchiveGetCursorData {
  op: 'archive_get';
  scope_key: string;
  explicit_global: boolean;
  id: number;
  content_version: number;
  byte_offset: number;
}

export interface ArchiveReindexCursorData {
  op: 'archive_reindex';
  scope_type: 'scope' | 'all';
  scope_key: string | null;
  high_water_id: number;
  last_id: number;
  dataset_fingerprint: string;
}

export type ArchiveCursorData =
  | ArchiveSearchCursorData
  | ArchiveListCursorData
  | ArchiveGetCursorData
  | ArchiveReindexCursorData;

export function hashArchiveQuery(query: string): string {
  return createHash('sha256').update(query, 'utf8').digest('hex').slice(0, 16);
}

export function encodeArchiveCursor(data: ArchiveCursorData): string {
  return Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
}

export function decodeArchiveCursor<T extends ArchiveCursorData>(
  cursorStr: string,
  expectedOp: T['op'],
): T {
  if (typeof cursorStr !== 'string' || cursorStr.trim().length === 0) {
    throw new Error('cursor_invalid: Cursor must be a non-empty string');
  }
  try {
    const raw = Buffer.from(cursorStr, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.op !== expectedOp) {
      throw new Error(`Expected cursor op '${expectedOp}'`);
    }
    return parsed as T;
  } catch (err: any) {
    throw new Error(`cursor_invalid: Failed to decode cursor (${err.message})`);
  }
}

export function computeArchiveDatasetFingerprint(
  db: DatabaseSync,
  scopeKey: string,
  isGlobal: boolean,
): string {
  const rows = (isGlobal
    ? db.prepare(`
        SELECT id, content_version, indexing_status, finished_at, updated_at
        FROM workflow_archives
        ORDER BY id ASC;
      `).all()
    : db.prepare(`
        SELECT id, content_version, indexing_status, finished_at, updated_at
        FROM workflow_archives
        WHERE scope_key = ?
        ORDER BY id ASC;
      `).all(scopeKey)) as Array<{
    id: number;
    content_version: number;
    indexing_status: string;
    finished_at: string;
    updated_at: string;
  }>;

  const serialized = rows
    .map((r) => `${r.id}:${r.content_version}:${r.indexing_status}:${r.finished_at}:${r.updated_at}`)
    .join('|');
  return createHash('sha256').update(serialized, 'utf8').digest('hex').slice(0, 16);
}

export function computeArchiveReindexFingerprint(
  db: DatabaseSync,
  scopeType: 'scope' | 'all',
  scopeKey: string | null,
  highWaterId: number,
): string {
  const rows = (scopeType === 'scope'
    ? db.prepare(`
        SELECT id, content_version, indexing_status
        FROM workflow_archives
        WHERE scope_key = ? AND id <= ?
        ORDER BY id ASC;
      `).all(scopeKey, highWaterId)
    : db.prepare(`
        SELECT id, content_version, indexing_status
        FROM workflow_archives
        WHERE id <= ?
        ORDER BY id ASC;
      `).all(highWaterId)) as Array<{
    id: number;
    content_version: number;
    indexing_status: string;
  }>;

  const serialized = rows
    .map((r) => `${r.id}:${r.content_version}:${r.indexing_status}`)
    .join('|');
  return createHash('sha256').update(serialized, 'utf8').digest('hex').slice(0, 16);
}
