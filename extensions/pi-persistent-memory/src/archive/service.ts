import type { DatabaseSync } from 'node:sqlite';
import { withDatabase } from '../storage/db.ts';
import { initSchema } from '../storage/schema.ts';
import {
  createWorkflowArchiveAtomic,
  getWorkflowArchiveById,
  markArchivePendingReason,
  publishArchiveChunks,
} from '../storage/archive-store.ts';
import {
  CANONICAL_DIMENSIONS,
  CANONICAL_MODEL,
  CANONICAL_REVISION,
  E5Client,
  E5ClientError,
} from '../client/e5-client.ts';
import {
  decodeScope,
  encodeScope,
  resolveHistoryProjectKey,
} from '../identity.ts';
import {
  buildFts5MatchExpression,
  extractTokens,
  getQueryMeaningfulTerms,
} from '../search/tokenizer.ts';
import {
  MAX_TOOL_RESULT_BYTES,
  measureSerializedToolResult,
} from '../tools/result-helper.ts';
import type { Scope } from '../types.ts';
import type {
  ArchiveGetResult,
  ArchiveListEnvelope,
  ArchiveListResultItem,
  ArchiveManifestEntry,
  ArchiveReindexOutcome,
  ArchiveReindexResult,
  ArchiveSearchEnvelope,
  ArchiveSearchMode,
  ArchiveSearchResultItem,
  SaveArchiveInput,
  SaveArchiveResult,
  WorkflowArchiveRecord,
  WorkflowType,
} from './types.ts';
import {
  formatEpochMsToSqliteUtc,
  parseUtcTimestamp,
} from './time.ts';
import {
  isNonEmptyText,
  prepareDirectMarkdown,
  readPlannedChangeDir,
  validateCommitFormat,
  validatePromptClaimOptions,
} from './source.ts';
import {
  computeArchiveDatasetFingerprint,
  computeArchiveReindexFingerprint,
  decodeArchiveCursor,
  encodeArchiveCursor,
  hashArchiveQuery,
  type ArchiveGetCursorData,
  type ArchiveListCursorData,
  type ArchiveReindexCursorData,
  type ArchiveSearchCursorData,
} from './cursor.ts';

const RRF_K = 60;
const MAX_VECTOR_CHUNKS_BUDGET = 200;
const MAX_LEXICAL_CANDIDATES_BUDGET = 100;

export interface ArchiveServiceOptions {
  client?: E5Client;
  signal?: AbortSignal;
  assertActive?: () => void;
}

function vectorToBuffer(vector: number[]): Uint8Array {
  const floatArr = new Float32Array(vector);
  return new Uint8Array(floatArr.buffer);
}

function parseJsonArray<T>(raw: string): T[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function truncateCodePoints(text: string, maxCodePoints: number): string {
  const cps = Array.from(text);
  if (cps.length <= maxCodePoints) return text;
  return cps.slice(0, maxCodePoints).join('') + '...';
}

function buildArchiveExcerpt(
  summary: string,
  artifactsMarkdown: string,
  terms: string[],
  maxCodePoints = 240,
): string {
  const summaryLower = summary.toLowerCase();
  const hasSummaryMatch = terms.some((t) => summaryLower.includes(t));
  if (hasSummaryMatch || terms.length === 0) {
    return truncateCodePoints(summary, maxCodePoints);
  }

  const mdLower = artifactsMarkdown.toLowerCase();
  let matchIdx = -1;
  for (const term of terms) {
    const idx = mdLower.indexOf(term);
    if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) {
      matchIdx = idx;
    }
  }

  if (matchIdx === -1) {
    return truncateCodePoints(summary, maxCodePoints);
  }

  const prefixCodePoints = Array.from(artifactsMarkdown.slice(0, matchIdx)).length;
  const allCodePoints = Array.from(artifactsMarkdown);
  const half = Math.floor(maxCodePoints / 2);
  const start = Math.max(0, prefixCodePoints - half);
  const end = Math.min(allCodePoints.length, start + maxCodePoints);
  const snippet = allCodePoints.slice(start, end).join('').replace(/\s+/g, ' ').trim();
  const prefix = start > 0 ? '...' : '';
  const suffix = end < allCodePoints.length ? '...' : '';
  return `${prefix}${snippet}${suffix}`;
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!err || typeof err !== 'object') return false;
  const e = err as { category?: string; name?: string };
  return e.category === 'cancelled' || e.name === 'AbortError';
}

export async function saveAndIndexWorkflowArchive(
  dbPath: string,
  scope: Scope,
  sessionId: string,
  input: SaveArchiveInput,
  options?: ArchiveServiceOptions,
): Promise<SaveArchiveResult> {
  options?.assertActive?.();
  if (options?.signal?.aborted) {
    throw new E5ClientError('cancelled', 'caller_cancelled', 'Operation cancelled by caller');
  }

  const hasChangeDir = input.changeDir !== undefined && input.changeDir !== null;
  const hasMarkdownContent = input.markdownContent !== undefined && input.markdownContent !== null;

  if (hasChangeDir && hasMarkdownContent) {
    throw new Error("invalid_parameter: 'change_dir' and 'markdown_content' are mutually exclusive");
  }
  if (!hasChangeDir && !hasMarkdownContent) {
    throw new Error("invalid_parameter: Either 'change_dir' (planned) or 'markdown_content' (direct) is required");
  }
  if (!isNonEmptyText(input.summary)) {
    throw new Error("invalid_parameter: 'summary' must be a non-empty string");
  }

  const claimOptions = validatePromptClaimOptions(input.promptScope, input.sessionIds);

  const commitSha = validateCommitFormat(input.commitSha);

  const sourcePayload = hasChangeDir
    ? readPlannedChangeDir(input.changeDir, input.cwd, input.slug)
    : prepareDirectMarkdown(input.markdownContent, input.slug);

  let promptSessionIds: string[] | undefined;
  if (claimOptions.promptScope === 'session') {
    if (claimOptions.sessionIds !== undefined) {
      promptSessionIds = claimOptions.sessionIds;
    } else {
      const effectivePromptSessionId = isNonEmptyText(input.promptSessionId)
        ? input.promptSessionId
        : sessionId;
      const merged = new Set<string>(sourcePayload.derivedSessionIds ?? []);
      merged.add(effectivePromptSessionId);
      promptSessionIds = [...merged];
    }
  }

  const nowMs = Date.now();
  const finishedParsed = input.finishedAt !== undefined
    ? parseUtcTimestamp(input.finishedAt, 'finished_at')
    : { sqliteUtc: formatEpochMsToSqliteUtc(nowMs), epochMs: nowMs };

  let startedParsed: { sqliteUtc: string; epochMs: number };
  if (input.startedAt !== undefined) {
    startedParsed = parseUtcTimestamp(input.startedAt, 'started_at');
  } else if (sourcePayload.workflowType === 'planned') {
    const derivedMs = sourcePayload.derivedStartedAtMs ?? finishedParsed.epochMs;
    startedParsed = {
      sqliteUtc: formatEpochMsToSqliteUtc(derivedMs),
      epochMs: derivedMs,
    };
  } else {
    startedParsed = {
      sqliteUtc: finishedParsed.sqliteUtc,
      epochMs: finishedParsed.epochMs,
    };
  }

  if (startedParsed.sqliteUtc > finishedParsed.sqliteUtc || startedParsed.epochMs > finishedParsed.epochMs) {
    throw new Error(
      `invalid_time_window: started_at (${startedParsed.sqliteUtc}) must not be after finished_at (${finishedParsed.sqliteUtc})`,
    );
  }

  const scopeKey = encodeScope(scope);
  const warnings: string[] = [];
  let projectKey: string | null = null;

  if (scope.kind === 'global') {
    projectKey = null;
    warnings.push('global_scope_prompt_linking_skipped: User prompt history linking is unavailable in global scope');
  } else {
    try {
      projectKey = resolveHistoryProjectKey(input.cwd);
    } catch (err: any) {
      projectKey = null;
      warnings.push(`prompt_linking_skipped: ${err.message}`);
    }
  }

  // Phase 1: Commit archive + FTS5 + linked IDs atomically, then close DB before E5 call.
  let committedArchive!: WorkflowArchiveRecord;
  withDatabase(dbPath, (db) => {
    options?.assertActive?.();
    initSchema(db);
    committedArchive = createWorkflowArchiveAtomic(db, {
      scopeKey,
      projectKey,
      workflowType: sourcePayload.workflowType,
      slug: sourcePayload.slug,
      commitSha,
      summary: input.summary,
      artifactsMarkdown: sourcePayload.artifactsMarkdown,
      artifactsManifest: sourcePayload.artifactsManifest,
      startedAt: startedParsed.sqliteUtc,
      finishedAt: finishedParsed.sqliteUtc,
      sessionId,
      promptScope: claimOptions.promptScope,
      promptSessionIds,
    });
  });

  const capturedId = committedArchive.id;
  const capturedVersion = committedArchive.content_version;
  const linkedMemoryIds = parseJsonArray<number>(committedArchive.linked_memory_ids_json);
  const linkedPromptIds = parseJsonArray<number>(committedArchive.linked_prompt_ids_json);
  const artifactCount = sourcePayload.artifactsManifest.length;

  const recordFailureAndReturn = (
    category: string,
    code: string,
    message: string,
  ): SaveArchiveResult => {
    const sanitizedReason = `${category}: ${code}`.slice(0, 200);
    try {
      withDatabase(dbPath, (db) => {
        markArchivePendingReason(db, capturedId, capturedVersion, sanitizedReason);
      });
    } catch {
      // Best-effort pending_reason update; archive remains committed and pending.
    }
    committedArchive = {
      ...committedArchive,
      indexing_status: 'pending',
      pending_reason: sanitizedReason,
    };
    return {
      archive: committedArchive,
      linked_memory_ids: linkedMemoryIds,
      linked_prompt_ids: linkedPromptIds,
      artifact_count: artifactCount,
      committed: true,
      indexed: false,
      pending_reason: sanitizedReason,
      warnings,
      error: { category, code, message },
    };
  };

  options?.assertActive?.();
  if (options?.signal?.aborted) {
    return recordFailureAndReturn('cancelled', 'caller_cancelled', 'Operation cancelled by caller');
  }

  // Phase 2: Embed strictly `summary` outside any DB connection/lock.
  const client = options?.client ?? new E5Client();
  let embedResult: any;
  try {
    embedResult = await client.embedPassage(committedArchive.summary, options?.signal);
  } catch (err: any) {
    if (isAbortError(err, options?.signal)) {
      return recordFailureAndReturn('cancelled', err?.code ?? 'caller_cancelled', 'Operation cancelled by caller');
    }
    const category = err instanceof E5ClientError ? err.category : 'unavailable';
    const code = err instanceof E5ClientError ? err.code : 'embed_failed';
    return recordFailureAndReturn(category, code, err?.message ?? 'Embedding generation failed');
  }

  options?.assertActive?.();
  if (options?.signal?.aborted) {
    return recordFailureAndReturn('cancelled', 'caller_cancelled', 'Operation cancelled by caller');
  }

  // Phase 3: Publish validated chunks + vec0 vectors in a fresh short transaction.
  let published = false;
  withDatabase(dbPath, (db) => {
    options?.assertActive?.();
    published = publishArchiveChunks(
      db,
      capturedId,
      capturedVersion,
      {
        model_id: embedResult.model,
        model_revision: embedResult.model_revision,
        dimensions: embedResult.dimensions,
        normalized: embedResult.normalization === 'l2' ? 1 : 0,
      },
      embedResult.chunks.map((ch: any, idx: number) => ({
        chunk_index: ch.chunk_index ?? idx,
        chunk_text: ch.text,
        start_char: ch.start,
        end_char: ch.end,
        token_count: ch.token_count,
        vector: ch.embedding,
      })),
    );
    if (published) {
      const refreshed = getWorkflowArchiveById(db, capturedId);
      if (refreshed) {
        committedArchive = refreshed;
      }
    }
  });

  return {
    archive: committedArchive,
    linked_memory_ids: linkedMemoryIds,
    linked_prompt_ids: linkedPromptIds,
    artifact_count: artifactCount,
    committed: true,
    indexed: published,
    stale: !published ? true : undefined,
    pending_reason: published ? null : committedArchive.pending_reason,
    warnings,
  };
}

export async function reindexWorkflowArchives(
  dbPath: string,
  request: {
    scopeKey: string;
    id?: number;
    global?: boolean;
    cursor?: string;
  },
  options?: ArchiveServiceOptions,
): Promise<ArchiveReindexResult> {
  options?.assertActive?.();
  if (options?.signal?.aborted) {
    throw new E5ClientError('cancelled', 'caller_cancelled', 'Operation cancelled by caller');
  }

  const client = options?.client ?? new E5Client();
  const outcomes: ArchiveReindexOutcome[] = [];
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let stale = 0;
  let cancelled = false;

  if (request.id !== undefined) {
    if (request.cursor !== undefined) {
      throw new Error('cursor_not_supported_for_id: Cursor is not supported for specific ID archive reindex');
    }
    if (!Number.isSafeInteger(request.id) || request.id <= 0) {
      throw new Error('invalid_parameter: id must be a positive integer');
    }

    let archiveToReindex: WorkflowArchiveRecord | null = null;
    withDatabase(dbPath, (db) => {
      options?.assertActive?.();
      initSchema(db);
      const row = getWorkflowArchiveById(db, request.id!);
      if (!row || (!request.global && row.scope_key !== request.scopeKey)) {
        throw new Error(`target_not_found: Workflow archive ${request.id} not found in scope`);
      }
      archiveToReindex = row;
    });

    const arch = archiveToReindex!;
    processed = 1;

    try {
      options?.assertActive?.();
      const embedResult = await client.embedPassage(arch.summary, options?.signal);
      options?.assertActive?.();

      let published = false;
      withDatabase(dbPath, (db) => {
        options?.assertActive?.();
        published = publishArchiveChunks(
          db,
          arch.id,
          arch.content_version,
          {
            model_id: embedResult.model,
            model_revision: embedResult.model_revision,
            dimensions: embedResult.dimensions,
            normalized: embedResult.normalization === 'l2' ? 1 : 0,
          },
          embedResult.chunks.map((ch: any, idx: number) => ({
            chunk_index: ch.chunk_index ?? idx,
            chunk_text: ch.text,
            start_char: ch.start,
            end_char: ch.end,
            token_count: ch.token_count,
            vector: ch.embedding,
          })),
        );
      });

      if (published) {
        succeeded = 1;
        outcomes.push({ id: arch.id, status: 'indexed' });
      } else {
        stale = 1;
        outcomes.push({ id: arch.id, status: 'stale', reason: 'concurrent edit detected' });
      }
    } catch (err: any) {
      if (isAbortError(err, options?.signal)) {
        cancelled = true;
        outcomes.push({ id: arch.id, status: 'skipped', reason: 'cancelled' });
      } else {
        failed = 1;
        const category = err instanceof E5ClientError ? err.category : 'unavailable';
        const code = err instanceof E5ClientError ? err.code : 'embed_failed';
        const sanitizedReason = `${category}: ${code}`.slice(0, 200);
        try {
          withDatabase(dbPath, (db) => {
            markArchivePendingReason(db, arch.id, arch.content_version, sanitizedReason);
          });
        } catch {}
        outcomes.push({ id: arch.id, status: 'failed', reason: sanitizedReason });
      }
    }

    return {
      domain: 'workflow_archive',
      action: 'reindex',
      requested_scope: request.scopeKey,
      actual_scope: request.global ? '["global_all_projects"]' : request.scopeKey,
      processed,
      succeeded,
      failed,
      stale,
      remaining: failed,
      outcomes,
      has_more: false,
      next_cursor: null,
      notice: 'Specific workflow archive reindex completed.',
      cancelled: cancelled ? true : undefined,
    };
  }

  // Bulk pending reindex (<= 5 sequentially)
  const scopeType: 'scope' | 'all' = request.global ? 'all' : 'scope';
  const scopeKey = scopeType === 'scope' ? request.scopeKey : null;

  let highWaterId = 0;
  let lastProcessedId = 0;
  let eligible: WorkflowArchiveRecord[] = [];

  withDatabase(dbPath, (db) => {
    options?.assertActive?.();
    initSchema(db);

    if (request.cursor) {
      const decoded = decodeArchiveCursor<ArchiveReindexCursorData>(request.cursor, 'archive_reindex');
      if (decoded.scope_type !== scopeType || decoded.scope_key !== scopeKey) {
        throw new Error('cursor_scope_mismatch: Cursor scope does not match archive reindex scope');
      }
      const currentFp = computeArchiveReindexFingerprint(db, scopeType, scopeKey, decoded.high_water_id);
      if (currentFp !== decoded.dataset_fingerprint) {
        throw new Error('cursor_dataset_modified: Archive dataset modified since cursor creation; restart reindex');
      }
      highWaterId = decoded.high_water_id;
      lastProcessedId = decoded.last_id;
    } else {
      const maxRow = (scopeType === 'scope'
        ? db.prepare('SELECT MAX(id) AS max_id FROM workflow_archives WHERE scope_key = ?;').get(scopeKey)
        : db.prepare('SELECT MAX(id) AS max_id FROM workflow_archives;').get()) as { max_id?: number } | undefined;
      highWaterId = maxRow?.max_id ?? 0;
      lastProcessedId = 0;
    }

    eligible = (scopeType === 'scope'
      ? db.prepare(`
          SELECT * FROM workflow_archives
          WHERE scope_key = ?
            AND indexing_status IN ('pending', 'failed')
            AND id > ?
            AND id <= ?
          ORDER BY id ASC
          LIMIT 5;
        `).all(scopeKey, lastProcessedId, highWaterId)
      : db.prepare(`
          SELECT * FROM workflow_archives
          WHERE indexing_status IN ('pending', 'failed')
            AND id > ?
            AND id <= ?
          ORDER BY id ASC
          LIMIT 5;
        `).all(lastProcessedId, highWaterId)) as unknown as WorkflowArchiveRecord[];
  });

  for (const arch of eligible) {
    options?.assertActive?.();
    if (options?.signal?.aborted) {
      cancelled = true;
      break;
    }

    processed++;
    try {
      options?.assertActive?.();
      const embedResult = await client.embedPassage(arch.summary, options?.signal);
      options?.assertActive?.();

      let published = false;
      withDatabase(dbPath, (db) => {
        options?.assertActive?.();
        published = publishArchiveChunks(
          db,
          arch.id,
          arch.content_version,
          {
            model_id: embedResult.model,
            model_revision: embedResult.model_revision,
            dimensions: embedResult.dimensions,
            normalized: embedResult.normalization === 'l2' ? 1 : 0,
          },
          embedResult.chunks.map((ch: any, idx: number) => ({
            chunk_index: ch.chunk_index ?? idx,
            chunk_text: ch.text,
            start_char: ch.start,
            end_char: ch.end,
            token_count: ch.token_count,
            vector: ch.embedding,
          })),
        );
      });

      if (published) {
        succeeded++;
        outcomes.push({ id: arch.id, status: 'indexed' });
      } else {
        stale++;
        outcomes.push({ id: arch.id, status: 'stale', reason: 'concurrent edit detected' });
      }
    } catch (err: any) {
      if (isAbortError(err, options?.signal)) {
        cancelled = true;
        outcomes.push({ id: arch.id, status: 'skipped', reason: 'cancelled' });
        break;
      }

      failed++;
      const category = err instanceof E5ClientError ? err.category : 'unavailable';
      const code = err instanceof E5ClientError ? err.code : 'embed_failed';
      const sanitizedReason = `${category}: ${code}`.slice(0, 200);
      try {
        withDatabase(dbPath, (db) => {
          markArchivePendingReason(db, arch.id, arch.content_version, sanitizedReason);
        });
      } catch {}
      outcomes.push({ id: arch.id, status: 'failed', reason: sanitizedReason });

      if (category === 'unavailable') {
        break;
      }
    }
  }

  const lastExaminedId = outcomes.length > 0 ? outcomes[outcomes.length - 1].id : lastProcessedId;
  let remainingTotal = 0;
  let unexaminedCount = 0;
  let nextCursor: string | null = null;

  withDatabase(dbPath, (db) => {
    const countRow = (scopeType === 'scope'
      ? db.prepare(`
          SELECT COUNT(*) AS cnt FROM workflow_archives
          WHERE scope_key = ? AND indexing_status IN ('pending', 'failed');
        `).get(scopeKey)
      : db.prepare(`
          SELECT COUNT(*) AS cnt FROM workflow_archives
          WHERE indexing_status IN ('pending', 'failed');
        `).get()) as { cnt?: number } | undefined;
    remainingTotal = countRow?.cnt ?? 0;

    const fwdRow = (scopeType === 'scope'
      ? db.prepare(`
          SELECT COUNT(*) AS cnt FROM workflow_archives
          WHERE scope_key = ? AND indexing_status IN ('pending', 'failed') AND id > ? AND id <= ?;
        `).get(scopeKey, lastExaminedId, highWaterId)
      : db.prepare(`
          SELECT COUNT(*) AS cnt FROM workflow_archives
          WHERE indexing_status IN ('pending', 'failed') AND id > ? AND id <= ?;
        `).get(lastExaminedId, highWaterId)) as { cnt?: number } | undefined;
    unexaminedCount = fwdRow?.cnt ?? 0;

    if (unexaminedCount > 0 && !cancelled && outcomes.length > 0) {
      const newFp = computeArchiveReindexFingerprint(db, scopeType, scopeKey, highWaterId);
      nextCursor = encodeArchiveCursor({
        op: 'archive_reindex',
        scope_type: scopeType,
        scope_key: scopeKey,
        high_water_id: highWaterId,
        last_id: lastExaminedId,
        dataset_fingerprint: newFp,
      });
    }
  });

  return {
    domain: 'workflow_archive',
    action: 'reindex',
    requested_scope: request.scopeKey,
    actual_scope: scopeType === 'all' ? '["global_all_projects"]' : request.scopeKey,
    processed,
    succeeded,
    failed,
    stale,
    remaining: remainingTotal,
    outcomes,
    has_more: unexaminedCount > 0 && nextCursor !== null,
    next_cursor: nextCursor,
    notice: 'Remaining counts include earlier failed archive records; pending failures require a later recovery request.',
    cancelled: cancelled ? true : undefined,
  };
}

interface InternalArchiveCandidate {
  record: WorkflowArchiveRecord;
  score: number;
}

function querySemanticArchives(
  db: DatabaseSync,
  vector: number[],
  scopeKey: string,
  isGlobal: boolean,
): InternalArchiveCandidate[] {
  const scopeSql = isGlobal ? '' : 'AND a.scope_key = ?';
  const scopeParams = isGlobal ? [] : [scopeKey];
  const queryVecBuf = vectorToBuffer(vector);

  const sql = `
    WITH scored AS (
      SELECT
        c.id AS chunk_id,
        c.archive_id,
        c.chunk_index,
        vec_distance_cosine(v.embedding, ?) AS distance
      FROM workflow_archive_chunks c
      JOIN workflow_archives a ON a.id = c.archive_id
      JOIN workflow_archive_vectors v ON v.rowid = c.id
      WHERE a.indexing_status = 'indexed'
        AND c.content_version = a.content_version
        AND c.model_id = ?
        AND c.model_revision = ?
        AND c.dimensions = ?
        AND c.normalized = 1
        ${scopeSql}
    )
    SELECT *
    FROM scored
    WHERE (1.0 - distance) > 0.0
    ORDER BY distance ASC, archive_id DESC, chunk_index ASC, chunk_id ASC
    LIMIT ${MAX_VECTOR_CHUNKS_BUDGET};
  `;

  const rows = db.prepare(sql).all(
    queryVecBuf,
    CANONICAL_MODEL,
    CANONICAL_REVISION,
    CANONICAL_DIMENSIONS,
    ...scopeParams,
  ) as Array<{
    chunk_id: number;
    archive_id: number;
    chunk_index: number;
    distance: number;
  }>;

  const bestByArchive = new Map<number, number>();
  for (const row of rows) {
    const similarity = 1.0 - row.distance;
    const prev = bestByArchive.get(row.archive_id);
    if (prev === undefined || similarity > prev) {
      bestByArchive.set(row.archive_id, similarity);
    }
  }

  const results: InternalArchiveCandidate[] = [];
  const getStmt = db.prepare('SELECT * FROM workflow_archives WHERE id = ?;');
  for (const [archiveId, similarity] of bestByArchive.entries()) {
    const record = getStmt.get(archiveId) as WorkflowArchiveRecord | undefined;
    if (record) {
      results.push({ record, score: similarity });
    }
  }

  results.sort((a, b) =>
    b.score - a.score
    || (b.record.finished_at < a.record.finished_at ? -1 : b.record.finished_at > a.record.finished_at ? 1 : 0)
    || b.record.id - a.record.id,
  );
  return results;
}

function queryLexicalArchives(
  db: DatabaseSync,
  terms: string[],
  scopeKey: string,
  isGlobal: boolean,
): InternalArchiveCandidate[] {
  const ftsExpr = buildFts5MatchExpression(terms);
  if (!ftsExpr) return [];

  const scopeSql = isGlobal ? '' : 'AND a.scope_key = ?';
  const scopeParams = isGlobal ? [] : [scopeKey];

  const sql = `
    SELECT
      a.*,
      bm25(workflow_archive_fts) AS bm25_rank
    FROM workflow_archive_fts
    JOIN workflow_archives a ON a.id = workflow_archive_fts.rowid
    WHERE workflow_archive_fts MATCH ?
      ${scopeSql}
    ORDER BY bm25_rank ASC, a.finished_at DESC, a.id DESC
    LIMIT ${MAX_LEXICAL_CANDIDATES_BUDGET};
  `;

  const rows = db.prepare(sql).all(ftsExpr, ...scopeParams) as unknown as Array<WorkflowArchiveRecord & { bm25_rank: number }>;
  return rows.map((row) => ({
    record: row,
    // bm25 is lower-is-better (often negative in SQLite); convert to higher-is-better score
    score: -row.bm25_rank,
  }));
}

function sortArchiveCandidates(
  candidates: InternalArchiveCandidate[],
  localScopeKey: string,
  explicitGlobal: boolean,
  isProjectSession: boolean,
): InternalArchiveCandidate[] {
  const preferLocal = explicitGlobal && isProjectSession;
  return [...candidates].sort((a, b) => {
    if (preferLocal) {
      const aLocal = a.record.scope_key === localScopeKey ? 0 : 1;
      const bLocal = b.record.scope_key === localScopeKey ? 0 : 1;
      if (aLocal !== bLocal) return aLocal - bLocal;
    }
    if (b.score !== a.score) return b.score - a.score;
    if (b.record.finished_at !== a.record.finished_at) {
      return b.record.finished_at > a.record.finished_at ? 1 : -1;
    }
    return b.record.id - a.record.id;
  });
}

export async function searchWorkflowArchives(
  dbPath: string,
  options: {
    query: string;
    mode?: ArchiveSearchMode;
    scope: Scope;
    explicitGlobal?: boolean;
    limit?: number;
    cursor?: string;
    isWithinBudget?: (envelope: ArchiveSearchEnvelope) => boolean;
  },
  deps?: ArchiveServiceOptions,
): Promise<ArchiveSearchEnvelope> {
  deps?.assertActive?.();
  if (deps?.signal?.aborted) {
    const err = new Error('Operation was cancelled');
    err.name = 'AbortError';
    throw err;
  }

  if (!isNonEmptyText(options.query)) {
    throw new Error("invalid_parameter: 'query' must be a non-empty string");
  }

  const requestedMode: ArchiveSearchMode = options.mode ?? 'hybrid';
  if (requestedMode !== 'hybrid' && requestedMode !== 'semantic' && requestedMode !== 'fts5') {
    throw new Error(`invalid_parameter: Invalid archive search mode '${requestedMode}'`);
  }

  const limit = options.limit !== undefined ? options.limit : 5;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
    throw new Error("invalid_parameter: 'limit' must be an integer between 1 and 20");
  }

  const explicitGlobal = !!options.explicitGlobal;
  const isGlobal = explicitGlobal || options.scope.kind === 'global';
  const scopeKey = encodeScope(options.scope);
  const queryHash = hashArchiveQuery(options.query);
  let meaningfulTerms = getQueryMeaningfulTerms(options.query);
  if (meaningfulTerms.length === 0) {
    meaningfulTerms = extractTokens(options.query);
  }

  let cursorData: ArchiveSearchCursorData | undefined;
  if (options.cursor !== undefined) {
    cursorData = decodeArchiveCursor<ArchiveSearchCursorData>(options.cursor, 'archive_search');
    if (cursorData.scope_key !== scopeKey || cursorData.explicit_global !== explicitGlobal) {
      throw new Error('cursor_scope_mismatch: Cursor scope does not match current archive search scope');
    }
    if (cursorData.query_hash !== queryHash) {
      throw new Error('cursor_expired: Query mismatch between cursor and current search');
    }
    if (cursorData.requested_mode !== requestedMode) {
      throw new Error('cursor_expired: Mode mismatch between cursor and current search');
    }
    if (cursorData.limit !== limit) {
      throw new Error('cursor_invalid: Limit mismatch between cursor and current search');
    }
  }

  const warnings: string[] = [];
  let actualMode: ArchiveSearchMode = requestedMode;
  let queryVector: number[] | null = null;

  if (requestedMode !== 'fts5') {
    const client = deps?.client ?? new E5Client();
    try {
      deps?.assertActive?.();
      if (deps?.signal?.aborted) {
        const err = new Error('Operation was cancelled');
        err.name = 'AbortError';
        throw err;
      }
      const embedRes = await client.embedQuery(options.query, deps?.signal);
      queryVector = embedRes.chunks[0].embedding;
    } catch (err: unknown) {
      if (isAbortError(err, deps?.signal)) {
        const abortErr = new Error('Operation was cancelled');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      deps?.assertActive?.();

      if (err instanceof E5ClientError && ['input_error', 'integration_error', 'cancelled'].includes(err.category)) {
        throw err;
      }

      // E5 unavailable or offline fallback to FTS5 with visible warning
      actualMode = 'fts5';
      warnings.push('semantic_unavailable');
    }
  }

  if (cursorData && cursorData.actual_mode !== actualMode) {
    throw new Error('cursor_expired: Actual archive retrieval mode changed between pages');
  }

  deps?.assertActive?.();
  if (deps?.signal?.aborted) {
    const err = new Error('Operation was cancelled');
    err.name = 'AbortError';
    throw err;
  }

  return withDatabase(dbPath, (db) => {
    deps?.assertActive?.();
    initSchema(db);
    db.exec('BEGIN DEFERRED;');
    try {
      const fingerprint = computeArchiveDatasetFingerprint(db, scopeKey, isGlobal);
      if (cursorData && cursorData.dataset_fingerprint !== fingerprint) {
        throw new Error('cursor_dataset_modified: Archive dataset modified since cursor creation; restart search');
      }

      let candidates: InternalArchiveCandidate[];
      if (actualMode === 'fts5') {
        candidates = queryLexicalArchives(db, meaningfulTerms, scopeKey, isGlobal);
      } else if (actualMode === 'semantic') {
        candidates = querySemanticArchives(db, queryVector!, scopeKey, isGlobal);
      } else {
        // Hybrid: combine summary-only semantic candidates + full-Markdown/summary/slug lexical candidates via RRF
        const sem = querySemanticArchives(db, queryVector!, scopeKey, isGlobal);
        const lex = queryLexicalArchives(db, meaningfulTerms, scopeKey, isGlobal);

        const rrfMap = new Map<number, InternalArchiveCandidate>();
        sem.forEach((item, idx) => {
          const contrib = 1 / (RRF_K + idx + 1);
          rrfMap.set(item.record.id, { record: item.record, score: contrib });
        });
        lex.forEach((item, idx) => {
          const contrib = 1 / (RRF_K + idx + 1);
          const existing = rrfMap.get(item.record.id);
          if (existing) {
            existing.score += contrib;
          } else {
            rrfMap.set(item.record.id, { record: item.record, score: contrib });
          }
        });
        candidates = Array.from(rrfMap.values());
      }

      const sorted = sortArchiveCandidates(
        candidates,
        scopeKey,
        explicitGlobal,
        options.scope.kind === 'project',
      );

      const offset = cursorData ? cursorData.offset : 0;
      const remainingSlice = sorted.slice(offset, offset + limit);
      const scopeObj = options.scope.kind === 'project'
        ? { kind: 'project' as const, project: options.scope.project, explicit_global: explicitGlobal }
        : { kind: 'global' as const, explicit_global: explicitGlobal };

      const admitted: ArchiveSearchResultItem[] = [];
      let nextOffset = offset;

      const checkBudget = (env: ArchiveSearchEnvelope): boolean => {
        if (options.isWithinBudget) return options.isWithinBudget(env);
        return measureSerializedToolResult(env, {
          action: 'search',
          requested_mode: env.requested_mode,
          actual_mode: env.actual_mode,
          count: env.results.length,
          has_more: env.has_more,
          next_cursor: env.next_cursor,
        }) <= MAX_TOOL_RESULT_BYTES;
      };

      for (let i = 0; i < remainingSlice.length; i++) {
        const cand = remainingSlice[i];
        const manifest = parseJsonArray<ArchiveManifestEntry>(cand.record.artifacts_manifest_json);
        const item: ArchiveSearchResultItem = {
          id: cand.record.id,
          archive_id: cand.record.id,
          workflow_type: cand.record.workflow_type,
          slug: cand.record.slug,
          commit_sha: cand.record.commit_sha,
          summary: truncateCodePoints(cand.record.summary, 240),
          excerpt: buildArchiveExcerpt(cand.record.summary, cand.record.artifacts_markdown, meaningfulTerms, 240),
          started_at: cand.record.started_at,
          finished_at: cand.record.finished_at,
          indexing_status: cand.record.indexing_status,
          scope: decodeScope(cand.record.scope_key),
          score: Number(cand.score.toFixed(6)),
          artifact_count: manifest.length,
        };

        const trialResults = [...admitted, item];
        const trialNextOffset = offset + trialResults.length;
        const trialHasMore = trialNextOffset < sorted.length;
        const trialCursor = trialHasMore
          ? encodeArchiveCursor({
              op: 'archive_search',
              scope_key: scopeKey,
              explicit_global: explicitGlobal,
              query_hash: queryHash,
              requested_mode: requestedMode,
              actual_mode: actualMode,
              limit,
              offset: trialNextOffset,
              dataset_fingerprint: fingerprint,
            })
          : null;

        const trialEnv: ArchiveSearchEnvelope = {
          domain: 'workflow_archive',
          action: 'search',
          status: 'ok',
          requested_mode: requestedMode,
          actual_mode: actualMode,
          scope: scopeObj,
          results: trialResults,
          count: trialResults.length,
          has_more: trialHasMore,
          next_cursor: trialCursor,
          warnings,
        };

        if (!checkBudget(trialEnv) && admitted.length > 0) {
          break;
        }

        admitted.push(item);
        nextOffset = trialNextOffset;
      }

      const hasMore = nextOffset < sorted.length;
      const nextCursor = hasMore
        ? encodeArchiveCursor({
            op: 'archive_search',
            scope_key: scopeKey,
            explicit_global: explicitGlobal,
            query_hash: queryHash,
            requested_mode: requestedMode,
            actual_mode: actualMode,
            limit,
            offset: nextOffset,
            dataset_fingerprint: fingerprint,
          })
        : null;

      db.exec('COMMIT;');
      return {
        domain: 'workflow_archive',
        action: 'search',
        status: 'ok',
        requested_mode: requestedMode,
        actual_mode: actualMode,
        scope: scopeObj,
        results: admitted,
        count: admitted.length,
        has_more: hasMore,
        next_cursor: nextCursor,
        warnings,
      };
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
  });
}

export function listWorkflowArchives(
  dbPath: string,
  options: {
    scope: Scope;
    explicitGlobal?: boolean;
    slug?: string;
    commit?: string;
    workflowType?: WorkflowType;
    limit?: number;
    cursor?: string;
    isWithinBudget?: (envelope: ArchiveListEnvelope) => boolean;
  },
  deps?: { assertActive?: () => void },
): ArchiveListEnvelope {
  deps?.assertActive?.();

  if (options.slug !== undefined && !isNonEmptyText(options.slug)) {
    throw new Error("invalid_parameter: 'slug' filter must be a non-empty string");
  }
  const normalizedSlug = options.slug !== undefined ? options.slug : null;

  let normalizedCommit: string | null = null;
  if (options.commit !== undefined) {
    normalizedCommit = validateCommitFormat(options.commit);
  }

  let normalizedWorkflowType: WorkflowType | null = null;
  if (options.workflowType !== undefined) {
    if (options.workflowType !== 'planned' && options.workflowType !== 'direct') {
      throw new Error("invalid_parameter: 'workflow_type' must be 'planned' or 'direct'");
    }
    normalizedWorkflowType = options.workflowType;
  }

  const limit = options.limit !== undefined ? options.limit : 10;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
    throw new Error("invalid_parameter: 'limit' must be an integer between 1 and 20");
  }

  const explicitGlobal = !!options.explicitGlobal;
  const isGlobal = explicitGlobal || options.scope.kind === 'global';
  const scopeKey = encodeScope(options.scope);

  let cursorData: ArchiveListCursorData | undefined;
  if (options.cursor !== undefined) {
    cursorData = decodeArchiveCursor<ArchiveListCursorData>(options.cursor, 'archive_list');
    if (cursorData.scope_key !== scopeKey || cursorData.explicit_global !== explicitGlobal) {
      throw new Error('cursor_scope_mismatch: Cursor scope does not match archive list scope');
    }
    if (
      cursorData.slug !== normalizedSlug
      || cursorData.commit !== normalizedCommit
      || cursorData.workflow_type !== normalizedWorkflowType
      || cursorData.limit !== limit
    ) {
      throw new Error('cursor_invalid: Filter parameters changed since cursor was created');
    }
  }

  return withDatabase(dbPath, (db) => {
    deps?.assertActive?.();
    initSchema(db);
    db.exec('BEGIN DEFERRED;');
    try {
      const fingerprint = computeArchiveDatasetFingerprint(db, scopeKey, isGlobal);
      if (cursorData && cursorData.dataset_fingerprint !== fingerprint) {
        throw new Error('cursor_dataset_modified: Archive dataset modified since cursor creation; restart list');
      }

      const conditions: string[] = [];
      const params: Array<string | number> = [];

      if (!isGlobal) {
        conditions.push('scope_key = ?');
        params.push(scopeKey);
      }
      if (normalizedSlug !== null) {
        conditions.push('slug = ?');
        params.push(normalizedSlug);
      }
      if (normalizedCommit !== null) {
        if (normalizedCommit.length === 40) {
          conditions.push('commit_sha = ?');
          params.push(normalizedCommit);
        } else {
          conditions.push('commit_sha LIKE ?');
          params.push(`${normalizedCommit}%`);
        }
      }
      if (normalizedWorkflowType !== null) {
        conditions.push('workflow_type = ?');
        params.push(normalizedWorkflowType);
      }
      if (cursorData) {
        conditions.push('(finished_at < ? OR (finished_at = ? AND id < ?))');
        params.push(cursorData.last_finished_at, cursorData.last_finished_at, cursorData.last_id);
      }

      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const sql = `
        SELECT *
        FROM workflow_archives
        ${whereSql}
        ORDER BY finished_at DESC, id DESC
        LIMIT ?;
      `;

      const fetched = db.prepare(sql).all(...params, limit + 1) as unknown as WorkflowArchiveRecord[];
      const hasDbMore = fetched.length > limit;
      const candidates = fetched.slice(0, limit);

      const scopeObj = options.scope.kind === 'project'
        ? { kind: 'project' as const, project: options.scope.project, explicit_global: explicitGlobal }
        : { kind: 'global' as const, explicit_global: explicitGlobal };
      const filtersObj: ArchiveListEnvelope['filters'] = {
        ...(normalizedSlug !== null ? { slug: normalizedSlug } : {}),
        ...(normalizedCommit !== null ? { commit: normalizedCommit } : {}),
        ...(normalizedWorkflowType !== null ? { workflow_type: normalizedWorkflowType } : {}),
      };

      const checkBudget = (env: ArchiveListEnvelope): boolean => {
        if (options.isWithinBudget) return options.isWithinBudget(env);
        return measureSerializedToolResult(env, {
          action: 'list',
          count: env.items.length,
          has_more: env.has_more,
          next_cursor: env.next_cursor,
        }) <= MAX_TOOL_RESULT_BYTES;
      };

      const admitted: ArchiveListResultItem[] = [];
      let truncatedByBudget = false;

      for (const rec of candidates) {
        const manifest = parseJsonArray<ArchiveManifestEntry>(rec.artifacts_manifest_json);
        const item: ArchiveListResultItem = {
          id: rec.id,
          archive_id: rec.id,
          workflow_type: rec.workflow_type,
          slug: rec.slug,
          commit_sha: rec.commit_sha,
          summary: truncateCodePoints(rec.summary, 240),
          started_at: rec.started_at,
          finished_at: rec.finished_at,
          indexing_status: rec.indexing_status,
          scope: decodeScope(rec.scope_key),
          artifact_count: manifest.length,
          linked_memory_ids: parseJsonArray<number>(rec.linked_memory_ids_json),
          linked_prompt_ids: parseJsonArray<number>(rec.linked_prompt_ids_json),
        };

        const trialItems = [...admitted, item];
        const trialCursor = encodeArchiveCursor({
          op: 'archive_list',
          scope_key: scopeKey,
          explicit_global: explicitGlobal,
          slug: normalizedSlug,
          commit: normalizedCommit,
          workflow_type: normalizedWorkflowType,
          limit,
          last_finished_at: item.finished_at,
          last_id: item.id,
          dataset_fingerprint: fingerprint,
        });

        const trialEnv: ArchiveListEnvelope = {
          domain: 'workflow_archive',
          action: 'list',
          items: trialItems,
          count: trialItems.length,
          scope: scopeObj,
          filters: filtersObj,
          has_more: true,
          next_cursor: trialCursor,
        };

        if (!checkBudget(trialEnv) && admitted.length > 0) {
          truncatedByBudget = true;
          break;
        }
        admitted.push(item);
      }

      const hasMore = (hasDbMore || truncatedByBudget) && admitted.length > 0;
      const lastAdmitted = admitted[admitted.length - 1];
      const nextCursor = hasMore && lastAdmitted
        ? encodeArchiveCursor({
            op: 'archive_list',
            scope_key: scopeKey,
            explicit_global: explicitGlobal,
            slug: normalizedSlug,
            commit: normalizedCommit,
            workflow_type: normalizedWorkflowType,
            limit,
            last_finished_at: lastAdmitted.finished_at,
            last_id: lastAdmitted.id,
            dataset_fingerprint: fingerprint,
          })
        : null;

      db.exec('COMMIT;');
      return {
        domain: 'workflow_archive',
        action: 'list',
        items: admitted,
        count: admitted.length,
        scope: scopeObj,
        filters: filtersObj,
        has_more: hasMore,
        next_cursor: nextCursor,
      };
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
  });
}

export function getWorkflowArchiveDetail(
  dbPath: string,
  options: {
    id: number;
    scope: Scope;
    explicitGlobal?: boolean;
    cursor?: string;
    isWithinBudget?: (result: ArchiveGetResult) => boolean;
  },
  deps?: { assertActive?: () => void },
): ArchiveGetResult {
  deps?.assertActive?.();

  if (!Number.isSafeInteger(options.id) || options.id <= 0) {
    throw new Error("invalid_parameter: 'id' must be a positive integer");
  }

  const explicitGlobal = !!options.explicitGlobal;
  const isGlobal = explicitGlobal || options.scope.kind === 'global';
  const expectedScopeKey = encodeScope(options.scope);

  let record: WorkflowArchiveRecord | null = null;
  withDatabase(dbPath, (db) => {
    deps?.assertActive?.();
    initSchema(db);
    const row = getWorkflowArchiveById(db, options.id);
    if (!row || (!isGlobal && row.scope_key !== expectedScopeKey)) {
      throw new Error(`target_not_found: Workflow archive ${options.id} not found in scope ${options.scope.kind}`);
    }
    record = row;
  });

  const row = record!;
  let byteOffset = 0;

  if (options.cursor !== undefined) {
    const cursorData = decodeArchiveCursor<ArchiveGetCursorData>(options.cursor, 'archive_get');
    if (cursorData.id !== row.id) {
      throw new Error('cursor_invalid: Cursor archive ID does not match requested ID');
    }
    if (cursorData.explicit_global !== explicitGlobal) {
      throw new Error('cursor_invalid: Cursor global flag does not match request');
    }
    if (!isGlobal && cursorData.scope_key !== expectedScopeKey) {
      throw new Error('cursor_scope_mismatch: Cursor scope does not match authorized scope');
    }
    if (cursorData.content_version !== row.content_version) {
      throw new Error('cursor_expired: Archive was modified since page was requested');
    }
    if (!Number.isSafeInteger(cursorData.byte_offset) || cursorData.byte_offset < 0) {
      throw new Error('cursor_invalid: Invalid cursor byte_offset');
    }
    byteOffset = cursorData.byte_offset;
  }

  const linkedMemoryIds = parseJsonArray<number>(row.linked_memory_ids_json);
  const linkedPromptIds = parseJsonArray<number>(row.linked_prompt_ids_json);
  const artifactsManifest = parseJsonArray<ArchiveManifestEntry>(row.artifacts_manifest_json);

  const fullBuffer = Buffer.from(row.artifacts_markdown, 'utf8');
  const totalBytes = fullBuffer.length;

  if (totalBytes === 0) {
    if (byteOffset > 0) {
      throw new Error('cursor_invalid: Cursor offset exceeds archive content length');
    }
    return {
      domain: 'workflow_archive',
      action: 'get',
      id: row.id,
      archive_id: row.id,
      workflow_type: row.workflow_type,
      slug: row.slug,
      commit_sha: row.commit_sha,
      summary: row.summary,
      started_at: row.started_at,
      finished_at: row.finished_at,
      indexing_status: row.indexing_status,
      scope_key: row.scope_key,
      project_key: row.project_key,
      linked_memory_ids: linkedMemoryIds,
      linked_prompt_ids: linkedPromptIds,
      artifacts_manifest: artifactsManifest,
      artifacts_markdown: '',
      offset: 0,
      page_bytes: 0,
      total_bytes: 0,
      has_more: false,
      next_cursor: null,
    };
  }

  if (byteOffset >= totalBytes) {
    throw new Error('cursor_invalid: Cursor offset exceeds archive content length');
  }
  if ((fullBuffer[byteOffset] & 0xc0) === 0x80) {
    throw new Error('cursor_invalid: Cursor offset is not aligned to a UTF-8 character boundary');
  }

  const remainingStr = fullBuffer.subarray(byteOffset).toString('utf8');
  const codePoints = Array.from(remainingStr);

  const buildPage = (slice: string): ArchiveGetResult => {
    const pageBytes = Buffer.byteLength(slice, 'utf8');
    const nextOffset = byteOffset + pageBytes;
    const hasMore = nextOffset < totalBytes;
    const nextCursor = hasMore
      ? encodeArchiveCursor({
          op: 'archive_get',
          scope_key: expectedScopeKey,
          explicit_global: explicitGlobal,
          id: row.id,
          content_version: row.content_version,
          byte_offset: nextOffset,
        })
      : null;

    return {
      domain: 'workflow_archive',
      action: 'get',
      id: row.id,
      archive_id: row.id,
      workflow_type: row.workflow_type,
      slug: row.slug,
      commit_sha: row.commit_sha,
      summary: row.summary,
      started_at: row.started_at,
      finished_at: row.finished_at,
      indexing_status: row.indexing_status,
      scope_key: row.scope_key,
      project_key: row.project_key,
      linked_memory_ids: linkedMemoryIds,
      linked_prompt_ids: linkedPromptIds,
      artifacts_manifest: artifactsManifest,
      artifacts_markdown: slice,
      offset: byteOffset,
      page_bytes: pageBytes,
      total_bytes: totalBytes,
      has_more: hasMore,
      next_cursor: nextCursor,
    };
  };

  const fits = (res: ArchiveGetResult): boolean => {
    if (options.isWithinBudget) return options.isWithinBudget(res);
    return measureSerializedToolResult(res, {
      action: 'get',
      id: res.id,
      archive_id: res.archive_id,
      workflow_type: res.workflow_type,
      slug: res.slug,
      commit_sha: res.commit_sha,
      started_at: res.started_at,
      finished_at: res.finished_at,
      indexing_status: res.indexing_status,
      linked_memory_ids: res.linked_memory_ids,
      linked_prompt_ids: res.linked_prompt_ids,
      artifacts_manifest: res.artifacts_manifest,
      offset: res.offset,
      page_bytes: res.page_bytes,
      total_bytes: res.total_bytes,
      has_more: res.has_more,
      next_cursor: res.next_cursor,
    }) <= MAX_TOOL_RESULT_BYTES;
  };

  // Fast path: check if entire remaining markdown fits in one page
  const fullCandidate = buildPage(remainingStr);
  if (fits(fullCandidate)) {
    return fullCandidate;
  }

  // Binary search maximal code-point prefix that strictly fits MAX_TOOL_RESULT_BYTES
  let low = 1;
  let high = codePoints.length;
  let bestEnd = 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const trialSlice = codePoints.slice(0, mid).join('');
    const trialRes = buildPage(trialSlice);
    if (fits(trialRes)) {
      bestEnd = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return buildPage(codePoints.slice(0, bestEnd).join(''));
}
