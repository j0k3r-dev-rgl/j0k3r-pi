import type { AgentToolResult } from '@earendil-works/pi-coding-agent';
import type { OperationContext } from './types.ts';
import {
  formatErrorResult,
  formatSuccessResult,
  MAX_TOOL_RESULT_BYTES,
  measureSerializedToolResult,
} from './result-helper.ts';
import {
  getDeprecatedMemoryChain,
  getDeprecatedMemoryDetail,
  listDeprecatedMemories,
  searchDeprecatedMemories,
} from '../deprecated/service.ts';
import type {
  DeprecatedChainEnvelope,
  DeprecatedGetResult,
  DeprecatedListEnvelope,
  DeprecatedSearchEnvelope,
} from '../deprecated/types.ts';

const ALLOWED_DEPRECATED_KEYS = new Set<string>([
  'action',
  'query',
  'id',
  'topic_key',
  'limit',
  'cursor',
  'global',
]);

function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function checkForbiddenFields(
  args: Record<string, any>,
  action: string,
  forbidden: string[],
): string | null {
  const present = forbidden.filter((key) => args[key] !== undefined);
  if (present.length > 0) {
    return `invalid_parameter: Parameter(s) [${present.join(', ')}] are forbidden for action '${action}'`;
  }
  return null;
}

function validateOptionalBoolean(val: unknown, name: string): boolean | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'boolean') {
    throw new Error(`invalid_parameter: '${name}' must be a boolean`);
  }
  return val;
}

function validateOptionalCursor(val: unknown): string | undefined {
  if (val === undefined) return undefined;
  if (!isNonEmptyText(val)) {
    throw new Error("invalid_parameter: 'cursor' must be a non-empty string");
  }
  return val;
}

function validateOptionalLimit(val: unknown): number | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1 || val > 20) {
    throw new Error("invalid_parameter: 'limit' must be an integer between 1 and 20");
  }
  return val;
}

function validateOptionalTopicKey(val: unknown): string | undefined {
  if (val === undefined) return undefined;
  if (!isNonEmptyText(val)) {
    throw new Error("invalid_parameter: 'topic_key' must be a non-empty string");
  }
  return val.trim();
}

function buildListDetails(env: DeprecatedListEnvelope): Record<string, any> {
  return {
    domain: 'deprecated_memory',
    action: 'list',
    count: env.count,
    items: env.items.map((item) => ({
      id: item.id,
      title: item.title,
      type: item.type,
      topic_key: item.topic_key,
      superseded_at: item.superseded_at,
      superseded_by: item.superseded_by,
      archive_id: item.archive_id,
    })),
    has_more: env.has_more,
    next_cursor: env.next_cursor,
  };
}

function buildSearchDetails(env: DeprecatedSearchEnvelope): Record<string, any> {
  return {
    domain: 'deprecated_memory',
    action: 'search',
    count: env.count,
    results: env.results.map((item) => ({
      id: item.id,
      title: item.title,
      type: item.type,
      topic_key: item.topic_key,
      score: item.score,
      superseded_at: item.superseded_at,
      superseded_by: item.superseded_by,
      archive_id: item.archive_id,
    })),
    has_more: env.has_more,
    next_cursor: env.next_cursor,
  };
}

function buildGetDetails(res: DeprecatedGetResult): Record<string, any> {
  return {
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
  };
}

function buildChainDetails(env: DeprecatedChainEnvelope): Record<string, any> {
  return {
    domain: 'deprecated_memory',
    action: 'chain',
    anchor_id: env.anchor_id,
    total_versions: env.total_versions,
    count: env.count,
    chain: env.chain,
    has_more: env.has_more,
    next_cursor: env.next_cursor,
    ...(env.warnings?.length ? { warnings: env.warnings } : {}),
  };
}

export async function executeDeprecatedTool(
  args: any,
  opCtx: OperationContext,
): Promise<AgentToolResult> {
  try {
    opCtx.assertActive();

    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return formatErrorResult('invalid_parameter: Arguments must be an object');
    }

    const extraKeys = Object.keys(args).filter((k) => !ALLOWED_DEPRECATED_KEYS.has(k));
    if (extraKeys.length > 0) {
      return formatErrorResult(`invalid_parameter: Unexpected parameter(s): ${extraKeys.join(', ')}`);
    }

    const action = args.action;

    if (action === 'list') {
      const forbiddenErr = checkForbiddenFields(args, 'list', ['query', 'id']);
      if (forbiddenErr) return formatErrorResult(forbiddenErr);

      const topicKey = validateOptionalTopicKey(args.topic_key);
      const limit = validateOptionalLimit(args.limit);
      const cursor = validateOptionalCursor(args.cursor);
      const explicitGlobal = validateOptionalBoolean(args.global, 'global') ?? false;

      const env = listDeprecatedMemories(
        opCtx.dbPath,
        {
          scope: opCtx.scope,
          explicitGlobal,
          topicKey,
          limit,
          cursor,
          isWithinBudget: (candidateEnv) =>
            measureSerializedToolResult(candidateEnv, buildListDetails(candidateEnv)) <= MAX_TOOL_RESULT_BYTES,
        },
        { assertActive: opCtx.assertActive },
      );

      return formatSuccessResult(env, buildListDetails(env));
    }

    if (action === 'search') {
      const forbiddenErr = checkForbiddenFields(args, 'search', ['id']);
      if (forbiddenErr) return formatErrorResult(forbiddenErr);

      if (!isNonEmptyText(args.query)) {
        return formatErrorResult("invalid_parameter: 'query' is required and must be a non-empty string for action 'search'");
      }

      const topicKey = validateOptionalTopicKey(args.topic_key);
      const limit = validateOptionalLimit(args.limit);
      const cursor = validateOptionalCursor(args.cursor);
      const explicitGlobal = validateOptionalBoolean(args.global, 'global') ?? false;

      const env = searchDeprecatedMemories(
        opCtx.dbPath,
        {
          query: args.query,
          scope: opCtx.scope,
          explicitGlobal,
          topicKey,
          limit,
          cursor,
          isWithinBudget: (candidateEnv) =>
            measureSerializedToolResult(candidateEnv, buildSearchDetails(candidateEnv)) <= MAX_TOOL_RESULT_BYTES,
        },
        { assertActive: opCtx.assertActive },
      );

      return formatSuccessResult(env, buildSearchDetails(env));
    }

    if (action === 'get') {
      const forbiddenErr = checkForbiddenFields(args, 'get', ['query', 'topic_key', 'limit']);
      if (forbiddenErr) return formatErrorResult(forbiddenErr);

      if (typeof args.id !== 'number' || !Number.isSafeInteger(args.id) || args.id <= 0) {
        return formatErrorResult("invalid_parameter: 'id' must be a positive integer for action 'get'");
      }

      const cursor = validateOptionalCursor(args.cursor);
      const explicitGlobal = validateOptionalBoolean(args.global, 'global') ?? false;

      const detail = getDeprecatedMemoryDetail(
        opCtx.dbPath,
        {
          id: args.id,
          scope: opCtx.scope,
          explicitGlobal,
          cursor,
          isWithinBudget: (candidateRes) =>
            measureSerializedToolResult(candidateRes, buildGetDetails(candidateRes)) <= MAX_TOOL_RESULT_BYTES,
        },
        { assertActive: opCtx.assertActive },
      );

      return formatSuccessResult(detail, buildGetDetails(detail));
    }

    if (action === 'chain') {
      const forbiddenErr = checkForbiddenFields(args, 'chain', ['query', 'limit']);
      if (forbiddenErr) return formatErrorResult(forbiddenErr);

      const hasId = args.id !== undefined;
      const hasTopicKey = args.topic_key !== undefined;
      if ((hasId && hasTopicKey) || (!hasId && !hasTopicKey)) {
        return formatErrorResult("invalid_parameter: Action 'chain' requires exactly one of 'id' or 'topic_key'");
      }

      let id: number | undefined;
      let topicKey: string | undefined;
      if (hasId) {
        if (typeof args.id !== 'number' || !Number.isSafeInteger(args.id) || args.id <= 0) {
          return formatErrorResult("invalid_parameter: 'id' must be a positive integer for action 'chain'");
        }
        id = args.id;
      } else {
        topicKey = validateOptionalTopicKey(args.topic_key);
      }

      const cursor = validateOptionalCursor(args.cursor);
      const explicitGlobal = validateOptionalBoolean(args.global, 'global') ?? false;

      const env = getDeprecatedMemoryChain(
        opCtx.dbPath,
        {
          id,
          topicKey,
          scope: opCtx.scope,
          explicitGlobal,
          cursor,
          isWithinBudget: (candidateEnv) =>
            measureSerializedToolResult(candidateEnv, buildChainDetails(candidateEnv)) <= MAX_TOOL_RESULT_BYTES,
        },
        { assertActive: opCtx.assertActive },
      );

      return formatSuccessResult(env, buildChainDetails(env));
    }

    return formatErrorResult(
      `invalid_action: Unknown action '${String(action)}' (expected 'search', 'list', 'get', or 'chain')`,
    );
  } catch (err: any) {
    return formatErrorResult(err?.message ?? String(err));
  }
}
