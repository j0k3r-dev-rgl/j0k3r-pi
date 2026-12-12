import { resolve, join } from 'node:path';
import { recordWorkflow } from '../core/flow-check.ts';
import { diagnosticPage } from './diagnostic.ts';

const text = { type: 'string', minLength: 1, maxLength: 4096 };
const actionSchema = {
  authorize: { required: ['author', 'reference', 'plan_sha256'], optional: ['session_ids'] },
  baseline: { required: [], optional: ['label', 'session_ids'] },
  candidate: { required: ['executors', 'files'], optional: ['session_ids'] },
  verify: { required: ['executor'], optional: ['session_ids'] },
  archive: { required: ['author', 'reference', 'commit', 'archive_id'], optional: [] },
};

const WORKFLOW_NAMESPACE = {
  name: 'workflow',
  aliases: ['openspec', 'planned-workflow'] as const,
  description: 'Planned Workflow gates, continuity snapshots, Surface Check, receipts, and verified archive cleanup.',
};

export function createWorkflowRecordTool(withMutationQueue) {
  return {
    name: 'workflow_record',
    label: 'Workflow Record',
    exposure: 'deferred',
    namespace: WORKFLOW_NAMESPACE,
    description: 'Orchestrator-only Planned Workflow receipt and archive operations: record already granted apply consent (authorize), capture metadata-only Surface Check baselines in flow.json (baseline), capture the complete candidate (candidate), record independent verification (verify), or delete a verified change directory after memory_archive persistence with explicit archive approval, verified Git commit, and archive_id (archive). Never creates consent, implements code, runs tests, or delegates. Use workflow_check before/after the applicable boundary.',
    promptSnippet: 'Record approved workflow authorization, baseline, candidate, independent verification, or commit/archive_id-gated archive cleanup without shell commands',
    promptGuidelines: [
      'Use workflow_record only as the orchestrator after announcing the flow.json or archive write; workers must use workflow_check, not workflow_record.',
      'For workflow_record authorize, supply explicit existing user consent and the plan_sha256 returned by workflow_check; never infer consent from READY or PASS.',
      'For workflow_record baseline, capture a metadata-only pre-apply baseline in flow.json before delegating implementation; then use workflow_check phase="surface".',
      'For workflow_record candidate, include every baseline-relative deliverable (from workflow_check phase="surface") and all actual implementation session IDs. For verify use the actual independent verifier session ID.',
      'For workflow_record archive, first persist the change via memory_archive(action="save") to obtain archive_id, then require explicit user archive approval (author and reference), a verified Git commit SHA (commit), and positive integer archive_id; executes deliver + continuity + symlink + Git commit checks and permanently deletes openspec/changes/<slug> on disk.',
    ],
    executionMode: 'sequential',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    parameters: {
      type: 'object', additionalProperties: false, required: ['change_dir', 'action'],
      properties: {
        change_dir: { ...text, description: 'Assigned change directory, absolute or workspace-relative.' },
        action: { type: 'string', enum: ['authorize', 'baseline', 'candidate', 'verify', 'archive'], description: 'Workflow receipt or archive cleanup action to execute.' },
        author: { ...text, description: 'authorize / archive: user who explicitly approved implementation or archive.' },
        reference: { ...text, description: 'authorize / archive: actual approval message/time reference.' },
        plan_sha256: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'authorize: digest of the actual reviewed plan from workflow_check.' },
        label: { type: 'string', minLength: 1, maxLength: 256, description: 'baseline: optional human-readable label for this baseline entry.' },
        commit: { type: 'string', pattern: '^[0-9a-fA-F]{7,40}$', description: 'archive: verified Git commit SHA (7-40 hex characters) in the plan root repository.' },
        archive_id: { type: 'integer', minimum: 1, description: 'archive: positive integer workflow archive ID returned by memory_archive(action="save").' },
        executors: { type: 'array', minItems: 1, maxItems: 1000, items: text, description: 'candidate: actual implementation nested-session IDs, including every Parallel Unit.' },
        files: { type: 'array', minItems: 1, maxItems: 10000, items: text, description: 'candidate: complete absolute deliverable paths from the Surface Check, including deletions.' },
        executor: { ...text, description: 'verify: actual independent verification nested-session ID.' },
        session_ids: { type: 'array', minItems: 1, maxItems: 1000, items: text, description: 'authorize/baseline/candidate/verify: optional prior orchestrator session IDs (e.g. from supervisor rotation) to merge into flow.json.sessions alongside the current session.' },
        diagnostic_offset: { type: 'integer', minimum: 0, description: 'Continue a failed operation diagnostic using next_offset; keep inputs and artifacts unchanged. Never retry successful writes for pagination.' },
      },
    },
    async execute(_id, params, signal, _onUpdate, ctx) {
      signal?.throwIfAborted();
      const spec = Object.hasOwn(actionSchema, params?.action) ? actionSchema[params.action] : undefined;
      if (!spec || typeof params.change_dir !== 'string' || !params.change_dir.trim() || params.change_dir.includes('\0') ||
          Object.keys(params).some((key) => !['change_dir', 'action', 'diagnostic_offset', ...spec.required, ...spec.optional].includes(key)) ||
          spec.required.some((key) => params[key] === undefined)) throw new Error('Invalid workflow_record action fields');
      const presentFields = [...spec.required, ...spec.optional.filter((key) => params[key] !== undefined)];
      for (const key of ['change_dir', ...presentFields]) {
        if (key === 'archive_id') {
          if (typeof params.archive_id !== 'number' || !Number.isSafeInteger(params.archive_id) || params.archive_id < 1) {
            throw new Error('Invalid workflow_record archive_id');
          }
          continue;
        }
        const values = Array.isArray(params[key]) ? params[key] : [params[key]];
        const maxLen = key === 'label' ? 256 : 4096;
        if (!values.length || values.some((value) => typeof value !== 'string' || !value.trim() || value.length > maxLen || value.includes('\0'))) throw new Error(`Invalid workflow_record ${key}`);
      }
      if ((params.session_ids !== undefined && (!Array.isArray(params.session_ids) || !params.session_ids.length || params.session_ids.length > 1000)) ||
          (params.action === 'candidate' && (!Array.isArray(params.executors) || !Array.isArray(params.files) || params.executors.length > 1000 || params.files.length > 10000)) ||
          (params.action === 'authorize' && (typeof params.plan_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(params.plan_sha256))) ||
          (params.action === 'archive' && (typeof params.commit !== 'string' || !/^[0-9a-fA-F]{7,40}$/.test(params.commit)))) {
        throw new Error('Invalid workflow_record candidate arrays, session_ids, plan digest, or archive commit');
      }
      if (!params.change_dir.replace(/^@/, '').trim()) throw new Error('Invalid workflow_record change_dir');
      if (params.diagnostic_offset !== undefined && (!Number.isSafeInteger(params.diagnostic_offset) || params.diagnostic_offset < 0)) throw new Error('Invalid workflow_record diagnostic_offset');
      const change_dir = resolve(ctx.cwd, params.change_dir.replace(/^@/, ''));
      const current_session_id = typeof ctx?.sessionManager?.getSessionId === 'function' ? ctx.sessionManager.getSessionId() : undefined;
      signal?.throwIfAborted();
      return withMutationQueue(join(change_dir, 'flow.json'), async () => {
        signal?.throwIfAborted();
        try {
          const validation = recordWorkflow(change_dir, params.action, { ...params, current_session_id });
          const next_action = {
            authorize: 'Run workflow_check phase apply; capture the Surface Check baseline via workflow_record action="baseline" before delegating implementation.',
            baseline: 'Delegate authorized implementation; after apply completes, run workflow_check phase="surface" against this baseline.',
            candidate: 'Run workflow_check phase verify, then delegate independent verification.',
            verify: 'Run workflow_check phase deliver; after explicit user archive approval, persist via memory_archive(action="save") and then clean up via workflow_record action="archive" with commit and archive_id.',
            archive: 'Report the archived memory ID, verified commit SHA, and change directory deletion to the user. No further workflow mutation.',
          }[params.action];
          let body;
          if (params.action === 'baseline') {
            const labelPart = validation.baseline_label ? ` (${validation.baseline_label})` : '';
            body = `workflow_record: PASS baseline\nBaseline ID: ${validation.baseline_id}${labelPart}\nFiles Captured: ${validation.file_count}\nBaseline SHA-256: ${validation.baseline_sha256}\nReceipt: ${join(change_dir, 'flow.json')}\nNext permitted action: ${next_action}`;
          } else if (params.action === 'archive') {
            body = `workflow_record: PASS archive\nSlug: ${validation.slug}\nSource: ${validation.source}\nDeleted: ${validation.deleted}\nArchive ID: ${validation.archive_id}\nCommit SHA: ${validation.commit_sha}\nArchived Files: ${validation.archived_files}\nNext permitted action: ${next_action}`;
          } else {
            body = `workflow_record: PASS ${params.action}\nReceipt: ${join(change_dir, 'flow.json')}\nNext permitted action: ${next_action}`;
          }
          return {
            content: [{ type: 'text', text: body }],
            details: { status: 'PASS', action: params.action, change_dir, ...validation, next_action },
            isError: false,
          };
        } catch (error) {
          signal?.throwIfAborted();
          const offset = params.diagnostic_offset ?? 0;
          const page = diagnosticPage(`workflow_record: BLOCKED ${error instanceof Error ? error.message : String(error)}`, offset);
          return {
            content: [{ type: 'text', text: `${page.text}\nDiagnostic range ${offset}-${page.end} of ${page.total}.${page.next === undefined ? '' : ` More diagnostic: repeat the failed operation with unchanged inputs/artifacts and diagnostic_offset: ${page.next}.`}\nNext permitted action: Stop dependent work and resolve the blocker within existing authority.` }],
            details: { status: 'BLOCKED', action: params.action, change_dir, diagnostic_offset: offset, diagnostic_end: page.end, diagnostic_total: page.total, next_offset: page.next },
            isError: true,
          };
        }
      });
    },
  };
}
