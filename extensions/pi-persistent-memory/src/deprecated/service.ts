import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withDatabase } from '../storage/db.ts';
import { initSchema } from '../storage/schema.ts';
import { decodeScope, encodeScope } from '../identity.ts';
import {
  buildDocumentTermIndex,
  extractTokens,
  getQueryMeaningfulTerms,
} from '../search/tokenizer.ts';
import {
  MAX_TOOL_RESULT_BYTES,
  measureSerializedToolResult,
} from '../tools/result-helper.ts';
import type { Memory, Scope } from '../types.ts';
import type {
  DeprecatedChainEnvelope,
  DeprecatedChainEntry,
  DeprecatedChainStatus,
  DeprecatedGetResult,
  DeprecatedListEnvelope,
  DeprecatedListItem,
  DeprecatedScopeEnvelope,
  DeprecatedSearchEnvelope,
  DeprecatedSearchResultItem,
} from './types.ts';

interface DeprecatedRow extends Memory {
  archive_id: number | null;
}

interface DeprecatedListCursorData {
  op: 'deprecated_list';
  scope_key: string;
  explicit_global: boolean;
  topic_key: string | null;
  limit: number;
  last_superseded_at: string;
  last_id: number;
  dataset_fingerprint: string;
}

interface DeprecatedSearchCursorData {
  op: 'deprecated_search';
  scope_key: string;
  explicit_global: boolean;
  query_hash: string;
  topic_key: string | null;
  limit: number;
  offset: number;
  dataset_fingerprint: string;
}

interface DeprecatedGetCursorData {
  op: 'deprecated_get';
  scope_key: string;
  explicit_global: boolean;
  id: number;
  content_version: number;
  superseded_at: string;
  superseded_by: number | null;
  field: 'title' | 'content';
  offset: number;
}

interface DeprecatedChainCursorData {
  op: 'deprecated_chain';
  scope_key: string;
  explicit_global: boolean;
  anchor_id: number;
  anchor_by: 'id' | 'topic_key';
  topic_key: string | null;
  offset: number;
  dataset_fingerprint: string;
}

type DeprecatedCursorData =
  | DeprecatedListCursorData
  | DeprecatedSearchCursorData
  | DeprecatedGetCursorData
  | DeprecatedChainCursorData;

function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function hashQuery(query: string): string {
  return createHash('sha256').update(query.trim().toLowerCase(), 'utf8').digest('hex').slice(0, 16);
}

function encodeDeprecatedCursor(data: DeprecatedCursorData): string {
  return Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
}

function decodeDeprecatedCursor<T extends DeprecatedCursorData>(
  raw: string,
  expectedOp: T['op'],
): T {
  if (!isNonEmptyText(raw)) {
    throw new Error('cursor_invalid: Cursor must be a non-empty string');
  }
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || parsed.op !== expectedOp) {
      throw new Error(`Expected cursor op '${expectedOp}'`);
    }
    return parsed as T;
  } catch (err: any) {
    throw new Error(`cursor_invalid: Failed to decode cursor (${err?.message ?? String(err)})`);
  }
}

function truncateCodePoints(text: string, maxCodePoints: number): { text: string; truncated: boolean } {
  const cps = Array.from(text);
  if (cps.length <= maxCodePoints) {
    return { text, truncated: false };
  }
  return {
    text: cps.slice(0, maxCodePoints).join('') + '...',
    truncated: true,
  };
}

function makeScopeEnvelope(scope: Scope, explicitGlobal: boolean): DeprecatedScopeEnvelope {
  return scope.kind === 'project'
    ? { kind: 'project', project: scope.project, explicit_global: explicitGlobal }
    : { kind: 'global', explicit_global: explicitGlobal };
}

function computeDeprecatedDatasetFingerprint(
  db: DatabaseSync,
  scopeKey: string,
  expandGlobal: boolean,
): string {
  const sql = expandGlobal
    ? `
      SELECT m.id, m.content_version, m.superseded_at, m.superseded_by, m.deleted_at, wam.archive_id
      FROM memories m
      LEFT JOIN workflow_archive_memories wam ON wam.memory_id = m.id
      WHERE m.superseded_at IS NOT NULL AND m.deleted_at IS NULL
      ORDER BY m.id ASC;
    `
    : `
      SELECT m.id, m.content_version, m.superseded_at, m.superseded_by, m.deleted_at, wam.archive_id
      FROM memories m
      LEFT JOIN workflow_archive_memories wam ON wam.memory_id = m.id
      WHERE m.scope_key = ? AND m.superseded_at IS NOT NULL AND m.deleted_at IS NULL
      ORDER BY m.id ASC;
    `;

  const rows = (expandGlobal ? db.prepare(sql).all() : db.prepare(sql).all(scopeKey)) as Array<{
    id: number;
    content_version: number;
    superseded_at: string;
    superseded_by: number | null;
    deleted_at: string | null;
    archive_id: number | null;
  }>;

  const serialized = rows
    .map((r) => `${r.id}:${r.content_version}:${r.superseded_at}:${r.superseded_by ?? ''}:${r.archive_id ?? ''}`)
    .join('|');
  return createHash('sha256').update(serialized, 'utf8').digest('hex').slice(0, 16);
}

function buildDeprecatedExcerpt(
  content: string,
  terms: string[],
  maxCodePoints = 220,
): string {
  const trimmed = content.trim();
  if (!trimmed) return '';
  if (terms.length === 0) {
    return truncateCodePoints(trimmed, maxCodePoints).text;
  }

  const lower = trimmed.toLowerCase();
  let matchIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) {
      matchIdx = idx;
    }
  }

  if (matchIdx === -1) {
    return truncateCodePoints(trimmed, maxCodePoints).text;
  }

  const prefixCodePoints = Array.from(trimmed.slice(0, matchIdx)).length;
  const allCodePoints = Array.from(trimmed);
  if (allCodePoints.length <= maxCodePoints) {
    return trimmed;
  }
  const half = Math.floor(maxCodePoints / 2);
  const start = Math.max(0, prefixCodePoints - half);
  const end = Math.min(allCodePoints.length, start + maxCodePoints);
  const snippet = allCodePoints.slice(start, end).join('').replace(/\s+/g, ' ').trim();
  const prefix = start > 0 ? '...' : '';
  const suffix = end < allCodePoints.length ? '...' : '';
  return `${prefix}${snippet}${suffix}`;
}

export function listDeprecatedMemories(
  dbPath: string,
  options: {
    scope: Scope;
    explicitGlobal?: boolean;
    topicKey?: string;
    limit?: number;
    cursor?: string;
    isWithinBudget?: (envelope: DeprecatedListEnvelope) => boolean;
  },
  deps?: { assertActive?: () => void },
): DeprecatedListEnvelope {
  deps?.assertActive?.();

  let normalizedTopicKey: string | null = null;
  if (options.topicKey !== undefined) {
    if (!isNonEmptyText(options.topicKey)) {
      throw new Error("invalid_parameter: 'topic_key' must be a non-empty string");
    }
    normalizedTopicKey = options.topicKey.trim();
  }

  const limit = options.limit !== undefined ? options.limit : 10;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
    throw new Error("invalid_parameter: 'limit' must be an integer between 1 and 20");
  }

  const explicitGlobal = !!options.explicitGlobal;
  const scopeKey = encodeScope(options.scope);

  let cursorData: DeprecatedListCursorData | undefined;
  if (options.cursor !== undefined) {
    cursorData = decodeDeprecatedCursor<DeprecatedListCursorData>(options.cursor, 'deprecated_list');
    if (cursorData.scope_key !== scopeKey || cursorData.explicit_global !== explicitGlobal) {
      throw new Error('cursor_scope_mismatch: Cursor scope does not match deprecated list scope');
    }
    if (cursorData.topic_key !== normalizedTopicKey || cursorData.limit !== limit) {
      throw new Error('cursor_invalid: Filter parameters changed since cursor was created');
    }
    if (typeof cursorData.last_superseded_at !== 'string' || !Number.isSafeInteger(cursorData.last_id)) {
      throw new Error('cursor_invalid: Corrupted pagination position in cursor');
    }
  }

  return withDatabase(dbPath, (db) => {
    deps?.assertActive?.();
    initSchema(db);
    db.exec('BEGIN DEFERRED;');
    try {
      const fingerprint = computeDeprecatedDatasetFingerprint(db, scopeKey, explicitGlobal);
      if (cursorData && cursorData.dataset_fingerprint !== fingerprint) {
        throw new Error('cursor_expired: Deprecated memory dataset modified since cursor creation; restart list');
      }

      const conditions: string[] = ['m.superseded_at IS NOT NULL', 'm.deleted_at IS NULL'];
      const params: Array<string | number> = [];

      if (!explicitGlobal) {
        conditions.push('m.scope_key = ?');
        params.push(scopeKey);
      }
      if (normalizedTopicKey !== null) {
        conditions.push('m.topic_key = ?');
        params.push(normalizedTopicKey);
      }
      if (cursorData) {
        conditions.push('(m.superseded_at < ? OR (m.superseded_at = ? AND m.id < ?))');
        params.push(cursorData.last_superseded_at, cursorData.last_superseded_at, cursorData.last_id);
      }

      const sql = `
        SELECT
          m.*,
          wam.archive_id
        FROM memories m
        LEFT JOIN workflow_archive_memories wam ON wam.memory_id = m.id
        WHERE ${conditions.join(' AND ')}
        ORDER BY m.superseded_at DESC, m.id DESC
        LIMIT ?;
      `;

      const fetched = db.prepare(sql).all(...params, limit + 1) as unknown as DeprecatedRow[];
      const hasDbMore = fetched.length > limit;
      const candidates = fetched.slice(0, limit);

      const scopeObj = makeScopeEnvelope(options.scope, explicitGlobal);
      const filtersObj: DeprecatedListEnvelope['filters'] = {
        ...(normalizedTopicKey !== null ? { topic_key: normalizedTopicKey } : {}),
      };

      const checkBudget = (env: DeprecatedListEnvelope): boolean => {
        if (options.isWithinBudget) return options.isWithinBudget(env);
        return measureSerializedToolResult(env, {
          domain: 'deprecated_memory',
          action: 'list',
          count: env.items.length,
          has_more: env.has_more,
          next_cursor: env.next_cursor,
        }) <= MAX_TOOL_RESULT_BYTES;
      };

      const admitted: DeprecatedListItem[] = [];
      let truncatedByBudget = false;

      for (const rec of candidates) {
        let item: DeprecatedListItem = {
          id: rec.id,
          title: truncateCodePoints(rec.title, 120).text,
          type: rec.type,
          topic_key: rec.topic_key,
          scope: decodeScope(rec.scope_key),
          created_at: rec.created_at,
          superseded_at: rec.superseded_at!,
          superseded_by: rec.superseded_by,
          archive_id: rec.archive_id ?? null,
        };

        const makeTrialEnv = (cand: DeprecatedListItem): DeprecatedListEnvelope => {
          const trialItems = [...admitted, cand];
          const trialCursor = encodeDeprecatedCursor({
            op: 'deprecated_list',
            scope_key: scopeKey,
            explicit_global: explicitGlobal,
            topic_key: normalizedTopicKey,
            limit,
            last_superseded_at: cand.superseded_at,
            last_id: cand.id,
            dataset_fingerprint: fingerprint,
          });
          return {
            domain: 'deprecated_memory',
            action: 'list',
            items: trialItems,
            count: trialItems.length,
            scope: scopeObj,
            filters: filtersObj,
            has_more: true,
            next_cursor: trialCursor,
          };
        };

        if (!checkBudget(makeTrialEnv(item))) {
          if (admitted.length > 0) {
            truncatedByBudget = true;
            break;
          }
          // Abbreviate first item safely if oversized
          item = { ...item, title: truncateCodePoints(rec.title, 40).text };
        }

        admitted.push(item);
      }

      const hasMore = (hasDbMore || truncatedByBudget) && admitted.length > 0;
      const lastAdmitted = admitted[admitted.length - 1];
      const nextCursor = hasMore && lastAdmitted
        ? encodeDeprecatedCursor({
            op: 'deprecated_list',
            scope_key: scopeKey,
            explicit_global: explicitGlobal,
            topic_key: normalizedTopicKey,
            limit,
            last_superseded_at: lastAdmitted.superseded_at,
            last_id: lastAdmitted.id,
            dataset_fingerprint: fingerprint,
          })
        : null;

      db.exec('COMMIT;');
      return {
        domain: 'deprecated_memory',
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

export function searchDeprecatedMemories(
  dbPath: string,
  options: {
    query: string;
    scope: Scope;
    explicitGlobal?: boolean;
    topicKey?: string;
    limit?: number;
    cursor?: string;
    isWithinBudget?: (envelope: DeprecatedSearchEnvelope) => boolean;
  },
  deps?: { assertActive?: () => void },
): DeprecatedSearchEnvelope {
  deps?.assertActive?.();

  if (!isNonEmptyText(options.query)) {
    throw new Error("invalid_parameter: 'query' must be a non-empty string");
  }
  const trimmedQuery = options.query.trim();
  const trimmedQueryLower = trimmedQuery.toLowerCase();

  let normalizedTopicKey: string | null = null;
  if (options.topicKey !== undefined) {
    if (!isNonEmptyText(options.topicKey)) {
      throw new Error("invalid_parameter: 'topic_key' must be a non-empty string");
    }
    normalizedTopicKey = options.topicKey.trim();
  }

  const limit = options.limit !== undefined ? options.limit : 5;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
    throw new Error("invalid_parameter: 'limit' must be an integer between 1 and 20");
  }

  const explicitGlobal = !!options.explicitGlobal;
  const scopeKey = encodeScope(options.scope);
  const queryHash = hashQuery(trimmedQuery);

  let terms = getQueryMeaningfulTerms(trimmedQuery);
  if (terms.length === 0) {
    terms = extractTokens(trimmedQuery);
  }
  if (terms.length === 0) {
    terms = [trimmedQueryLower];
  }

  let cursorData: DeprecatedSearchCursorData | undefined;
  if (options.cursor !== undefined) {
    cursorData = decodeDeprecatedCursor<DeprecatedSearchCursorData>(options.cursor, 'deprecated_search');
    if (cursorData.scope_key !== scopeKey || cursorData.explicit_global !== explicitGlobal) {
      throw new Error('cursor_scope_mismatch: Cursor scope does not match deprecated search scope');
    }
    if (
      cursorData.query_hash !== queryHash ||
      cursorData.topic_key !== normalizedTopicKey ||
      cursorData.limit !== limit
    ) {
      throw new Error('cursor_invalid: Search selectors changed since cursor was created');
    }
    if (!Number.isSafeInteger(cursorData.offset) || cursorData.offset < 0) {
      throw new Error('cursor_invalid: Invalid cursor offset');
    }
  }

  return withDatabase(dbPath, (db) => {
    deps?.assertActive?.();
    initSchema(db);
    db.exec('BEGIN DEFERRED;');
    try {
      const fingerprint = computeDeprecatedDatasetFingerprint(db, scopeKey, explicitGlobal);
      if (cursorData && cursorData.dataset_fingerprint !== fingerprint) {
        throw new Error('cursor_expired: Deprecated memory dataset modified since cursor creation; restart search');
      }

      const conditions: string[] = ['m.superseded_at IS NOT NULL', 'm.deleted_at IS NULL'];
      const params: Array<string | number> = [];

      if (!explicitGlobal) {
        conditions.push('m.scope_key = ?');
        params.push(scopeKey);
      }
      if (normalizedTopicKey !== null) {
        conditions.push('m.topic_key = ?');
        params.push(normalizedTopicKey);
      }

      const sql = `
        SELECT
          m.*,
          wam.archive_id
        FROM memories m
        LEFT JOIN workflow_archive_memories wam ON wam.memory_id = m.id
        WHERE ${conditions.join(' AND ')}
        ORDER BY m.superseded_at DESC, m.id DESC;
      `;

      const rows = db.prepare(sql).all(...params) as unknown as DeprecatedRow[];

      const scored: Array<{ row: DeprecatedRow; score: number }> = [];
      for (const row of rows) {
        const titleLower = row.title.toLowerCase();
        const contentLower = row.content.toLowerCase();
        const topicLower = (row.topic_key ?? '').toLowerCase();

        const titleIdx = buildDocumentTermIndex(row.title);
        const contentIdx = buildDocumentTermIndex(row.content);
        const topicIdx = row.topic_key ? buildDocumentTermIndex(row.topic_key) : null;

        let matchedAny = 0;
        let matchedTitle = 0;
        let matchedTopic = 0;

        for (const term of terms) {
          const inTitle =
            titleIdx.maximalTokens.has(term) ||
            titleIdx.constituentSegments.has(term) ||
            titleLower.includes(term);
          const inContent =
            contentIdx.maximalTokens.has(term) ||
            contentIdx.constituentSegments.has(term) ||
            contentLower.includes(term);
          const inTopic =
            topicIdx !== null &&
            (topicIdx.maximalTokens.has(term) ||
              topicIdx.constituentSegments.has(term) ||
              topicLower.includes(term));

          if (inTitle || inContent || inTopic) {
            matchedAny++;
            if (inTitle) matchedTitle++;
            if (inTopic) matchedTopic++;
          }
        }

        if (matchedAny === 0) continue;

        const coverage = matchedAny / terms.length;
        const titleBoost = (matchedTitle / terms.length) * 0.5;
        const topicBoost = (matchedTopic / terms.length) * 0.4;
        const exactPhraseBoost =
          (titleLower.includes(trimmedQueryLower) ? 0.3 : 0) +
          (topicLower.includes(trimmedQueryLower) ? 0.3 : 0) +
          (contentLower.includes(trimmedQueryLower) ? 0.15 : 0);

        const score = Number((coverage + titleBoost + topicBoost + exactPhraseBoost).toFixed(6));
        scored.push({ row, score });
      }

      scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const aSup = a.row.superseded_at ?? '';
        const bSup = b.row.superseded_at ?? '';
        if (bSup !== aSup) return bSup > aSup ? 1 : -1;
        return b.row.id - a.row.id;
      });

      const offset = cursorData ? cursorData.offset : 0;
      if (offset > 0 && offset >= scored.length) {
        throw new Error('cursor_invalid: Cursor offset exceeds search results length');
      }

      const slice = scored.slice(offset, offset + limit);
      const scopeObj = makeScopeEnvelope(options.scope, explicitGlobal);
      const filtersObj: DeprecatedSearchEnvelope['filters'] = {
        query: trimmedQuery,
        ...(normalizedTopicKey !== null ? { topic_key: normalizedTopicKey } : {}),
      };

      const checkBudget = (env: DeprecatedSearchEnvelope): boolean => {
        if (options.isWithinBudget) return options.isWithinBudget(env);
        return measureSerializedToolResult(env, {
          domain: 'deprecated_memory',
          action: 'search',
          count: env.results.length,
          has_more: env.has_more,
          next_cursor: env.next_cursor,
        }) <= MAX_TOOL_RESULT_BYTES;
      };

      const admitted: DeprecatedSearchResultItem[] = [];
      let nextOffset = offset;

      for (const cand of slice) {
        let item: DeprecatedSearchResultItem = {
          id: cand.row.id,
          title: truncateCodePoints(cand.row.title, 120).text,
          type: cand.row.type,
          topic_key: cand.row.topic_key,
          scope: decodeScope(cand.row.scope_key),
          score: cand.score,
          excerpt: buildDeprecatedExcerpt(cand.row.content, terms, 220),
          created_at: cand.row.created_at,
          superseded_at: cand.row.superseded_at!,
          superseded_by: cand.row.superseded_by,
          archive_id: cand.row.archive_id ?? null,
        };

        const makeTrialEnv = (entry: DeprecatedSearchResultItem): DeprecatedSearchEnvelope => {
          const trialResults = [...admitted, entry];
          const trialNextOffset = offset + trialResults.length;
          const trialHasMore = trialNextOffset < scored.length;
          const trialCursor = trialHasMore
            ? encodeDeprecatedCursor({
                op: 'deprecated_search',
                scope_key: scopeKey,
                explicit_global: explicitGlobal,
                query_hash: queryHash,
                topic_key: normalizedTopicKey,
                limit,
                offset: trialNextOffset,
                dataset_fingerprint: fingerprint,
              })
            : null;
          return {
            domain: 'deprecated_memory',
            action: 'search',
            results: trialResults,
            count: trialResults.length,
            scope: scopeObj,
            filters: filtersObj,
            has_more: trialHasMore,
            next_cursor: trialCursor,
          };
        };

        if (!checkBudget(makeTrialEnv(item))) {
          if (admitted.length > 0) {
            break;
          }
          item = {
            ...item,
            title: truncateCodePoints(cand.row.title, 40).text,
            excerpt: buildDeprecatedExcerpt(cand.row.content, terms, 80),
          };
        }

        admitted.push(item);
        nextOffset = offset + admitted.length;
      }

      const hasMore = nextOffset < scored.length;
      const nextCursor = hasMore
        ? encodeDeprecatedCursor({
            op: 'deprecated_search',
            scope_key: scopeKey,
            explicit_global: explicitGlobal,
            query_hash: queryHash,
            topic_key: normalizedTopicKey,
            limit,
            offset: nextOffset,
            dataset_fingerprint: fingerprint,
          })
        : null;

      db.exec('COMMIT;');
      return {
        domain: 'deprecated_memory',
        action: 'search',
        results: admitted,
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

export function getDeprecatedMemoryDetail(
  dbPath: string,
  options: {
    id: number;
    scope: Scope;
    explicitGlobal?: boolean;
    cursor?: string;
    isWithinBudget?: (result: DeprecatedGetResult) => boolean;
  },
  deps?: { assertActive?: () => void },
): DeprecatedGetResult {
  deps?.assertActive?.();

  if (typeof options.id !== 'number' || !Number.isSafeInteger(options.id) || options.id <= 0) {
    throw new Error("invalid_parameter: 'id' must be a positive integer");
  }

  const explicitGlobal = !!options.explicitGlobal;
  const expectedScopeKey = encodeScope(options.scope);

  let row!: DeprecatedRow;
  let supersedesId: number | null = null;

  withDatabase(dbPath, (db) => {
    deps?.assertActive?.();
    initSchema(db);

    const found = db.prepare(`
      SELECT m.*, wam.archive_id
      FROM memories m
      LEFT JOIN workflow_archive_memories wam ON wam.memory_id = m.id
      WHERE m.id = ?;
    `).get(options.id) as DeprecatedRow | undefined;

    if (!found || (!explicitGlobal && found.scope_key !== expectedScopeKey)) {
      throw new Error(`target_not_found: Deprecated memory ${options.id} not found in scope ${options.scope.kind}`);
    }
    if (found.superseded_at === null) {
      if (found.deleted_at !== null) {
        throw new Error(`target_deleted: Memory ${options.id} is soft-deleted and not deprecated`);
      }
      throw new Error(`target_not_deprecated: Memory ${options.id} is active and not deprecated; use memory_get`);
    }

    const pred = db.prepare(`
      SELECT id FROM memories
      WHERE superseded_by = ? AND scope_key = ?
      ORDER BY id ASC
      LIMIT 1;
    `).get(found.id, found.scope_key) as { id: number } | undefined;

    row = found;
    supersedesId = pred ? Number(pred.id) : null;
  });

  let cursorData: DeprecatedGetCursorData | undefined;
  if (options.cursor !== undefined) {
    cursorData = decodeDeprecatedCursor<DeprecatedGetCursorData>(options.cursor, 'deprecated_get');
    if (cursorData.explicit_global !== explicitGlobal || (!explicitGlobal && cursorData.scope_key !== expectedScopeKey)) {
      throw new Error('cursor_scope_mismatch: Cursor scope does not match authorized scope');
    }
    if (cursorData.id !== row.id) {
      throw new Error('cursor_invalid: Cursor memory ID does not match requested ID');
    }
    if (
      cursorData.content_version !== row.content_version ||
      cursorData.superseded_at !== row.superseded_at ||
      cursorData.superseded_by !== row.superseded_by
    ) {
      throw new Error('cursor_expired: Deprecated memory record changed since page was requested');
    }
    if (
      (cursorData.field !== 'title' && cursorData.field !== 'content') ||
      !Number.isSafeInteger(cursorData.offset) ||
      cursorData.offset < 0
    ) {
      throw new Error('cursor_invalid: Invalid cursor field or offset');
    }
  }

  const recordScope = decodeScope(row.scope_key);
  const titleBytes = Buffer.byteLength(row.title, 'utf8');
  const contentBytes = Buffer.byteLength(row.content, 'utf8');
  const titleNeedsPaging = titleBytes > 300;

  const fits = (res: DeprecatedGetResult): boolean => {
    if (options.isWithinBudget) return options.isWithinBudget(res);
    return measureSerializedToolResult(res, {
      domain: 'deprecated_memory',
      action: 'get',
      id: res.id,
      title: res.title,
      type: res.type,
      topic_key: res.topic_key,
      superseded_at: res.superseded_at,
      superseded_by: res.superseded_by,
      supersedes_id: res.supersedes_id,
      archive_id: res.archive_id,
      field: res.field,
      offset: res.offset,
      total_field_bytes: res.total_field_bytes,
      page_bytes: res.page_bytes,
      has_more: res.has_more,
      next_cursor: res.next_cursor,
    }) <= MAX_TOOL_RESULT_BYTES;
  };

  // Single-page fast path when no cursor provided
  if (!cursorData) {
    const singlePage: DeprecatedGetResult = {
      domain: 'deprecated_memory',
      action: 'get',
      id: row.id,
      title: row.title,
      content: row.content,
      type: row.type,
      topic_key: row.topic_key,
      scope: recordScope,
      scope_key: row.scope_key,
      content_version: row.content_version,
      created_at: row.created_at,
      updated_at: row.updated_at,
      superseded_at: row.superseded_at!,
      superseded_by: row.superseded_by,
      supersedes_id: supersedesId,
      archive_id: row.archive_id ?? null,
      field: 'content',
      offset: 0,
      total_field_bytes: contentBytes,
      page_bytes: contentBytes,
      has_more: false,
      next_cursor: null,
    };
    if (fits(singlePage)) {
      return singlePage;
    }
  }

  const currentField: 'title' | 'content' = cursorData
    ? cursorData.field
    : titleNeedsPaging
      ? 'title'
      : 'content';
  const currentOffset = cursorData ? cursorData.offset : 0;

  if (currentField === 'title') {
    const titleCodePoints = Array.from(row.title);
    if (currentOffset >= titleCodePoints.length) {
      throw new Error('cursor_invalid: Cursor offset exceeds title length');
    }

    const buildTitlePage = (endIdx: number): DeprecatedGetResult => {
      const slice = titleCodePoints.slice(currentOffset, endIdx).join('');
      const isComplete = endIdx >= titleCodePoints.length;
      const hasMore = !isComplete || row.content.length > 0;
      const nextCursor = hasMore
        ? encodeDeprecatedCursor({
            op: 'deprecated_get',
            scope_key: expectedScopeKey,
            explicit_global: explicitGlobal,
            id: row.id,
            content_version: row.content_version,
            superseded_at: row.superseded_at!,
            superseded_by: row.superseded_by,
            field: isComplete ? 'content' : 'title',
            offset: isComplete ? 0 : endIdx,
          })
        : null;

      return {
        domain: 'deprecated_memory',
        action: 'get',
        id: row.id,
        title: slice,
        content: '',
        type: row.type,
        topic_key: row.topic_key,
        scope: recordScope,
        scope_key: row.scope_key,
        content_version: row.content_version,
        created_at: row.created_at,
        updated_at: row.updated_at,
        superseded_at: row.superseded_at!,
        superseded_by: row.superseded_by,
        supersedes_id: supersedesId,
        archive_id: row.archive_id ?? null,
        field: 'title',
        offset: currentOffset,
        total_field_bytes: titleBytes,
        page_bytes: Buffer.byteLength(slice, 'utf8'),
        has_more: hasMore,
        next_cursor: nextCursor,
      };
    };

    let low = currentOffset + 1;
    let high = titleCodePoints.length;
    let bestEnd = currentOffset + 1;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      if (fits(buildTitlePage(mid))) {
        bestEnd = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return buildTitlePage(bestEnd);
  }

  // Field is 'content'
  const isTitleAbbrev = titleNeedsPaging;
  const safeTitle = isTitleAbbrev ? truncateCodePoints(row.title, 60).text : row.title;
  const titleGuidance = isTitleAbbrev
    ? "Title exceeds page budget; full title was paged via field: 'title'"
    : undefined;

  const contentCodePoints = Array.from(row.content);
  if (contentCodePoints.length === 0) {
    if (currentOffset > 0) {
      throw new Error('cursor_invalid: Cursor offset exceeds content length');
    }
    return {
      domain: 'deprecated_memory',
      action: 'get',
      id: row.id,
      title: safeTitle,
      content: '',
      type: row.type,
      topic_key: row.topic_key,
      scope: recordScope,
      scope_key: row.scope_key,
      content_version: row.content_version,
      created_at: row.created_at,
      updated_at: row.updated_at,
      superseded_at: row.superseded_at!,
      superseded_by: row.superseded_by,
      supersedes_id: supersedesId,
      archive_id: row.archive_id ?? null,
      field: 'content',
      offset: 0,
      total_field_bytes: 0,
      page_bytes: 0,
      has_more: false,
      next_cursor: null,
      ...(isTitleAbbrev ? { title_abbreviated: true, title_guidance: titleGuidance } : {}),
    };
  }

  if (currentOffset >= contentCodePoints.length) {
    throw new Error('cursor_invalid: Cursor offset exceeds content length');
  }

  const buildContentPage = (endIdx: number): DeprecatedGetResult => {
    const slice = contentCodePoints.slice(currentOffset, endIdx).join('');
    const isComplete = endIdx >= contentCodePoints.length;
    const hasMore = !isComplete;
    const nextCursor = hasMore
      ? encodeDeprecatedCursor({
          op: 'deprecated_get',
          scope_key: expectedScopeKey,
          explicit_global: explicitGlobal,
          id: row.id,
          content_version: row.content_version,
          superseded_at: row.superseded_at!,
          superseded_by: row.superseded_by,
          field: 'content',
          offset: endIdx,
        })
      : null;

    return {
      domain: 'deprecated_memory',
      action: 'get',
      id: row.id,
      title: safeTitle,
      content: slice,
      type: row.type,
      topic_key: row.topic_key,
      scope: recordScope,
      scope_key: row.scope_key,
      content_version: row.content_version,
      created_at: row.created_at,
      updated_at: row.updated_at,
      superseded_at: row.superseded_at!,
      superseded_by: row.superseded_by,
      supersedes_id: supersedesId,
      archive_id: row.archive_id ?? null,
      field: 'content',
      offset: currentOffset,
      total_field_bytes: contentBytes,
      page_bytes: Buffer.byteLength(slice, 'utf8'),
      has_more: hasMore,
      next_cursor: nextCursor,
      ...(isTitleAbbrev ? { title_abbreviated: true, title_guidance: titleGuidance } : {}),
    };
  };

  let low = currentOffset + 1;
  let high = contentCodePoints.length;
  let bestEnd = currentOffset + 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(buildContentPage(mid))) {
      bestEnd = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return buildContentPage(bestEnd);
}

export function getDeprecatedMemoryChain(
  dbPath: string,
  options: {
    id?: number;
    topicKey?: string;
    scope: Scope;
    explicitGlobal?: boolean;
    cursor?: string;
    isWithinBudget?: (envelope: DeprecatedChainEnvelope) => boolean;
  },
  deps?: { assertActive?: () => void },
): DeprecatedChainEnvelope {
  deps?.assertActive?.();

  const hasId = options.id !== undefined;
  const hasTopicKey = options.topicKey !== undefined;
  if ((hasId && hasTopicKey) || (!hasId && !hasTopicKey)) {
    throw new Error("invalid_parameter: Action 'chain' requires exactly one of 'id' or 'topic_key'");
  }

  let normalizedTopicKey: string | null = null;
  if (hasId) {
    if (typeof options.id !== 'number' || !Number.isSafeInteger(options.id) || options.id <= 0) {
      throw new Error("invalid_parameter: 'id' must be a positive integer");
    }
  } else {
    if (!isNonEmptyText(options.topicKey)) {
      throw new Error("invalid_parameter: 'topic_key' must be a non-empty string");
    }
    normalizedTopicKey = options.topicKey.trim();
  }

  const explicitGlobal = !!options.explicitGlobal;
  const expectedScopeKey = encodeScope(options.scope);
  const anchorBy: 'id' | 'topic_key' = hasId ? 'id' : 'topic_key';

  let cursorData: DeprecatedChainCursorData | undefined;
  if (options.cursor !== undefined) {
    cursorData = decodeDeprecatedCursor<DeprecatedChainCursorData>(options.cursor, 'deprecated_chain');
    if (cursorData.scope_key !== expectedScopeKey || cursorData.explicit_global !== explicitGlobal) {
      throw new Error('cursor_scope_mismatch: Cursor scope does not match chain request scope');
    }
    if (cursorData.anchor_by !== anchorBy || cursorData.topic_key !== normalizedTopicKey) {
      throw new Error('cursor_invalid: Chain anchor selectors changed since cursor was created');
    }
    if (hasId && cursorData.anchor_id !== options.id) {
      throw new Error('cursor_invalid: Chain cursor anchor ID does not match requested ID');
    }
    if (!Number.isSafeInteger(cursorData.offset) || cursorData.offset < 0) {
      throw new Error('cursor_invalid: Invalid cursor offset');
    }
  }

  return withDatabase(dbPath, (db) => {
    deps?.assertActive?.();
    initSchema(db);
    db.exec('BEGIN DEFERRED;');
    try {
      let anchor: DeprecatedRow | undefined;

      if (hasId) {
        const found = db.prepare(`
          SELECT m.*, wam.archive_id
          FROM memories m
          LEFT JOIN workflow_archive_memories wam ON wam.memory_id = m.id
          WHERE m.id = ?;
        `).get(options.id!) as DeprecatedRow | undefined;

        if (!found || (!explicitGlobal && found.scope_key !== expectedScopeKey)) {
          throw new Error(`target_not_found: Memory ${options.id} not found in scope ${options.scope.kind}`);
        }
        anchor = found;
      } else {
        const findInScope = db.prepare(`
          SELECT m.*, wam.archive_id
          FROM memories m
          LEFT JOIN workflow_archive_memories wam ON wam.memory_id = m.id
          WHERE m.scope_key = ? AND m.topic_key = ?
          ORDER BY
            CASE WHEN m.superseded_at IS NULL AND m.deleted_at IS NULL THEN 0 ELSE 1 END ASC,
            m.id DESC
          LIMIT 1;
        `);

        if (!explicitGlobal) {
          anchor = findInScope.get(expectedScopeKey, normalizedTopicKey!) as DeprecatedRow | undefined;
          if (!anchor) {
            throw new Error(`target_not_found: No memory found for topic_key '${normalizedTopicKey}' in scope ${options.scope.kind}`);
          }
        } else {
          // Prefer local scope first when explicitGlobal is true
          anchor = findInScope.get(expectedScopeKey, normalizedTopicKey!) as DeprecatedRow | undefined;
          if (!anchor) {
            const distinctScopes = db.prepare(
              'SELECT DISTINCT scope_key FROM memories WHERE topic_key = ? ORDER BY scope_key ASC;',
            ).all(normalizedTopicKey!) as Array<{ scope_key: string }>;

            if (distinctScopes.length === 0) {
              throw new Error(`target_not_found: No memory found for topic_key '${normalizedTopicKey}'`);
            }
            if (distinctScopes.length > 1) {
              throw new Error(
                `ambiguous_topic_key: Topic key '${normalizedTopicKey}' exists in ${distinctScopes.length} scopes; specify 'id' instead`,
              );
            }
            anchor = findInScope.get(distinctScopes[0].scope_key, normalizedTopicKey!) as DeprecatedRow | undefined;
          }
        }
      }

      if (!anchor) {
        throw new Error('target_not_found: Chain anchor could not be resolved');
      }

      const chainScopeKey = anchor.scope_key;
      const getByIdInScope = db.prepare(`
        SELECT m.*, wam.archive_id
        FROM memories m
        LEFT JOIN workflow_archive_memories wam ON wam.memory_id = m.id
        WHERE m.id = ? AND m.scope_key = ?;
      `);
      const getPredecessorInScope = db.prepare(`
        SELECT m.*, wam.archive_id
        FROM memories m
        LEFT JOIN workflow_archive_memories wam ON wam.memory_id = m.id
        WHERE m.superseded_by = ? AND m.scope_key = ?
        ORDER BY m.id ASC
        LIMIT 1;
      `);

      const visited = new Set<number>([anchor.id]);
      let cycleDetected = false;

      // Walk backward to v1
      const backward: DeprecatedRow[] = [];
      let curr: DeprecatedRow = anchor;
      while (true) {
        const pred = getPredecessorInScope.get(curr.id, chainScopeKey) as DeprecatedRow | undefined;
        if (!pred) break;
        if (visited.has(pred.id)) {
          cycleDetected = true;
          break;
        }
        visited.add(pred.id);
        backward.push(pred);
        curr = pred;
      }
      backward.reverse();

      // Walk forward to vN
      const forward: DeprecatedRow[] = [];
      curr = anchor;
      while (curr.superseded_by !== null) {
        const nextId = curr.superseded_by;
        if (visited.has(nextId)) {
          cycleDetected = true;
          break;
        }
        const nextRow = getByIdInScope.get(nextId, chainScopeKey) as DeprecatedRow | undefined;
        if (!nextRow) break;
        visited.add(nextRow.id);
        forward.push(nextRow);
        curr = nextRow;
      }

      const fullRows = [...backward, anchor, ...forward];
      const chainFingerprint = createHash('sha256')
        .update(
          fullRows
            .map((r) => `${r.id}:${r.superseded_at ?? ''}:${r.superseded_by ?? ''}:${r.deleted_at ?? ''}:${r.archive_id ?? ''}`)
            .join('|'),
          'utf8',
        )
        .digest('hex')
        .slice(0, 16);

      if (cursorData) {
        if (cursorData.anchor_id !== anchor.id) {
          throw new Error('cursor_expired: Chain anchor changed since cursor was created');
        }
        if (cursorData.dataset_fingerprint !== chainFingerprint) {
          throw new Error('cursor_expired: Deprecation chain modified since cursor was created; restart chain lookup');
        }
      }

      const fullEntries: DeprecatedChainEntry[] = fullRows.map((row, idx) => {
        const status: DeprecatedChainStatus =
          row.superseded_at !== null
            ? 'deprecated'
            : row.deleted_at !== null
              ? 'deleted'
              : 'active';

        return {
          version: idx + 1,
          id: row.id,
          title: truncateCodePoints(row.title, 120).text,
          type: row.type,
          topic_key: row.topic_key,
          status,
          archive_id: row.archive_id ?? null,
          created_at: row.created_at,
          superseded_at: row.superseded_at,
          superseded_by: row.superseded_by,
        };
      });

      const offset = cursorData ? cursorData.offset : 0;
      if (offset >= fullEntries.length) {
        throw new Error('cursor_invalid: Cursor offset exceeds chain length');
      }

      const warnings = cycleDetected
        ? ['cycle_detected: Superseded chain contains a cycle; traversal stopped safely']
        : undefined;
      const scopeObj = makeScopeEnvelope(options.scope, explicitGlobal);

      const checkBudget = (env: DeprecatedChainEnvelope): boolean => {
        if (options.isWithinBudget) return options.isWithinBudget(env);
        return measureSerializedToolResult(env, {
          domain: 'deprecated_memory',
          action: 'chain',
          anchor_id: env.anchor_id,
          total_versions: env.total_versions,
          count: env.count,
          chain: env.chain,
          has_more: env.has_more,
          next_cursor: env.next_cursor,
          ...(env.warnings?.length ? { warnings: env.warnings } : {}),
        }) <= MAX_TOOL_RESULT_BYTES;
      };

      const admitted: DeprecatedChainEntry[] = [];
      let nextOffset = offset;

      for (let i = offset; i < fullEntries.length; i++) {
        let entry = fullEntries[i];

        const makeTrialEnv = (cand: DeprecatedChainEntry): DeprecatedChainEnvelope => {
          const trialChain = [...admitted, cand];
          const trialNextOffset = offset + trialChain.length;
          const trialHasMore = trialNextOffset < fullEntries.length;
          const trialCursor = trialHasMore
            ? encodeDeprecatedCursor({
                op: 'deprecated_chain',
                scope_key: expectedScopeKey,
                explicit_global: explicitGlobal,
                anchor_id: anchor!.id,
                anchor_by: anchorBy,
                topic_key: normalizedTopicKey,
                offset: trialNextOffset,
                dataset_fingerprint: chainFingerprint,
              })
            : null;
          return {
            domain: 'deprecated_memory',
            action: 'chain',
            anchor_id: anchor!.id,
            total_versions: fullEntries.length,
            chain: trialChain,
            count: trialChain.length,
            scope: scopeObj,
            has_more: trialHasMore,
            next_cursor: trialCursor,
            ...(warnings ? { warnings } : {}),
          };
        };

        if (!checkBudget(makeTrialEnv(entry))) {
          if (admitted.length > 0) {
            break;
          }
          entry = { ...entry, title: truncateCodePoints(fullRows[i].title, 40).text };
        }

        admitted.push(entry);
        nextOffset = offset + admitted.length;
      }

      const hasMore = nextOffset < fullEntries.length;
      const nextCursor = hasMore
        ? encodeDeprecatedCursor({
            op: 'deprecated_chain',
            scope_key: expectedScopeKey,
            explicit_global: explicitGlobal,
            anchor_id: anchor.id,
            anchor_by: anchorBy,
            topic_key: normalizedTopicKey,
            offset: nextOffset,
            dataset_fingerprint: chainFingerprint,
          })
        : null;

      db.exec('COMMIT;');
      return {
        domain: 'deprecated_memory',
        action: 'chain',
        anchor_id: anchor.id,
        total_versions: fullEntries.length,
        chain: admitted,
        count: admitted.length,
        scope: scopeObj,
        has_more: hasMore,
        next_cursor: nextCursor,
        ...(warnings ? { warnings } : {}),
      };
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
  });
}
