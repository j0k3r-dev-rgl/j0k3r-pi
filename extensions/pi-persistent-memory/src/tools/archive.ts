import type { AgentToolResult } from '@earendil-works/pi-coding-agent';
import type { OperationContext } from './types.ts';
import {
  formatErrorResult,
  formatSuccessResult,
  MAX_TOOL_RESULT_BYTES,
  measureSerializedToolResult,
} from './result-helper.ts';
import {
  getWorkflowArchiveDetail,
  listWorkflowArchives,
  reindexWorkflowArchives,
  saveAndIndexWorkflowArchive,
  searchWorkflowArchives,
} from '../archive/service.ts';
import {
  isNonEmptyText,
  validatePromptClaimOptions,
  verifyGitCommit,
} from '../archive/source.ts';
import type {
  ArchiveGetResult,
  ArchiveListEnvelope,
  ArchiveSearchEnvelope,
  ArchiveSearchMode,
  WorkflowType,
} from '../archive/types.ts';

const ALLOWED_ARCHIVE_KEYS = new Set<string>([
  'action',
  'change_dir',
  'markdown_content',
  'workflow_type',
  'summary',
  'commit',
  'slug',
  'started_at',
  'finished_at',
  'prompt_scope',
  'session_ids',
  'query',
  'mode',
  'id',
  'limit',
  'cursor',
  'global',
]);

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

function buildSearchDetails(env: ArchiveSearchEnvelope): Record<string, any> {
  return {
    action: 'search',
    requested_mode: env.requested_mode,
    actual_mode: env.actual_mode,
    mode: env.actual_mode,
    count: env.results.length,
    results: env.results.map((r) => ({
      id: r.id,
      archive_id: r.archive_id,
      workflow_type: r.workflow_type,
      slug: r.slug,
      commit_sha: r.commit_sha,
      started_at: r.started_at,
      finished_at: r.finished_at,
      indexing_status: r.indexing_status,
      score: r.score,
    })),
    has_more: env.has_more,
    next_cursor: env.next_cursor,
    warnings: env.warnings,
  };
}

function buildListDetails(
  env: ArchiveListEnvelope,
  workflowTypeFilter?: WorkflowType,
): Record<string, any> {
  return {
    action: 'list',
    count: env.items.length,
    items: env.items.map((item) => ({
      id: item.id,
      archive_id: item.archive_id,
      workflow_type: item.workflow_type,
      slug: item.slug,
      commit_sha: item.commit_sha,
      started_at: item.started_at,
      finished_at: item.finished_at,
      indexing_status: item.indexing_status,
      artifact_count: item.artifact_count,
    })),
    ...(workflowTypeFilter ? { workflow_type: workflowTypeFilter } : {}),
    has_more: env.has_more,
    next_cursor: env.next_cursor,
  };
}

function buildGetDetails(res: ArchiveGetResult): Record<string, any> {
  return {
    action: 'get',
    id: res.id,
    archive_id: res.archive_id,
    workflow_type: res.workflow_type,
    slug: res.slug,
    commit_sha: res.commit_sha,
    summary: res.summary,
    started_at: res.started_at,
    finished_at: res.finished_at,
    indexing_status: res.indexing_status,
    linked_memory_ids: res.linked_memory_ids,
    linked_prompt_ids: res.linked_prompt_ids,
    artifacts_manifest: res.artifacts_manifest,
    artifacts_markdown: res.artifacts_markdown,
    offset: res.offset,
    page_bytes: res.page_bytes,
    total_bytes: res.total_bytes,
    has_more: res.has_more,
    next_cursor: res.next_cursor,
  };
}

export async function executeArchiveTool(
  args: any,
  opCtx: OperationContext,
): Promise<AgentToolResult> {
  try {
    opCtx.assertActive();

    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return formatErrorResult('invalid_parameter: Arguments must be an object');
    }

    const extraKeys = Object.keys(args).filter((k) => !ALLOWED_ARCHIVE_KEYS.has(k));
    if (extraKeys.length > 0) {
      return formatErrorResult(`invalid_parameter: Unexpected parameter(s): ${extraKeys.join(', ')}`);
    }

    const action = args.action;

    if (action === 'save') {
      const forbiddenErr = checkForbiddenFields(args, 'save', [
        'workflow_type',
        'query',
        'mode',
        'id',
        'limit',
        'cursor',
      ]);
      if (forbiddenErr) return formatErrorResult(forbiddenErr);

      if (args.global !== undefined) {
        if (args.global === true || typeof args.global !== 'boolean') {
          return formatErrorResult("invalid_parameter: 'global' is forbidden for action 'save'");
        }
      }

      const hasChangeDir = args.change_dir !== undefined;
      const hasMarkdown = args.markdown_content !== undefined;
      if (hasChangeDir && hasMarkdown) {
        return formatErrorResult("invalid_parameter: 'change_dir' and 'markdown_content' are mutually exclusive");
      }
      if (!hasChangeDir && !hasMarkdown) {
        return formatErrorResult("invalid_parameter: Either 'change_dir' (planned) or 'markdown_content' (direct) is required for action 'save'");
      }

      if (!isNonEmptyText(args.summary)) {
        return formatErrorResult("invalid_parameter: 'summary' is required and must be a non-empty string for action 'save'");
      }

      const claimOptions = validatePromptClaimOptions(args.prompt_scope, args.session_ids);
      const promptSessionId =
        opCtx.isChild && isNonEmptyText(opCtx.invokingParentSessionId)
          ? opCtx.invokingParentSessionId
          : opCtx.sessionId;

      const cwd = opCtx.cwd ?? process.cwd();
      const canonicalCommitSha = verifyGitCommit(args.commit, cwd);

      const res = await saveAndIndexWorkflowArchive(
        opCtx.dbPath,
        opCtx.scope,
        opCtx.sessionId,
        {
          changeDir: args.change_dir,
          markdownContent: args.markdown_content,
          summary: args.summary,
          commitSha: canonicalCommitSha,
          slug: args.slug,
          startedAt: args.started_at,
          finishedAt: args.finished_at,
          promptScope: claimOptions.promptScope,
          sessionIds: claimOptions.sessionIds,
          promptSessionId,
          cwd,
        },
        {
          client: opCtx.client,
          signal: opCtx.signal,
          assertActive: opCtx.assertActive,
        },
      );

      if (res.error?.category === 'cancelled') {
        return formatErrorResult(
          'cancelled: Embedding generation was cancelled; committed archive remains pending.',
          {
            action: 'save',
            id: res.archive.id,
            archive_id: res.archive.id,
            workflow_type: res.archive.workflow_type,
            slug: res.archive.slug,
            commit_sha: res.archive.commit_sha,
            committed: true,
            indexed: false,
            indexing_status: 'pending',
            pending_reason: res.pending_reason,
            category: 'cancelled',
          },
        );
      }

      const savePayload: Record<string, any> = {
        domain: 'workflow_archive',
        action: 'save',
        id: res.archive.id,
        archive_id: res.archive.id,
        workflow_type: res.archive.workflow_type,
        slug: res.archive.slug,
        commit_sha: res.archive.commit_sha,
        started_at: res.archive.started_at,
        finished_at: res.archive.finished_at,
        artifact_count: res.artifact_count,
        linked_memory_ids: res.linked_memory_ids,
        linked_prompt_ids: res.linked_prompt_ids,
        committed: true,
        indexed: res.indexed,
        indexing_status: res.archive.indexing_status,
        ...(res.pending_reason ? { pending_reason: res.pending_reason } : {}),
        ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
      };

      const saveDetails: Record<string, any> = {
        action: 'save',
        id: res.archive.id,
        archive_id: res.archive.id,
        workflow_type: res.archive.workflow_type,
        slug: res.archive.slug,
        commit_sha: res.archive.commit_sha,
        started_at: res.archive.started_at,
        finished_at: res.archive.finished_at,
        artifact_count: res.artifact_count,
        linked_memory_ids: res.linked_memory_ids,
        linked_prompt_ids: res.linked_prompt_ids,
        committed: true,
        indexed: res.indexed,
        indexing_status: res.archive.indexing_status,
        ...(res.pending_reason ? { pending_reason: res.pending_reason } : {}),
        ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
      };

      return formatSuccessResult(savePayload, saveDetails);
    }

    if (action === 'search') {
      const forbiddenErr = checkForbiddenFields(args, 'search', [
        'change_dir',
        'markdown_content',
        'workflow_type',
        'summary',
        'commit',
        'slug',
        'started_at',
        'finished_at',
        'prompt_scope',
        'session_ids',
        'id',
      ]);
      if (forbiddenErr) return formatErrorResult(forbiddenErr);

      if (!isNonEmptyText(args.query)) {
        return formatErrorResult("invalid_parameter: 'query' is required and must be a non-empty string for action 'search'");
      }

      const mode: ArchiveSearchMode = args.mode ?? 'hybrid';
      if (mode !== 'hybrid' && mode !== 'semantic' && mode !== 'fts5') {
        return formatErrorResult(`invalid_parameter: Invalid search mode '${String(args.mode)}'`);
      }

      const limit = validateOptionalLimit(args.limit);
      const cursor = validateOptionalCursor(args.cursor);
      const explicitGlobal = validateOptionalBoolean(args.global, 'global') ?? false;

      const env = await searchWorkflowArchives(
        opCtx.dbPath,
        {
          query: args.query,
          mode,
          scope: opCtx.scope,
          explicitGlobal,
          limit,
          cursor,
          isWithinBudget: (candidateEnv) =>
            measureSerializedToolResult(candidateEnv, buildSearchDetails(candidateEnv)) <= MAX_TOOL_RESULT_BYTES,
        },
        {
          client: opCtx.client,
          signal: opCtx.signal,
          assertActive: opCtx.assertActive,
        },
      );

      return formatSuccessResult(env, buildSearchDetails(env));
    }

    if (action === 'get') {
      const forbiddenErr = checkForbiddenFields(args, 'get', [
        'change_dir',
        'markdown_content',
        'workflow_type',
        'summary',
        'commit',
        'slug',
        'started_at',
        'finished_at',
        'prompt_scope',
        'session_ids',
        'query',
        'mode',
        'limit',
      ]);
      if (forbiddenErr) return formatErrorResult(forbiddenErr);

      if (typeof args.id !== 'number' || !Number.isSafeInteger(args.id) || args.id <= 0) {
        return formatErrorResult("invalid_parameter: 'id' must be a positive integer for action 'get'");
      }

      const cursor = validateOptionalCursor(args.cursor);
      const explicitGlobal = validateOptionalBoolean(args.global, 'global') ?? false;

      const detail = getWorkflowArchiveDetail(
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

    if (action === 'list') {
      const forbiddenErr = checkForbiddenFields(args, 'list', [
        'change_dir',
        'markdown_content',
        'summary',
        'started_at',
        'finished_at',
        'prompt_scope',
        'session_ids',
        'query',
        'mode',
        'id',
      ]);
      if (forbiddenErr) return formatErrorResult(forbiddenErr);

      if (args.workflow_type !== undefined && args.workflow_type !== 'planned' && args.workflow_type !== 'direct') {
        return formatErrorResult("invalid_parameter: 'workflow_type' must be 'planned' or 'direct'");
      }

      const workflowType = args.workflow_type as WorkflowType | undefined;
      const limit = validateOptionalLimit(args.limit);
      const cursor = validateOptionalCursor(args.cursor);
      const explicitGlobal = validateOptionalBoolean(args.global, 'global') ?? false;

      const env = listWorkflowArchives(
        opCtx.dbPath,
        {
          scope: opCtx.scope,
          explicitGlobal,
          slug: args.slug,
          commit: args.commit,
          workflowType,
          limit,
          cursor,
          isWithinBudget: (candidateEnv) =>
            measureSerializedToolResult(candidateEnv, buildListDetails(candidateEnv, workflowType)) <= MAX_TOOL_RESULT_BYTES,
        },
        { assertActive: opCtx.assertActive },
      );

      return formatSuccessResult(env, buildListDetails(env, workflowType));
    }

    if (action === 'reindex') {
      const forbiddenErr = checkForbiddenFields(args, 'reindex', [
        'change_dir',
        'markdown_content',
        'workflow_type',
        'summary',
        'commit',
        'slug',
        'started_at',
        'finished_at',
        'prompt_scope',
        'session_ids',
        'query',
        'mode',
        'limit',
      ]);
      if (forbiddenErr) return formatErrorResult(forbiddenErr);

      if (args.id !== undefined) {
        if (typeof args.id !== 'number' || !Number.isSafeInteger(args.id) || args.id <= 0) {
          return formatErrorResult("invalid_parameter: 'id' must be a positive integer for action 'reindex'");
        }
        if (args.cursor !== undefined) {
          return formatErrorResult('cursor_not_supported_for_id: Cursor is not supported for specific ID reindex');
        }
      }

      const cursor = validateOptionalCursor(args.cursor);
      const explicitGlobal = validateOptionalBoolean(args.global, 'global') ?? false;

      const res = await reindexWorkflowArchives(
        opCtx.dbPath,
        {
          scopeKey: opCtx.scopeKey,
          id: args.id,
          global: explicitGlobal,
          cursor,
        },
        {
          client: opCtx.client,
          signal: opCtx.signal,
          assertActive: opCtx.assertActive,
        },
      );

      return formatSuccessResult(res, {
        action: 'reindex',
        ...(args.id !== undefined ? { id: args.id, archive_id: args.id } : {}),
        processed: res.processed,
        succeeded: res.succeeded,
        failed: res.failed,
        stale: res.stale,
        remaining: res.remaining,
        has_more: res.has_more,
        next_cursor: res.next_cursor,
      });
    }

    return formatErrorResult(
      `invalid_action: Unknown action '${String(action)}' (expected 'save', 'search', 'get', 'list', or 'reindex')`,
    );
  } catch (err: any) {
    return formatErrorResult(err?.message ?? String(err));
  }
}
