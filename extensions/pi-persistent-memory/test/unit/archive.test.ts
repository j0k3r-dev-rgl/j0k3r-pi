import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Compile } from 'typebox/compile';
import { withDatabase } from '../../src/storage/db.ts';
import { initSchema } from '../../src/storage/schema.ts';
import { activateSession } from '../../src/storage/session-store.ts';
import { createMemory, softDeleteMemory } from '../../src/storage/memory-store.ts';
import { createUserMessage } from '../../src/storage/history-store.ts';
import { encodeScope, resolveScope, resolveHistoryProjectKey } from '../../src/identity.ts';
import type { Scope } from '../../src/types.ts';
import { createMemoryTools, TOOL_NAMES } from '../../src/tools/index.ts';
import type { OperationContext } from '../../src/tools/types.ts';
import { MAX_TOOL_RESULT_BYTES } from '../../src/tools/result-helper.ts';
import { readHudMemories } from '../../src/hud.ts';
import { ActivationDiagnostics } from '../../src/diagnostics/activation.ts';
import { E5ClientError, CANONICAL_MODEL, CANONICAL_REVISION } from '../../src/client/e5-client.ts';
import type { HealthStatus, ValidatedEmbeddingResult } from '../../src/client/types.ts';
import { OfflineE5Client } from '../fixtures/offline-e5.ts';

const FOUR_MIB = 4 * 1024 * 1024;

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function resultText(result: any): string {
  return String(result?.content?.[0]?.text ?? '');
}

function listedIds(result: any): number[] {
  return [...resultText(result).matchAll(/^\[(\d+)\]/gm)].map((m) => Number(m[1]));
}

/** Deterministic spy E5 client that records every embedPassage/embedQuery input and supports topic vectors + failure injection. */
class SpyE5Client extends OfflineE5Client {
  passageInputs: string[] = [];
  queryInputs: string[] = [];
  mode: 'ok' | 'unavailable' | 'aborted' = 'ok';

  override async health(): Promise<HealthStatus> {
    if (this.mode === 'unavailable') {
      throw new E5ClientError('unavailable', 'service_unavailable', 'Spy E5 offline');
    }
    return super.health();
  }

  override async embedPassage(input: string | string[], signal?: AbortSignal): Promise<ValidatedEmbeddingResult> {
    const text = Array.isArray(input) ? input.join('\n') : input;
    this.passageInputs.push(text);
    return this.makeVector(text, signal);
  }

  override async embedQuery(input: string, signal?: AbortSignal): Promise<ValidatedEmbeddingResult> {
    this.queryInputs.push(input);
    return this.makeVector(input, signal);
  }

  private makeVector(text: string, signal?: AbortSignal): ValidatedEmbeddingResult {
    if (signal?.aborted || this.mode === 'aborted') {
      throw new E5ClientError('cancelled', 'caller_cancelled', 'Operation cancelled by caller');
    }
    if (this.mode === 'unavailable') {
      throw new E5ClientError('unavailable', 'service_unavailable', 'Spy E5 service unavailable');
    }
    // Map distinct semantic keywords to orthogonal unit dimensions so semantic search differentiates summaries
    const lower = text.toLowerCase();
    const vec = new Array<number>(384).fill(0);
    if (lower.includes('kubernetes') || lower.includes('cluster')) vec[1] = 1;
    else if (lower.includes('oauth') || lower.includes('authentication')) vec[2] = 1;
    else if (lower.includes('billing') || lower.includes('invoice')) vec[3] = 1;
    else vec[0] = 1;

    return {
      model: CANONICAL_MODEL,
      model_revision: CANONICAL_REVISION,
      dimensions: 384,
      normalization: 'l2',
      max_input_tokens: 512,
      chunks: [
        {
          chunk_index: 0,
          text,
          start: 0,
          end: Array.from(text).length,
          token_count: 10,
          embedding: vec,
        },
      ],
    };
  }
}

interface ArchiveFixture {
  rootDir: string;
  repoDir: string;
  nonGitDir: string;
  dbPath: string;
  commitSha: string;
  secondCommitSha: string;
  cleanup: () => void;
}

function createArchiveFixture(): ArchiveFixture {
  const rootDir = mkdtempSync(join(tmpdir(), 'pi-memory-archive-test-'));
  const repoDir = join(rootDir, 'repo');
  const nonGitDir = join(rootDir, 'non-git');
  const dbPath = join(rootDir, 'memories.db');

  mkdirSync(repoDir, { recursive: true });
  mkdirSync(nonGitDir, { recursive: true });

  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Archive Tester'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'tester@example.com'], { cwd: repoDir, stdio: 'ignore' });

  writeFileSync(join(repoDir, 'README.md'), '# Archive Fixture\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'first commit'], { cwd: repoDir, stdio: 'ignore' });
  const commitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();

  writeFileSync(join(repoDir, 'CHANGELOG.md'), '## v2\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'second commit'], { cwd: repoDir, stdio: 'ignore' });
  const secondCommitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();

  withDatabase(dbPath, (db) => {
    initSchema(db);
  });

  return {
    rootDir,
    repoDir,
    nonGitDir,
    dbPath,
    commitSha,
    secondCommitSha,
    cleanup: () => {
      try {
        rmSync(rootDir, { recursive: true, force: true });
      } catch {}
    },
  };
}

function createOpCtx(
  dbPath: string,
  cwd: string,
  scope: Scope,
  options?: {
    sessionId?: string;
    client?: OfflineE5Client;
    signal?: AbortSignal;
    isChild?: boolean;
    invokingParentSessionId?: string | null;
  },
): OperationContext {
  const sessionId = options?.sessionId ?? 'sess-archive-1';
  const scopeKey = encodeScope(scope);
  const isChild = options?.isChild ?? false;
  withDatabase(dbPath, (db) => {
    activateSession(db, sessionId, scopeKey, isChild ? 'child' : 'normal');
  });
  return {
    sessionId,
    scope,
    scopeKey,
    isChild,
    ...(options?.invokingParentSessionId !== undefined
      ? { invokingParentSessionId: options.invokingParentSessionId }
      : {}),
    cwd,
    signal: options?.signal ?? new AbortController().signal,
    assertActive: () => {},
    dbPath,
    client: options?.client ?? new SpyE5Client(),
  };
}

function getArchiveTool() {
  const tool = createMemoryTools().find((t) => t.name === 'memory_archive');
  assert.ok(tool, 'memory_archive must be registered in createMemoryTools()');
  return tool;
}

// ============================================================================
// MINI-003: Schema & Always-Active Tool Registration
// ============================================================================

test('MINI-003: memory_archive is always-active with flat strict TypeBox schema and actionable property help', () => {
  assert.ok(TOOL_NAMES.includes('memory_archive' as any), 'TOOL_NAMES must include memory_archive');
  const tool = getArchiveTool();
  assert.equal((tool as any).exposure, undefined, 'memory_archive must be always-active (no exposure: deferred)');

  const schema = tool.parameters as any;
  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, false);

  const requiredProps = [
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
  ];
  for (const prop of requiredProps) {
    assert.ok(schema.properties[prop], `ArchiveSchema must declare property '${prop}'`);
    assert.ok(
      typeof schema.properties[prop].description === 'string' && schema.properties[prop].description.length > 15,
      `ArchiveSchema.${prop} must have description > 15 chars`,
    );
  }

  const validator = Compile(tool.parameters);
  assert.equal(validator.Check({ action: 'list' }), true);
  assert.equal(validator.Check({ action: 'list', workflow_type: 'planned' }), true);
  assert.equal(validator.Check({ action: 'list', workflow_type: 'direct' }), true);
  assert.equal(validator.Check({ action: 'save', prompt_scope: 'session' }), true);
  assert.equal(validator.Check({ action: 'save', prompt_scope: 'window' }), true);
  assert.equal(validator.Check({ action: 'save', prompt_scope: 'session', session_ids: ['sess-1', 'sess-2'] }), true);
  assert.equal(validator.Check({ action: 'save', prompt_scope: 'invalid' }), false);
  assert.equal(validator.Check({ action: 'save', session_ids: [] }), false);
  assert.equal(validator.Check({ action: 'save', session_ids: [123] }), false);
  assert.equal(validator.Check({ action: 'list', unexpected_extra_prop: true }), false);
});

// ============================================================================
// MINI-001: Planned Mode (change_dir) & Direct Mode (markdown_content + slug)
// ============================================================================

test('MINI-001: Planned mode saves deterministic sorted Markdown, manifest, auto-derived slug/started_at, and canonical 40-char commit_sha', async () => {
  const fx = createArchiveFixture();
  try {
    const spy = new SpyE5Client();
    const scope: Scope = { kind: 'project', project: 'proj-planned' };
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, { client: spy });
    const archiveTool = getArchiveTool();

    const changeDir = join(fx.repoDir, 'openspec', 'changes', 'feature-alpha-1.0');
    mkdirSync(join(changeDir, 'nested'), { recursive: true });

    const discContent = '# Discovery\n\nFound schema bottleneck.\n';
    const planContent = '# Plan\n\nUNIQUE_PLANNED_ARTIFACT_TOKEN_42\n';
    const nestedContent = '# Nested Notes\n\nDeep detail.\n';

    const discPath = join(changeDir, 'discovery.md');
    const planPath = join(changeDir, 'plan.md');
    const nestedPath = join(changeDir, 'nested', 'notes.md');
    const flowPath = join(changeDir, 'flow.json');

    writeFileSync(discPath, discContent, 'utf8');
    writeFileSync(planPath, planContent, 'utf8');
    writeFileSync(nestedPath, nestedContent, 'utf8');
    // Earliest timestamp comes from flow.json authorization.at
    writeFileSync(
      flowPath,
      JSON.stringify({ authorization: { at: '2026-05-01T08:15:30.000Z' } }),
      'utf8',
    );
    const laterTime = new Date('2026-05-01T09:00:00.000Z');
    utimesSync(discPath, laterTime, laterTime);
    utimesSync(planPath, laterTime, laterTime);
    utimesSync(nestedPath, laterTime, laterTime);

    const res = await archiveTool.execute(
      'call-planned-save',
      {
        action: 'save',
        change_dir: changeDir,
        summary: 'Implemented Kubernetes cluster autoscaling plan',
        commit: fx.commitSha.slice(0, 7).toUpperCase(), // 7-char uppercase short SHA -> normalized to 40-char lowercase
        finished_at: '2026-05-01T12:00:00Z',
      },
      undefined,
      undefined,
      opCtx as any,
    );

    assert.equal(res.isError, false, `Unexpected error: ${resultText(res)}`);
    const d = res.details as any;
    assert.ok(Number.isInteger(d.id) && d.id > 0);
    assert.equal(d.archive_id, d.id);
    assert.equal(d.action, 'save');
    assert.equal(d.workflow_type, 'planned');
    assert.equal(d.slug, 'feature-alpha-1.0');
    assert.equal(d.commit_sha, fx.commitSha);
    assert.equal(d.started_at, '2026-05-01 08:15:30');
    assert.equal(d.finished_at, '2026-05-01 12:00:00');
    assert.equal(d.artifact_count, 3);
    assert.equal(d.committed, true);
    assert.equal(d.indexed, true);
    assert.equal(d.indexing_status, 'indexed');

    // Verify stored SQLite row directly
    withDatabase(fx.dbPath, (db) => {
      const row = db.prepare('SELECT * FROM workflow_archives WHERE id = ?;').get(d.id) as any;
      assert.ok(row);
      assert.equal(row.workflow_type, 'planned');
      assert.equal(row.slug, 'feature-alpha-1.0');
      assert.equal(row.commit_sha, fx.commitSha);
      assert.equal(row.started_at, '2026-05-01 08:15:30');
      assert.equal(row.finished_at, '2026-05-01 12:00:00');

      const expectedMarkdown = [
        `# Artifact: discovery.md\n\n${discContent}`,
        `# Artifact: nested/notes.md\n\n${nestedContent}`,
        `# Artifact: plan.md\n\n${planContent}`,
      ].join('\n\n');
      assert.equal(row.artifacts_markdown.trim(), expectedMarkdown.trim());

      const manifest = JSON.parse(row.artifacts_manifest_json);
      assert.deepEqual(manifest, [
        { path: 'discovery.md', size: Buffer.byteLength(discContent, 'utf8'), sha256: sha256(discContent) },
        { path: 'nested/notes.md', size: Buffer.byteLength(nestedContent, 'utf8'), sha256: sha256(nestedContent) },
        { path: 'plan.md', size: Buffer.byteLength(planContent, 'utf8'), sha256: sha256(planContent) },
      ]);

      // Verify vectors & chunks created
      const chunkCount = (db.prepare('SELECT COUNT(*) AS c FROM workflow_archive_chunks WHERE archive_id = ?;').get(d.id) as any).c;
      assert.ok(chunkCount >= 1);
      const vecCount = (db.prepare('SELECT COUNT(*) AS c FROM workflow_archive_vectors;').get() as any).c;
      assert.ok(vecCount >= 1);
    });

    // Verify optional slug and started_at overrides in Planned mode
    const overrideRes = await archiveTool.execute(
      'call-planned-override',
      {
        action: 'save',
        change_dir: changeDir,
        slug: 'custom-planned-slug',
        summary: 'Overridden slug and started_at',
        commit: fx.commitSha,
        started_at: '2026-05-01T10:30:00+02:00', // -> 2026-05-01 08:30:00 UTC
        finished_at: '2026-05-01T11:00:00Z',
      },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(overrideRes.isError, false, `Unexpected error: ${resultText(overrideRes)}`);
    assert.equal((overrideRes.details as any).slug, 'custom-planned-slug');
    assert.equal((overrideRes.details as any).started_at, '2026-05-01 08:30:00');
    assert.equal((overrideRes.details as any).workflow_type, 'planned');
  } finally {
    fx.cleanup();
  }
});

test('MINI-001: Direct mode saves exact markdown_content, synthetic direct.md manifest, default started_at=finished_at, and explicit started_at override', async () => {
  const fx = createArchiveFixture();
  try {
    const spy = new SpyE5Client();
    const scope: Scope = { kind: 'project', project: 'proj-direct' };
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, { client: spy });
    const archiveTool = getArchiveTool();

    const directMd = '# Direct Change\n\nUNIQUE_DIRECT_ARTIFACT_TOKEN_99\nFixed OAuth token refresh.\n';

    // 1. Omitting started_at defaults started_at === finished_at
    const res1 = await archiveTool.execute(
      'call-direct-1',
      {
        action: 'save',
        markdown_content: directMd,
        slug: 'direct-oauth-fix',
        summary: 'Fixed OAuth authentication token refresh bug',
        commit: fx.commitSha,
        finished_at: '2026-06-10T15:45:00.000Z',
      },
      undefined,
      undefined,
      opCtx as any,
    );

    assert.equal(res1.isError, false, `Unexpected error: ${resultText(res1)}`);
    const d1 = res1.details as any;
    assert.ok(Number.isInteger(d1.id) && d1.id > 0);
    assert.equal(d1.archive_id, d1.id);
    assert.equal(d1.workflow_type, 'direct');
    assert.equal(d1.slug, 'direct-oauth-fix');
    assert.equal(d1.artifact_count, 1);
    assert.equal(d1.started_at, '2026-06-10 15:45:00');
    assert.equal(d1.finished_at, '2026-06-10 15:45:00');
    assert.equal(d1.committed, true);
    assert.equal(d1.indexed, true);

    withDatabase(fx.dbPath, (db) => {
      const row = db.prepare('SELECT * FROM workflow_archives WHERE id = ?;').get(d1.id) as any;
      assert.equal(row.workflow_type, 'direct');
      assert.equal(row.artifacts_markdown, directMd);
      assert.deepEqual(JSON.parse(row.artifacts_manifest_json), [
        { path: 'direct.md', size: Buffer.byteLength(directMd, 'utf8'), sha256: sha256(directMd) },
      ]);
    });

    // 2. Providing explicit started_at widens the time window
    const res2 = await archiveTool.execute(
      'call-direct-2',
      {
        action: 'save',
        markdown_content: '# Second Direct Fix\n\nDetails.',
        slug: 'direct-wide-window',
        summary: 'Direct fix with explicit start window',
        commit: fx.secondCommitSha,
        started_at: '2026-06-10T10:00:00-04:00', // -> 14:00:00 UTC
        finished_at: '2026-06-10 16:00:00',
      },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(res2.isError, false, `Unexpected error: ${resultText(res2)}`);
    assert.equal((res2.details as any).started_at, '2026-06-10 14:00:00');
    assert.equal((res2.details as any).finished_at, '2026-06-10 16:00:00');
    assert.equal((res2.details as any).workflow_type, 'direct');
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// MINI-001: UTC Normalization, Exact [started_at, finished_at] Linking & Global Scope
// ============================================================================

test('MINI-001: UTC normalization links exact boundary memories (created_at/updated_at) and user_messages while excluding out-of-window, deleted, and foreign records', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-link' };
    const foreignScope: Scope = { kind: 'project', project: 'proj-foreign' };
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope);
    const projectKey = resolveHistoryProjectKey(fx.repoDir);
    const foreignProjectKey = 'git:/foreign/other-repo';

    let memBefore = 0;
    let memAtStart = 0;
    let memUpdatedInWindow = 0;
    let memAtEnd = 0;
    let memAfter = 0;
    let memDeleted = 0;
    let memForeign = 0;

    let promptBefore = 0;
    let promptAtStart = 0;
    let promptAtEnd = 0;
    let promptAfter = 0;
    let promptForeign = 0;

    withDatabase(fx.dbPath, (db) => {
      activateSession(db, 'sess-foreign', encodeScope(foreignScope), 'normal');

      const insertMem = (title: string, sKey: string, sess: string, createdAt: string, updatedAt: string): number => {
        const m = createMemory(db, { scopeKey: sKey, title, content: title, type: 'note', sessionId: sess });
        db.prepare('UPDATE memories SET created_at = ?, updated_at = ? WHERE id = ?;').run(createdAt, updatedAt, m.id);
        return m.id;
      };

      memBefore = insertMem('Before', opCtx.scopeKey, opCtx.sessionId, '2026-07-01 09:59:59', '2026-07-01 09:59:59');
      memAtStart = insertMem('AtStart', opCtx.scopeKey, opCtx.sessionId, '2026-07-01 10:00:00', '2026-07-01 10:00:00');
      memUpdatedInWindow = insertMem('UpdatedIn', opCtx.scopeKey, opCtx.sessionId, '2026-07-01 08:00:00', '2026-07-01 10:30:00');
      memAtEnd = insertMem('AtEnd', opCtx.scopeKey, opCtx.sessionId, '2026-07-01 11:00:00', '2026-07-01 11:00:00');
      memAfter = insertMem('After', opCtx.scopeKey, opCtx.sessionId, '2026-07-01 11:00:01', '2026-07-01 11:00:01');
      memDeleted = insertMem('DeletedIn', opCtx.scopeKey, opCtx.sessionId, '2026-07-01 10:15:00', '2026-07-01 10:15:00');
      softDeleteMemory(db, memDeleted, opCtx.scopeKey);
      memForeign = insertMem('ForeignIn', encodeScope(foreignScope), 'sess-foreign', '2026-07-01 10:20:00', '2026-07-01 10:20:00');

      const insertPrompt = (content: string, pKey: string, sess: string, createdAt: string): number => {
        const msg = createUserMessage(db, { sessionId: sess, projectKey: pKey, content });
        db.prepare('UPDATE user_messages SET created_at = ? WHERE id = ?;').run(createdAt, msg.id);
        return msg.id;
      };

      promptBefore = insertPrompt('Prompt before', projectKey, opCtx.sessionId, '2026-07-01 09:59:59');
      promptAtStart = insertPrompt('Prompt at start', projectKey, opCtx.sessionId, '2026-07-01 10:00:00');
      promptAtEnd = insertPrompt('Prompt at end', projectKey, opCtx.sessionId, '2026-07-01 11:00:00');
      promptAfter = insertPrompt('Prompt after', projectKey, opCtx.sessionId, '2026-07-01 11:00:01');
      promptForeign = insertPrompt('Prompt foreign', foreignProjectKey, 'sess-foreign', '2026-07-01 10:20:00');
    });

    const archiveTool = getArchiveTool();
    const res = await archiveTool.execute(
      'call-link-test',
      {
        action: 'save',
        markdown_content: '# Linking Test\n\nBody.',
        slug: 'link-window-check',
        summary: 'Verify exact UTC window linking',
        commit: fx.commitSha,
        started_at: '2026-07-01T12:00:00.000+02:00', // -> 2026-07-01 10:00:00 UTC
        finished_at: '2026-07-01T11:00:00.999Z',     // -> 2026-07-01 11:00:00 UTC
        prompt_scope: 'window',
      },
      undefined,
      undefined,
      opCtx as any,
    );

    assert.equal(res.isError, false, `Unexpected error: ${resultText(res)}`);
    const d = res.details as any;
    assert.deepEqual(
      [...d.linked_memory_ids].sort((a: number, b: number) => a - b),
      [memAtStart, memUpdatedInWindow, memAtEnd].sort((a, b) => a - b),
    );
    assert.deepEqual(
      [...d.linked_prompt_ids].sort((a: number, b: number) => a - b),
      [promptAtStart, promptAtEnd].sort((a, b) => a - b),
    );
    assert.ok(!d.linked_memory_ids.includes(memBefore));
    assert.ok(!d.linked_memory_ids.includes(memAfter));
    assert.ok(!d.linked_memory_ids.includes(memDeleted));
    assert.ok(!d.linked_memory_ids.includes(memForeign));
    assert.ok(!d.linked_prompt_ids.includes(promptBefore));
    assert.ok(!d.linked_prompt_ids.includes(promptAfter));
    assert.ok(!d.linked_prompt_ids.includes(promptForeign));

    withDatabase(fx.dbPath, (db) => {
      const claimRows = db
        .prepare('SELECT prompt_id FROM workflow_archive_prompts WHERE archive_id = ? ORDER BY prompt_id ASC;')
        .all(d.id) as Array<{ prompt_id: number }>;
      assert.deepEqual(
        claimRows.map((r) => r.prompt_id),
        [promptAtStart, promptAtEnd].sort((a, b) => a - b),
      );
      const memClaimRows = db
        .prepare('SELECT memory_id FROM workflow_archive_memories WHERE archive_id = ? ORDER BY memory_id ASC;')
        .all(d.id) as Array<{ memory_id: number }>;
      assert.deepEqual(
        memClaimRows.map((r) => r.memory_id),
        [memAtStart, memUpdatedInWindow, memAtEnd].sort((a, b) => a - b),
      );
    });

    // Global scope: records project_key = null, linked_prompt_ids = [], zero claims, and surfaces a visible warning
    const globalCtx = createOpCtx(fx.dbPath, fx.repoDir, { kind: 'global' }, { sessionId: 'sess-global-arch' });
    const globalRes = await archiveTool.execute(
      'call-link-global',
      {
        action: 'save',
        markdown_content: '# Global Archive\n\nBody.',
        slug: 'global-scope-archive',
        summary: 'Global scope archive test',
        commit: fx.commitSha,
        started_at: '2026-07-01 10:00:00',
        finished_at: '2026-07-01 11:00:00',
      },
      undefined,
      undefined,
      globalCtx as any,
    );
    assert.equal(globalRes.isError, false, `Unexpected error: ${resultText(globalRes)}`);
    const gd = globalRes.details as any;
    assert.deepEqual(gd.linked_prompt_ids, []);
    assert.ok(Array.isArray(gd.warnings) && gd.warnings.length > 0, 'Global scope save must surface a warning');
    withDatabase(fx.dbPath, (db) => {
      const row = db.prepare('SELECT project_key, linked_prompt_ids_json FROM workflow_archives WHERE id = ?;').get(gd.id) as any;
      assert.equal(row.project_key, null);
      assert.deepEqual(JSON.parse(row.linked_prompt_ids_json), []);
      const globalClaims = (
        db.prepare('SELECT COUNT(*) AS c FROM workflow_archive_prompts WHERE archive_id = ?;').get(gd.id) as any
      ).c;
      assert.equal(globalClaims, 0);
    });
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// MINI-001: Zero Pollution of Existing Memory Tables, Search, Context, HUD & Diagnostics
// ============================================================================

test('MINI-001: Saving Planned and Direct archives causes zero pollution in memories, memory_search, memory_context, memory_get, reindex, HUD, and diagnostics', async () => {
  const fx = createArchiveFixture();
  try {
    const spy = new SpyE5Client();
    const scope: Scope = resolveScope(fx.repoDir);
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, { client: spy });
    const tools = createMemoryTools();
    const saveTool = tools.find((t) => t.name === 'memory_save')!;
    const searchTool = tools.find((t) => t.name === 'memory_search')!;
    const contextTool = tools.find((t) => t.name === 'memory_context')!;
    const getTool = tools.find((t) => t.name === 'memory_get')!;
    const archiveTool = getArchiveTool();

    // Seed 1 normal memory
    const memRes = await saveTool.execute(
      'call-mem-1',
      { action: 'save', title: 'Curated Memory', content: 'Regular project note', type: 'note' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(memRes.isError, false);

    const readCounts = () =>
      withDatabase(fx.dbPath, (db) => ({
        memories: (db.prepare('SELECT COUNT(*) AS c FROM memories;').get() as any).c,
        chunks: (db.prepare('SELECT COUNT(*) AS c FROM chunks;').get() as any).c,
        vectors: (db.prepare('SELECT COUNT(*) AS c FROM memory_vectors;').get() as any).c,
        fts: (db.prepare('SELECT COUNT(*) AS c FROM memory_fts;').get() as any).c,
      }));

    const beforeCounts = readCounts();

    // Save Planned archive
    const changeDir = join(fx.repoDir, 'openspec', 'changes', 'zero-pollute-planned');
    mkdirSync(changeDir, { recursive: true });
    writeFileSync(join(changeDir, 'plan.md'), '# Plan\n\nISOLATED_ARCHIVE_SENTINEL_PLANNED\n', 'utf8');
    const pRes = await archiveTool.execute(
      'call-arch-p',
      {
        action: 'save',
        change_dir: changeDir,
        summary: 'ISOLATED_ARCHIVE_SENTINEL_PLANNED summary',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(pRes.isError, false);

    // Save Direct archive (also test pending archive to verify diagnostics don't count it)
    spy.mode = 'unavailable';
    const dRes = await archiveTool.execute(
      'call-arch-d',
      {
        action: 'save',
        markdown_content: '# Direct\n\nISOLATED_ARCHIVE_SENTINEL_DIRECT\n',
        slug: 'zero-pollute-direct',
        summary: 'ISOLATED_ARCHIVE_SENTINEL_DIRECT summary',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(dRes.isError, false);
    spy.mode = 'ok';

    // 1. Existing memory tables untouched
    assert.deepEqual(readCounts(), beforeCounts);

    // 2. memory_search across hybrid, semantic, fts5 returns zero archive records
    for (const mode of ['hybrid', 'semantic', 'fts5'] as const) {
      const sRes = await searchTool.execute(
        `call-ms-${mode}`,
        { query: 'ISOLATED_ARCHIVE_SENTINEL_PLANNED', mode },
        undefined,
        undefined,
        opCtx as any,
      );
      assert.equal(sRes.isError, false);
      assert.doesNotMatch(resultText(sRes), /ISOLATED_ARCHIVE_SENTINEL/);
    }

    // 3. memory_context returns zero archive records
    const cRes = await contextTool.execute('call-mc', {}, undefined, undefined, opCtx as any);
    assert.equal(cRes.isError, false);
    assert.doesNotMatch(resultText(cRes), /ISOLATED_ARCHIVE_SENTINEL/);

    // 4. memory_get does not return archive records (ID 2 does not exist in memories)
    const gRes = await getTool.execute('call-mg', { id: 2 }, undefined, undefined, opCtx as any);
    assert.equal(gRes.isError, true);

    // 5. memory_save(action="reindex") does not reindex pending workflow_archives
    const rRes = await saveTool.execute('call-mr', { action: 'reindex' }, undefined, undefined, opCtx as any);
    assert.equal(rRes.isError, false);
    withDatabase(fx.dbPath, (db) => {
      const directRow = db.prepare('SELECT indexing_status FROM workflow_archives WHERE id = ?;').get((dRes.details as any).id) as any;
      assert.equal(directRow.indexing_status, 'pending', 'memory_save reindex must not touch workflow_archives');
    });

    // 6. readHudMemories reports unchanged memory total (1 curated memory, 0 archives)
    const hud = readHudMemories(fx.dbPath, { mode: 'tui', cwd: fx.repoDir, isProjectTrusted: () => true });
    assert.equal(hud.total, 1, 'HUD must count only the 1 curated memory and 0 workflow_archives');

    // 7. ActivationDiagnostics reports 0 pending memories despite pending workflow_archive
    const diag = new ActivationDiagnostics(fx.dbPath, spy);
    let notifiedMessage = '';
    await diag.runDiagnostics(opCtx.scopeKey, opCtx.sessionId, {
      ui: {
        notify: (msg: string) => {
          notifiedMessage = msg;
        },
      },
    });
    assert.ok(
      notifiedMessage.includes('0 pending in scope'),
      `Diagnostics must report 0 pending memories despite pending workflow_archives: ${notifiedMessage}`,
    );
    assert.ok(
      !notifiedMessage.includes('pending elsewhere'),
      `Diagnostics must not count pending workflow_archives as pending elsewhere: ${notifiedMessage}`,
    );
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// MINI-002: Summary-Only E5 Spy Embedding & 3-Phase Offline/Reindex/Abort Resilience
// ============================================================================

test('MINI-002: embedPassage receives strictly summary (never artifacts_markdown) in both modes, survives offline E5, reindexes in bounded batches, and handles AbortSignal cleanly', async () => {
  const fx = createArchiveFixture();
  try {
    const spy = new SpyE5Client();
    const scope: Scope = { kind: 'project', project: 'proj-e5' };
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, { client: spy });
    const archiveTool = getArchiveTool();

    const changeDir = join(fx.repoDir, 'openspec', 'changes', 'spy-planned');
    mkdirSync(changeDir, { recursive: true });
    writeFileSync(join(changeDir, 'plan.md'), '# Plan\n\nSECRET_FULL_MARKDOWN_PLANNED_ONLY\n', 'utf8');

    // 1. Planned mode spy check
    const pRes = await archiveTool.execute(
      'call-spy-p',
      {
        action: 'save',
        change_dir: changeDir,
        summary: 'Planned Kubernetes summary',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(pRes.isError, false);
    assert.equal(spy.passageInputs.length, 1);
    assert.equal(spy.passageInputs[0], 'Planned Kubernetes summary');
    assert.ok(!spy.passageInputs[0].includes('SECRET_FULL_MARKDOWN_PLANNED_ONLY'));

    // 2. Direct mode spy check
    const dRes = await archiveTool.execute(
      'call-spy-d',
      {
        action: 'save',
        markdown_content: '# Direct\n\nSECRET_FULL_MARKDOWN_DIRECT_ONLY\n',
        slug: 'spy-direct',
        summary: 'Direct OAuth summary',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(dRes.isError, false);
    assert.equal(spy.passageInputs.length, 2);
    assert.equal(spy.passageInputs[1], 'Direct OAuth summary');
    assert.ok(!spy.passageInputs[1].includes('SECRET_FULL_MARKDOWN_DIRECT_ONLY'));

    // 3. Offline E5 during save -> committed: true, indexed: false, pending, searchable via fts5
    spy.mode = 'unavailable';
    const pendingIds: number[] = [];
    for (let i = 1; i <= 7; i++) {
      const offRes = await archiveTool.execute(
        `call-offline-${i}`,
        {
          action: 'save',
          markdown_content: `# Offline ${i}\n\nOFFLINE_TOKEN_${i}\n`,
          slug: `offline-batch-${i}`,
          summary: `Offline billing summary ${i}`,
          commit: fx.commitSha,
        },
        undefined,
        undefined,
        opCtx as any,
      );
      assert.equal(offRes.isError, false);
      const od = offRes.details as any;
      assert.equal(od.committed, true);
      assert.equal(od.indexed, false);
      assert.equal(od.indexing_status, 'pending');
      assert.ok(typeof od.pending_reason === 'string' && od.pending_reason.length > 0);
      pendingIds.push(od.id);
    }

    // Pending archive is immediately searchable via fts5
    const ftsWhileOffline = await archiveTool.execute(
      'call-fts-offline',
      { action: 'search', query: 'OFFLINE_TOKEN_1', mode: 'fts5' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(ftsWhileOffline.isError, false);
    assert.match(resultText(ftsWhileOffline), /offline-batch-1/);

    // 4. Reindex single ID first (strictly summary-only)
    spy.mode = 'ok';
    spy.passageInputs = [];
    const singleReindex = await archiveTool.execute(
      'call-reindex-single',
      { action: 'reindex', id: pendingIds[0] },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(singleReindex.isError, false);
    assert.equal(spy.passageInputs.length, 1);
    assert.equal(spy.passageInputs[0], 'Offline billing summary 1');
    assert.ok(!spy.passageInputs[0].includes('OFFLINE_TOKEN_1'));

    // 5. Batch reindex remaining 6 pending archives (bounded <= 5 per batch with cursor pagination)
    spy.passageInputs = [];
    const batch1 = await archiveTool.execute('call-reindex-b1', { action: 'reindex' }, undefined, undefined, opCtx as any);
    assert.equal(batch1.isError, false);
    const b1d = batch1.details as any;
    assert.ok(b1d.processed <= 5 && b1d.processed > 0, `Batch 1 must process <= 5, got ${b1d.processed}`);
    assert.equal(b1d.has_more, true);
    assert.ok(b1d.next_cursor);

    const batch2 = await archiveTool.execute(
      'call-reindex-b2',
      { action: 'reindex', cursor: b1d.next_cursor },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(batch2.isError, false);
    const b2d = batch2.details as any;
    assert.equal(b2d.has_more, false);
    // Verify every reindexed input was summary-only (never contained OFFLINE_TOKEN_)
    assert.equal(spy.passageInputs.length, 6);
    for (const embedded of spy.passageInputs) {
      assert.ok(!embedded.includes('OFFLINE_TOKEN_'), 'Reindex must never embed artifacts_markdown');
    }

    withDatabase(fx.dbPath, (db) => {
      const remainingPending = (db.prepare("SELECT COUNT(*) AS c FROM workflow_archives WHERE indexing_status = 'pending';").get() as any).c;
      assert.equal(remainingPending, 0);
    });

    // 6. AbortSignal cancellation leaves no DB locks open
    const ac = new AbortController();
    ac.abort();
    const abortedCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, { client: spy, signal: ac.signal });
    const abortRes = await archiveTool.execute(
      'call-aborted-save',
      {
        action: 'save',
        markdown_content: '# Aborted\n\nBody.',
        slug: 'aborted-save',
        summary: 'Aborted summary',
        commit: fx.commitSha,
      },
      ac.signal,
      undefined,
      abortedCtx as any,
    );
    // Either committed+pending or structured error, never crashes or leaves DB locked
    assert.ok(abortRes && Array.isArray(abortRes.content));
    // Immediate subsequent DB write succeeds without SQLITE_BUSY
    withDatabase(fx.dbPath, (db) => {
      db.exec('BEGIN IMMEDIATE; ROLLBACK;');
    });
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// MINI-002: Isolated Search (Hybrid, Semantic, FTS5, Fallback, Scope Isolation)
// ============================================================================

test('MINI-002: search supports full-Markdown FTS5, summary semantic search, visible E5 fallback, workflow_type reporting, and project scope isolation', async () => {
  const fx = createArchiveFixture();
  try {
    const spy = new SpyE5Client();
    const scopeA: Scope = { kind: 'project', project: 'proj-search-A' };
    const scopeB: Scope = { kind: 'project', project: 'proj-search-B' };
    const ctxA = createOpCtx(fx.dbPath, fx.repoDir, scopeA, { sessionId: 'sess-sA', client: spy });
    const ctxB = createOpCtx(fx.dbPath, fx.repoDir, scopeB, { sessionId: 'sess-sB', client: spy });
    const archiveTool = getArchiveTool();

    const changeDir = join(fx.repoDir, 'openspec', 'changes', 'k8s-planned');
    mkdirSync(changeDir, { recursive: true });
    writeFileSync(join(changeDir, 'plan.md'), '# Plan\n\nDEEP_MARKDOWN_NEEDLE_K8S\n', 'utf8');

    const plannedA = await archiveTool.execute(
      'call-s-pA',
      {
        action: 'save',
        change_dir: changeDir,
        summary: 'Kubernetes cluster rollout',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(plannedA.isError, false);

    const directA = await archiveTool.execute(
      'call-s-dA',
      {
        action: 'save',
        markdown_content: '# Direct OAuth\n\nDEEP_MARKDOWN_NEEDLE_OAUTH\n',
        slug: 'oauth-direct',
        summary: 'OAuth authentication hotfix',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(directA.isError, false);

    const directB = await archiveTool.execute(
      'call-s-dB',
      {
        action: 'save',
        markdown_content: '# Foreign Billing\n\nFOREIGN_PROJECT_NEEDLE_BILLING\n',
        slug: 'billing-foreign',
        summary: 'Billing invoice generator for project B',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctxB as any,
    );
    assert.equal(directB.isError, false);

    // 1. FTS5 finds tokens exclusive to full artifacts_markdown in both Planned & Direct archives
    const ftsPlanned = await archiveTool.execute(
      'call-fts-p',
      { action: 'search', query: 'DEEP_MARKDOWN_NEEDLE_K8S', mode: 'fts5' },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(ftsPlanned.isError, false);
    assert.match(resultText(ftsPlanned), /k8s-planned/);
    assert.match(resultText(ftsPlanned), /planned/i);

    const ftsDirect = await archiveTool.execute(
      'call-fts-d',
      { action: 'search', query: 'DEEP_MARKDOWN_NEEDLE_OAUTH', mode: 'fts5' },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(ftsDirect.isError, false);
    assert.match(resultText(ftsDirect), /oauth-direct/);
    assert.match(resultText(ftsDirect), /direct/i);

    // 2. Semantic search finds archive by summary vector (orthogonal dim 2 = oauth)
    const semRes = await archiveTool.execute(
      'call-sem',
      { action: 'search', query: 'authentication', mode: 'semantic' },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(semRes.isError, false);
    assert.match(resultText(semRes), /oauth-direct/);

    // 3. Project scope isolation: ctxA cannot see ctxB archive unless global: true
    const localOnly = await archiveTool.execute(
      'call-iso-local',
      { action: 'search', query: 'FOREIGN_PROJECT_NEEDLE_BILLING', mode: 'fts5' },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(localOnly.isError, false);
    assert.doesNotMatch(resultText(localOnly), /billing-foreign/);

    const globalSearch = await archiveTool.execute(
      'call-iso-global',
      { action: 'search', query: 'FOREIGN_PROJECT_NEEDLE_BILLING', mode: 'fts5', global: true },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(globalSearch.isError, false);
    assert.match(resultText(globalSearch), /billing-foreign/);

    // 4. Semantic fallback when E5 is unavailable during hybrid/semantic search
    spy.mode = 'unavailable';
    for (const reqMode of ['hybrid', 'semantic'] as const) {
      const fbRes = await archiveTool.execute(
        `call-fb-${reqMode}`,
        { action: 'search', query: 'DEEP_MARKDOWN_NEEDLE_K8S', mode: reqMode },
        undefined,
        undefined,
        ctxA as any,
      );
      assert.equal(fbRes.isError, false);
      const fd = fbRes.details as any;
      assert.equal(fd.actual_mode, 'fts5');
      assert.ok(Array.isArray(fd.warnings) && fd.warnings.length > 0, `${reqMode} fallback must emit non-empty warnings`);
      assert.match(resultText(fbRes), /k8s-planned/);
    }
    spy.mode = 'ok';

    // 5. Empty result set returns cleanly
    const emptyRes = await archiveTool.execute(
      'call-empty',
      { action: 'search', query: 'NON_EXISTENT_TOKEN_ZZZ_999', mode: 'fts5' },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(emptyRes.isError, false);
    assert.equal(listedIds(emptyRes).length, 0);
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// MINI-002: list Ordering, workflow_type/slug/commit Filtering & Cursor Binding
// ============================================================================

test('MINI-002: list orders reverse-chronologically, filters by workflow_type/slug/commit, paginates without duplicates, and binds filters in cursor', async () => {
  const fx = createArchiveFixture();
  try {
    const scopeA: Scope = { kind: 'project', project: 'proj-list-A' };
    const scopeB: Scope = { kind: 'project', project: 'proj-list-B' };
    const ctxA = createOpCtx(fx.dbPath, fx.repoDir, scopeA, { sessionId: 'sess-lA' });
    const ctxB = createOpCtx(fx.dbPath, fx.repoDir, scopeB, { sessionId: 'sess-lB' });
    const archiveTool = getArchiveTool();

    const makePlannedDir = (name: string) => {
      const dir = join(fx.repoDir, 'openspec', 'changes', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plan.md'), `# ${name}\n`, 'utf8');
      return dir;
    };

    const a1 = await archiveTool.execute(
      'call-l1',
      {
        action: 'save',
        change_dir: makePlannedDir('planned-oldest'),
        summary: 'Oldest planned',
        commit: fx.commitSha,
        started_at: '2026-08-01 08:00:00',
        finished_at: '2026-08-01 09:00:00',
      },
      undefined,
      undefined,
      ctxA as any,
    );
    const a2 = await archiveTool.execute(
      'call-l2',
      {
        action: 'save',
        markdown_content: '# Direct Mid\n',
        slug: 'direct-mid',
        summary: 'Middle direct',
        commit: fx.secondCommitSha,
        finished_at: '2026-08-02 09:00:00',
      },
      undefined,
      undefined,
      ctxA as any,
    );
    const a3 = await archiveTool.execute(
      'call-l3',
      {
        action: 'save',
        change_dir: makePlannedDir('planned-newest'),
        summary: 'Newest planned',
        commit: fx.secondCommitSha,
        started_at: '2026-08-03 08:00:00',
        finished_at: '2026-08-03 09:00:00',
      },
      undefined,
      undefined,
      ctxA as any,
    );
    const foreign = await archiveTool.execute(
      'call-l4',
      {
        action: 'save',
        markdown_content: '# Foreign\n',
        slug: 'foreign-direct',
        summary: 'Foreign project direct',
        commit: fx.commitSha,
        finished_at: '2026-08-04 09:00:00',
      },
      undefined,
      undefined,
      ctxB as any,
    );
    assert.equal(a1.isError, false);
    assert.equal(a2.isError, false);
    assert.equal(a3.isError, false);
    assert.equal(foreign.isError, false);

    const id1 = (a1.details as any).id;
    const id2 = (a2.details as any).id;
    const id3 = (a3.details as any).id;
    const idForeign = (foreign.details as any).id;

    // 1. Reverse-chronological order (finished_at DESC, id DESC) and project scope isolation
    const allA = await archiveTool.execute('call-list-all', { action: 'list' }, undefined, undefined, ctxA as any);
    assert.equal(allA.isError, false);
    assert.deepEqual(listedIds(allA), [id3, id2, id1]);
    assert.doesNotMatch(resultText(allA), /foreign-direct/);

    // 2. Global list includes foreign archive
    const allGlobal = await archiveTool.execute('call-list-global', { action: 'list', global: true }, undefined, undefined, ctxA as any);
    assert.equal(allGlobal.isError, false);
    assert.ok(listedIds(allGlobal).includes(idForeign));

    // 3. Filter by workflow_type
    const onlyPlanned = await archiveTool.execute('call-list-p', { action: 'list', workflow_type: 'planned' }, undefined, undefined, ctxA as any);
    assert.equal(onlyPlanned.isError, false);
    assert.deepEqual(listedIds(onlyPlanned), [id3, id1]);

    const onlyDirect = await archiveTool.execute('call-list-d', { action: 'list', workflow_type: 'direct' }, undefined, undefined, ctxA as any);
    assert.equal(onlyDirect.isError, false);
    assert.deepEqual(listedIds(onlyDirect), [id2]);

    // 4. Filter by slug & commit
    const bySlug = await archiveTool.execute('call-list-slug', { action: 'list', slug: 'direct-mid' }, undefined, undefined, ctxA as any);
    assert.equal(bySlug.isError, false);
    assert.deepEqual(listedIds(bySlug), [id2]);

    const byCommit = await archiveTool.execute(
      'call-list-commit',
      { action: 'list', commit: fx.secondCommitSha.slice(0, 8) },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(byCommit.isError, false);
    assert.deepEqual(listedIds(byCommit), [id3, id2]);

    // 5. Paginated list (limit: 2) collects exact IDs without duplicates
    const p1 = await archiveTool.execute('call-lp1', { action: 'list', limit: 2 }, undefined, undefined, ctxA as any);
    assert.equal(p1.isError, false);
    assert.deepEqual(listedIds(p1), [id3, id2]);
    assert.equal((p1.details as any).has_more, true);
    assert.ok((p1.details as any).next_cursor);

    const p2 = await archiveTool.execute(
      'call-lp2',
      { action: 'list', limit: 2, cursor: (p1.details as any).next_cursor },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(p2.isError, false);
    assert.deepEqual(listedIds(p2), [id1]);
    assert.equal((p2.details as any).has_more, false);

    // 6. Cursor binds workflow_type filter: changing workflow_type with cursor must fail cleanly
    const plannedP1 = await archiveTool.execute(
      'call-lp-wf1',
      { action: 'list', workflow_type: 'planned', limit: 1 },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(plannedP1.isError, false);
    assert.ok((plannedP1.details as any).next_cursor);

    const mismatchedCursor = await archiveTool.execute(
      'call-lp-wf-bad',
      { action: 'list', workflow_type: 'direct', limit: 1, cursor: (plannedP1.details as any).next_cursor },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(mismatchedCursor.isError, true, 'Cursor with changed workflow_type filter must be rejected');
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// MINI-002: Lossless Multi-Page UTF-8 get (<= 6144 bytes) & Scope Isolation
// ============================================================================

test('MINI-002: get paginates large multi-byte UTF-8 Markdown losslessly within 6144 bytes and enforces project scope', async () => {
  const fx = createArchiveFixture();
  try {
    const scopeA: Scope = { kind: 'project', project: 'proj-get-A' };
    const scopeB: Scope = { kind: 'project', project: 'proj-get-B' };
    const ctxA = createOpCtx(fx.dbPath, fx.repoDir, scopeA, { sessionId: 'sess-gA' });
    const ctxB = createOpCtx(fx.dbPath, fx.repoDir, scopeB, { sessionId: 'sess-gB' });
    const archiveTool = getArchiveTool();

    // ~18 KB of multi-byte UTF-8 (emoji, CJK, combining accents)
    const bigMarkdown = Array.from(
      { length: 220 },
      (_, i) => `## Section ${i + 1} 🚀 汉语 / 日本語 / 한국어 café\u0301\n\nContent line ${i + 1} with deterministic text.\n\n`,
    ).join('');
    const totalExpectedBytes = Buffer.byteLength(bigMarkdown, 'utf8');
    assert.ok(totalExpectedBytes > 12000);

    const saveRes = await archiveTool.execute(
      'call-get-save',
      {
        action: 'save',
        markdown_content: bigMarkdown,
        slug: 'large-utf8-archive',
        summary: 'Large UTF-8 pagination archive summary',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(saveRes.isError, false);
    const archiveId = (saveRes.details as any).id;

    // 1. Foreign project get without global: true fails closed
    const foreignBlocked = await archiveTool.execute(
      'call-get-foreign-blocked',
      { action: 'get', id: archiveId },
      undefined,
      undefined,
      ctxB as any,
    );
    assert.equal(foreignBlocked.isError, true);

    // 2. Foreign project get with global: true succeeds
    const foreignAllowed = await archiveTool.execute(
      'call-get-foreign-ok',
      { action: 'get', id: archiveId, global: true },
      undefined,
      undefined,
      ctxB as any,
    );
    assert.equal(foreignAllowed.isError, false);

    // 3. Multi-page lossless UTF-8 reconstruction within 6144 bytes
    let cursor: string | undefined = undefined;
    let expectedOffset = 0;
    let pageCount = 0;
    let reconstructed = '';
    const bigBuf = Buffer.from(bigMarkdown, 'utf8');

    while (true) {
      pageCount++;
      const pageRes = await archiveTool.execute(
        `call-get-page-${pageCount}`,
        { action: 'get', id: archiveId, cursor },
        undefined,
        undefined,
        ctxA as any,
      );
      assert.equal(pageRes.isError, false, `Page ${pageCount} failed: ${resultText(pageRes)}`);

      const serializedBytes = Buffer.byteLength(JSON.stringify(pageRes), 'utf8');
      assert.ok(
        serializedBytes <= MAX_TOOL_RESULT_BYTES,
        `Page ${pageCount} serialized size ${serializedBytes} exceeds ${MAX_TOOL_RESULT_BYTES}`,
      );

      const d = pageRes.details as any;
      assert.equal(d.workflow_type, 'direct');
      assert.equal(d.offset, expectedOffset, `Page ${pageCount} offset mismatch`);
      assert.equal(d.total_bytes, totalExpectedBytes, `Page ${pageCount} total_bytes mismatch`);
      assert.ok(d.page_bytes > 0, `Page ${pageCount} must advance by > 0 bytes`);

      // Verify exact UTF-8 code-point boundary slice is verbatim inside page text
      const expectedSlice = bigBuf.subarray(d.offset, d.offset + d.page_bytes).toString('utf8');
      assert.equal(Buffer.byteLength(expectedSlice, 'utf8'), d.page_bytes, 'Slice must align to UTF-8 code-point boundaries');
      assert.ok(!expectedSlice.includes('\uFFFD'), 'Slice must not split multi-byte UTF-8 characters');
      assert.ok(resultText(pageRes).includes(expectedSlice), `Page ${pageCount} text must contain exact lossless Markdown slice`);

      reconstructed += expectedSlice;
      expectedOffset += d.page_bytes;

      if (!d.has_more) {
        assert.equal(d.next_cursor ?? null, null);
        break;
      }
      assert.ok(d.next_cursor, `Page ${pageCount} has_more=true must provide next_cursor`);
      cursor = d.next_cursor;
      assert.ok(pageCount < 50, 'Pagination loop safety bound exceeded');
    }

    assert.ok(pageCount > 2, `Expected > 2 pages for ${totalExpectedBytes} bytes, got ${pageCount}`);
    assert.equal(expectedOffset, totalExpectedBytes);
    assert.equal(reconstructed, bigMarkdown);

    // 4. Unknown ID and invalid cursor fail cleanly
    const unknownId = await archiveTool.execute('call-get-404', { action: 'get', id: 999999 }, undefined, undefined, ctxA as any);
    assert.equal(unknownId.isError, true);

    const badCursor = await archiveTool.execute(
      'call-get-bad-cursor',
      { action: 'get', id: archiveId, cursor: 'not-a-valid-cursor!!!' },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(badCursor.isError, true);
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// MINI-001 / MINI-002 / MINI-003: BVA, Prohibited & Security Outcomes
// ============================================================================

test('MINI-001/002/003: BVA, invalid inputs, symlink rejection, oversized payloads, invalid Git commits, and forbidden cross-action fields fail closed with zero DB writes', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-bva' };
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope);
    const nonGitCtx = createOpCtx(fx.dbPath, fx.nonGitDir, scope, { sessionId: 'sess-nongit' });
    const archiveTool = getArchiveTool();

    const validChangeDir = join(fx.repoDir, 'openspec', 'changes', 'valid-bva');
    mkdirSync(validChangeDir, { recursive: true });
    writeFileSync(join(validChangeDir, 'plan.md'), '# Valid\n', 'utf8');

    const emptyDir = join(fx.repoDir, 'openspec', 'changes', 'no-markdown');
    mkdirSync(emptyDir, { recursive: true });
    writeFileSync(join(emptyDir, 'notes.txt'), 'not markdown', 'utf8');

    const symlinkedDir = join(fx.repoDir, 'openspec', 'changes', 'symlink-dir');
    symlinkSync(validChangeDir, symlinkedDir, 'dir');

    const internalSymlinkDir = join(fx.repoDir, 'openspec', 'changes', 'internal-symlink');
    mkdirSync(internalSymlinkDir, { recursive: true });
    writeFileSync(join(internalSymlinkDir, 'plan.md'), '# Plan\n', 'utf8');
    symlinkSync(join(fx.repoDir, 'README.md'), join(internalSymlinkDir, 'evil.md'));

    const oversizedDir = join(fx.repoDir, 'openspec', 'changes', 'oversized-dir');
    mkdirSync(oversizedDir, { recursive: true });
    writeFileSync(join(oversizedDir, 'huge.md'), 'A'.repeat(FOUR_MIB + 10), 'utf8');

    const invalidSaveCases: Array<{ label: string; params: Record<string, unknown>; ctx?: OperationContext; errorPattern?: RegExp }> = [
      // Unknown action
      { label: 'unknown action', params: { action: 'delete' } },
      // Missing summary or whitespace/Unicode-whitespace summary
      { label: 'missing summary', params: { action: 'save', markdown_content: '# X', slug: 's1', commit: fx.commitSha } },
      { label: 'empty summary', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: '   ', commit: fx.commitSha } },
      { label: 'unicode whitespace summary', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: '\u00A0\t\n', commit: fx.commitSha } },
      // Mutual exclusivity of change_dir and markdown_content
      { label: 'neither change_dir nor markdown_content', params: { action: 'save', slug: 's1', summary: 'Valid', commit: fx.commitSha } },
      { label: 'both change_dir and markdown_content', params: { action: 'save', change_dir: validChangeDir, markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha } },
      // Direct mode validation
      { label: 'direct empty markdown_content', params: { action: 'save', markdown_content: '   ', slug: 's1', summary: 'Valid', commit: fx.commitSha } },
      { label: 'direct unicode whitespace markdown_content', params: { action: 'save', markdown_content: '\u00A0', slug: 's1', summary: 'Valid', commit: fx.commitSha } },
      { label: 'direct oversized markdown_content (> 4 MiB)', params: { action: 'save', markdown_content: 'B'.repeat(FOUR_MIB + 1), slug: 's1', summary: 'Valid', commit: fx.commitSha } },
      { label: 'direct missing slug', params: { action: 'save', markdown_content: '# X', summary: 'Valid', commit: fx.commitSha } },
      { label: 'direct unicode whitespace slug', params: { action: 'save', markdown_content: '# X', slug: '\u00A0', summary: 'Valid', commit: fx.commitSha } },
      { label: 'direct traversal slug', params: { action: 'save', markdown_content: '# X', slug: '../escape', summary: 'Valid', commit: fx.commitSha } },
      { label: 'direct leading-dash slug', params: { action: 'save', markdown_content: '# X', slug: '-bad-slug', summary: 'Valid', commit: fx.commitSha } },
      // Planned mode validation
      { label: 'planned missing change_dir', params: { action: 'save', change_dir: join(fx.repoDir, 'does-not-exist'), summary: 'Valid', commit: fx.commitSha } },
      { label: 'planned no markdown files', params: { action: 'save', change_dir: emptyDir, summary: 'Valid', commit: fx.commitSha } },
      { label: 'planned symlinked change_dir', params: { action: 'save', change_dir: symlinkedDir, summary: 'Valid', commit: fx.commitSha } },
      { label: 'planned internal symlink', params: { action: 'save', change_dir: internalSymlinkDir, summary: 'Valid', commit: fx.commitSha } },
      { label: 'planned oversized payload (> 4 MiB)', params: { action: 'save', change_dir: oversizedDir, summary: 'Valid', commit: fx.commitSha } },
      // Timestamps
      { label: 'malformed started_at', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, started_at: 'not-a-date' } },
      { label: 'whitespace finished_at', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, finished_at: '   ' } },
      { label: 'inverted window started_at > finished_at', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, started_at: '2026-09-02 00:00:00', finished_at: '2026-09-01 00:00:00' } },
      // Git commit validation (fail closed with invalid_commit)
      { label: 'missing commit', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid' } },
      { label: 'unicode whitespace commit', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: '\u00A0' }, errorPattern: /invalid_commit|commit/i },
      { label: 'flag injection commit --all', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: '--all' }, errorPattern: /invalid_commit/i },
      { label: 'non-existent commit SHA', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: 'deadbeef' }, errorPattern: /invalid_commit/i },
      { label: 'non-git cwd', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha }, ctx: nonGitCtx, errorPattern: /invalid_commit/i },
      // Forbidden cross-action fields
      { label: 'manual workflow_type on save', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, workflow_type: 'direct' } },
      { label: 'global: true on save', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, global: true } },
      { label: 'manual workflow_type on search', params: { action: 'search', query: 'abc', workflow_type: 'planned' } },
      { label: 'empty query on search', params: { action: 'search', query: '\u00A0' } },
      { label: 'manual workflow_type on get', params: { action: 'get', id: 1, workflow_type: 'planned' } },
      { label: 'non-positive id=0 on get', params: { action: 'get', id: 0 } },
      { label: 'negative id=-1 on get', params: { action: 'get', id: -1 } },
      { label: 'float id=1.5 on get', params: { action: 'get', id: 1.5 } },
      { label: 'invalid workflow_type on list', params: { action: 'list', workflow_type: 'invalid' } },
      { label: 'summary forbidden on reindex', params: { action: 'reindex', summary: 'nope' } },
      { label: 'markdown_content forbidden on reindex', params: { action: 'reindex', markdown_content: '# nope' } },
      { label: 'workflow_type forbidden on reindex', params: { action: 'reindex', workflow_type: 'planned' } },
      { label: 'non-positive id=0 on reindex', params: { action: 'reindex', id: 0 } },
      // MINI-003: prompt_scope & session_ids validation on save and forbidden on non-save actions
      { label: 'invalid prompt_scope enum on save', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, prompt_scope: 'all' }, errorPattern: /invalid_parameter:/i },
      { label: 'whitespace prompt_scope on save', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, prompt_scope: '   ' }, errorPattern: /invalid_parameter:/i },
      { label: 'unicode whitespace prompt_scope on save', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, prompt_scope: '\u00A0' }, errorPattern: /invalid_parameter:/i },
      { label: 'non-string prompt_scope on save', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, prompt_scope: 123 }, errorPattern: /invalid_parameter:/i },
      { label: 'prompt_scope=window combined with session_ids', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, prompt_scope: 'window', session_ids: ['sess-1'] }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids non-array string', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, session_ids: 'sess-1' }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids empty array', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, session_ids: [] }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids non-string element', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, session_ids: [123] }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids empty string element', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, session_ids: [''] }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids ASCII whitespace element', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, session_ids: ['   '] }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids Unicode whitespace element', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, session_ids: ['\u00A0\t\n'] }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids leading whitespace padded', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, session_ids: [' sess-1'] }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids trailing whitespace padded', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, session_ids: ['sess-1 '] }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids duplicate values', params: { action: 'save', markdown_content: '# X', slug: 's1', summary: 'Valid', commit: fx.commitSha, session_ids: ['sess-1', 'sess-1'] }, errorPattern: /invalid_parameter:/i },
      { label: 'prompt_scope forbidden on search', params: { action: 'search', query: 'abc', prompt_scope: 'session' }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids forbidden on search', params: { action: 'search', query: 'abc', session_ids: ['sess-1'] }, errorPattern: /invalid_parameter:/i },
      { label: 'prompt_scope forbidden on get', params: { action: 'get', id: 1, prompt_scope: 'window' }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids forbidden on get', params: { action: 'get', id: 1, session_ids: ['sess-1'] }, errorPattern: /invalid_parameter:/i },
      { label: 'prompt_scope forbidden on list', params: { action: 'list', prompt_scope: 'session' }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids forbidden on list', params: { action: 'list', session_ids: ['sess-1'] }, errorPattern: /invalid_parameter:/i },
      { label: 'prompt_scope forbidden on reindex', params: { action: 'reindex', prompt_scope: 'window' }, errorPattern: /invalid_parameter:/i },
      { label: 'session_ids forbidden on reindex', params: { action: 'reindex', session_ids: ['sess-1'] }, errorPattern: /invalid_parameter:/i },
    ];

    for (const tc of invalidSaveCases) {
      const res = await archiveTool.execute(
        `call-bva-${tc.label}`,
        tc.params as any,
        undefined,
        undefined,
        (tc.ctx ?? opCtx) as any,
      );
      assert.equal(res.isError, true, `Case '${tc.label}' must fail with isError: true`);
      if (tc.errorPattern) {
        assert.match(resultText(res), tc.errorPattern, `Case '${tc.label}' error text mismatch`);
      }
    }

    // Verify ZERO rows were written to workflow_archives or workflow_archive_prompts
    withDatabase(fx.dbPath, (db) => {
      const count = (db.prepare('SELECT COUNT(*) AS c FROM workflow_archives;').get() as any).c;
      assert.equal(count, 0, 'Rejected save calls must leave zero rows in workflow_archives');
      const claimCount = (db.prepare('SELECT COUNT(*) AS c FROM workflow_archive_prompts;').get() as any).c;
      assert.equal(claimCount, 0, 'Rejected save calls must leave zero rows in workflow_archive_prompts');
    });
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// MINI-002: Exclusive 1-to-1 Session-Scoped Prompt Claiming, Child Lease,
//           Multi-Session session_ids, and Cross-Mode Window Exclusivity
// ============================================================================

test('MINI-002: Default session claiming captures pre-window and same-session /reload prompts with sequential 1-to-1 exclusivity and project isolation', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-sess-claim' };
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, { sessionId: 'sess-main-reload' });
    const projectKey = resolveHistoryProjectKey(fx.repoDir);
    const foreignProjectKey = 'git:/foreign/isolated-repo';
    const archiveTool = getArchiveTool();

    let pPreWindow = 0;
    let pInWindow = 0;
    let pPostReloadSameSession = 0;
    let pOtherSession = 0;
    let pForeignProjectSameSession = 0;

    withDatabase(fx.dbPath, (db) => {
      activateSession(db, 'sess-other-same-proj', opCtx.scopeKey, 'normal');

      const insertPrompt = (content: string, pKey: string, sess: string, createdAt: string): number => {
        const msg = createUserMessage(db, { sessionId: sess, projectKey: pKey, content });
        db.prepare('UPDATE user_messages SET created_at = ? WHERE id = ?;').run(createdAt, msg.id);
        return msg.id;
      };

      // Prompts in current session spanning before started_at, inside window, and after finished_at (/reload continuity)
      pPreWindow = insertPrompt('Pre-window prompt', projectKey, opCtx.sessionId, '2026-07-01 07:00:00');
      pInWindow = insertPrompt('In-window prompt', projectKey, opCtx.sessionId, '2026-07-01 10:30:00');
      pPostReloadSameSession = insertPrompt('Post-reload same session prompt', projectKey, opCtx.sessionId, '2026-07-01 12:45:00');
      // Prompt in another session in same project (must NOT be claimed by default session mode)
      pOtherSession = insertPrompt('Other session prompt', projectKey, 'sess-other-same-proj', '2026-07-01 10:20:00');
      // Prompt sharing exact same session_id but belonging to a foreign project (must NOT be claimed)
      pForeignProjectSameSession = insertPrompt('Foreign project prompt', foreignProjectKey, opCtx.sessionId, '2026-07-01 10:25:00');
    });

    // Save 1 (default mode: prompt_scope omitted, session_ids omitted)
    const save1 = await archiveTool.execute(
      'call-sess-1',
      {
        action: 'save',
        markdown_content: '# Task 1\n\nBody.',
        slug: 'sess-claim-1',
        summary: 'First sequential session-scoped archive',
        commit: fx.commitSha,
        started_at: '2026-07-01 10:00:00',
        finished_at: '2026-07-01 11:00:00',
      },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(save1.isError, false, `Unexpected error: ${resultText(save1)}`);
    const d1 = save1.details as any;
    const expectedFirst = [pPreWindow, pInWindow, pPostReloadSameSession];
    assert.deepEqual(d1.linked_prompt_ids, expectedFirst);
    assert.ok(!d1.linked_prompt_ids.includes(pOtherSession));
    assert.ok(!d1.linked_prompt_ids.includes(pForeignProjectSameSession));

    // Verify identical sorted IDs in workflow_archive_prompts, linked_prompt_ids_json, and get detail
    withDatabase(fx.dbPath, (db) => {
      const claimRows = db
        .prepare('SELECT prompt_id FROM workflow_archive_prompts WHERE archive_id = ? ORDER BY prompt_id ASC;')
        .all(d1.id) as Array<{ prompt_id: number }>;
      assert.deepEqual(claimRows.map((r) => r.prompt_id), expectedFirst);

      const archRow = db
        .prepare('SELECT linked_prompt_ids_json FROM workflow_archives WHERE id = ?;')
        .get(d1.id) as { linked_prompt_ids_json: string };
      assert.deepEqual(JSON.parse(archRow.linked_prompt_ids_json), expectedFirst);
    });

    const get1 = await archiveTool.execute('call-sess-get-1', { action: 'get', id: d1.id }, undefined, undefined, opCtx as any);
    assert.equal(get1.isError, false);
    assert.deepEqual((get1.details as any).linked_prompt_ids, expectedFirst);

    // Add 2 new prompts after Save 1 (same session)
    let pNext1 = 0;
    let pNext2 = 0;
    withDatabase(fx.dbPath, (db) => {
      pNext1 = createUserMessage(db, { sessionId: opCtx.sessionId, projectKey, content: 'Second task prompt 1' }).id;
      pNext2 = createUserMessage(db, { sessionId: opCtx.sessionId, projectKey, content: 'Second task prompt 2' }).id;
    });

    // Save 2: claims ONLY the 2 newly added prompts (1-to-1 exclusivity)
    const save2 = await archiveTool.execute(
      'call-sess-2',
      {
        action: 'save',
        markdown_content: '# Task 2\n\nBody.',
        slug: 'sess-claim-2',
        summary: 'Second sequential session-scoped archive',
        commit: fx.secondCommitSha,
      },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(save2.isError, false, `Unexpected error: ${resultText(save2)}`);
    const d2 = save2.details as any;
    assert.deepEqual(d2.linked_prompt_ids, [pNext1, pNext2]);

    // Save 3: no new prompts -> claims [] and inserts zero rows into workflow_archive_prompts
    const save3 = await archiveTool.execute(
      'call-sess-3',
      {
        action: 'save',
        markdown_content: '# Task 3\n\nBody.',
        slug: 'sess-claim-3',
        summary: 'Third sequential archive with no new prompts',
        commit: fx.secondCommitSha,
      },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(save3.isError, false, `Unexpected error: ${resultText(save3)}`);
    const d3 = save3.details as any;
    assert.deepEqual(d3.linked_prompt_ids, []);

    withDatabase(fx.dbPath, (db) => {
      const claims = (
        db
          .prepare('SELECT prompt_id, archive_id FROM workflow_archive_prompts ORDER BY prompt_id ASC;')
          .all() as Array<{ prompt_id: number; archive_id: number }>
      ).map((r) => ({ prompt_id: r.prompt_id, archive_id: r.archive_id }));
      assert.deepEqual(claims, [
        { prompt_id: pPreWindow, archive_id: d1.id },
        { prompt_id: pInWindow, archive_id: d1.id },
        { prompt_id: pPostReloadSameSession, archive_id: d1.id },
        { prompt_id: pNext1, archive_id: d2.id },
        { prompt_id: pNext2, archive_id: d2.id },
      ]);
    });
  } finally {
    fx.cleanup();
  }
});

test('MINI-002: Child lease resolves default prompt claims via invokingParentSessionId, falls back when absent, and honors explicit session_ids override', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-child-claim' };
    const scopeKey = encodeScope(scope);
    const projectKey = resolveHistoryProjectKey(fx.repoDir);
    const archiveTool = getArchiveTool();

    let pParent1 = 0;
    let pParent2 = 0;
    let pOverride1 = 0;
    let pChildOwn = 0;

    withDatabase(fx.dbPath, (db) => {
      activateSession(db, 'sess-parent-lease', scopeKey, 'normal');
      activateSession(db, 'sess-override-target', scopeKey, 'normal');
      activateSession(db, 'sess-child-no-parent', scopeKey, 'child');

      pParent1 = createUserMessage(db, { sessionId: 'sess-parent-lease', projectKey, content: 'Parent prompt 1' }).id;
      pParent2 = createUserMessage(db, { sessionId: 'sess-parent-lease', projectKey, content: 'Parent prompt 2' }).id;
      pOverride1 = createUserMessage(db, { sessionId: 'sess-override-target', projectKey, content: 'Override prompt' }).id;
      pChildOwn = createUserMessage(db, { sessionId: 'sess-child-no-parent', projectKey, content: 'Child own fallback prompt' }).id;
    });

    // 1. Child with invokingParentSessionId claims parent prompts while recording child session_id in workflow_archives
    const childCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, {
      sessionId: 'sess-child-with-parent',
      isChild: true,
      invokingParentSessionId: 'sess-parent-lease',
    });
    const res1 = await archiveTool.execute(
      'call-child-1',
      {
        action: 'save',
        markdown_content: '# Child Archive\n\nBody.',
        slug: 'child-parent-claim',
        summary: 'Child save claiming parent session prompts',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      childCtx as any,
    );
    assert.equal(res1.isError, false, `Unexpected error: ${resultText(res1)}`);
    const d1 = res1.details as any;
    assert.deepEqual(d1.linked_prompt_ids, [pParent1, pParent2]);

    withDatabase(fx.dbPath, (db) => {
      const row = db.prepare('SELECT session_id FROM workflow_archives WHERE id = ?;').get(d1.id) as { session_id: string };
      assert.equal(row.session_id, 'sess-child-with-parent', 'workflow_archives.session_id must record invoking child sessionId');
    });

    // 2. Child with null/empty invokingParentSessionId falls back cleanly to opCtx.sessionId without crashing
    const childNoParentCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, {
      sessionId: 'sess-child-no-parent',
      isChild: true,
      invokingParentSessionId: null,
    });
    const res2 = await archiveTool.execute(
      'call-child-2',
      {
        action: 'save',
        markdown_content: '# Child Fallback\n\nBody.',
        slug: 'child-fallback-claim',
        summary: 'Child save without invokingParentSessionId',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      childNoParentCtx as any,
    );
    assert.equal(res2.isError, false, `Unexpected error: ${resultText(res2)}`);
    assert.deepEqual((res2.details as any).linked_prompt_ids, [pChildOwn]);

    // 3. Explicit session_ids overrides child's default invokingParentSessionId
    let pParent3 = 0;
    withDatabase(fx.dbPath, (db) => {
      pParent3 = createUserMessage(db, { sessionId: 'sess-parent-lease', projectKey, content: 'Parent prompt 3' }).id;
    });
    const res3 = await archiveTool.execute(
      'call-child-3',
      {
        action: 'save',
        markdown_content: '# Child Override\n\nBody.',
        slug: 'child-override-claim',
        summary: 'Child save with explicit session_ids override',
        commit: fx.secondCommitSha,
        session_ids: ['sess-override-target'],
      },
      undefined,
      undefined,
      childCtx as any,
    );
    assert.equal(res3.isError, false, `Unexpected error: ${resultText(res3)}`);
    const d3 = res3.details as any;
    assert.deepEqual(d3.linked_prompt_ids, [pOverride1]);
    assert.ok(!d3.linked_prompt_ids.includes(pParent3));
  } finally {
    fx.cleanup();
  }
});

test('MINI-002: Opt-in session_ids claims unclaimed prompts across listed sessions, ignores unknown sessions, and enforces project isolation', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-multi-sess' };
    const scopeKey = encodeScope(scope);
    const projectKey = resolveHistoryProjectKey(fx.repoDir);
    const foreignProjectKey = 'git:/foreign/multi-sess-other';
    const ctxA = createOpCtx(fx.dbPath, fx.repoDir, scope, { sessionId: 'sess-multi-A' });
    const ctxC = createOpCtx(fx.dbPath, fx.repoDir, scope, { sessionId: 'sess-multi-C' });
    const archiveTool = getArchiveTool();

    let pA1 = 0;
    let pA2 = 0;
    let pB1 = 0;
    let pBForeign = 0;
    let pC1 = 0;

    withDatabase(fx.dbPath, (db) => {
      activateSession(db, 'sess-multi-B', scopeKey, 'normal');
      pA1 = createUserMessage(db, { sessionId: 'sess-multi-A', projectKey, content: 'Session A claimed first' }).id;
    });

    // Claim pA1 first
    const preSave = await archiveTool.execute(
      'call-multi-pre',
      {
        action: 'save',
        markdown_content: '# Pre\n\nBody.',
        slug: 'multi-pre-claim',
        summary: 'Pre-claim pA1',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(preSave.isError, false);
    assert.deepEqual((preSave.details as any).linked_prompt_ids, [pA1]);

    withDatabase(fx.dbPath, (db) => {
      pA2 = createUserMessage(db, { sessionId: 'sess-multi-A', projectKey, content: 'Session A unclaimed' }).id;
      pB1 = createUserMessage(db, { sessionId: 'sess-multi-B', projectKey, content: 'Session B unclaimed' }).id;
      pBForeign = createUserMessage(db, { sessionId: 'sess-multi-B', projectKey: foreignProjectKey, content: 'Session B foreign project' }).id;
      pC1 = createUserMessage(db, { sessionId: 'sess-multi-C', projectKey, content: 'Session C not listed' }).id;
    });

    // Save from ctxC with explicit session_ids including sess-multi-A, sess-multi-B, and an unknown session ID
    const multiSave = await archiveTool.execute(
      'call-multi-save',
      {
        action: 'save',
        markdown_content: '# Multi Session\n\nBody.',
        slug: 'multi-session-claim',
        summary: 'Multi-session opt-in claim',
        commit: fx.secondCommitSha,
        prompt_scope: 'session',
        session_ids: ['sess-multi-A', 'sess-multi-B', 'sess-unknown-never-existed'],
      },
      undefined,
      undefined,
      ctxC as any,
    );
    assert.equal(multiSave.isError, false, `Unexpected error: ${resultText(multiSave)}`);
    const dm = multiSave.details as any;
    assert.deepEqual(dm.linked_prompt_ids, [pA2, pB1]);
    assert.ok(!dm.linked_prompt_ids.includes(pA1));
    assert.ok(!dm.linked_prompt_ids.includes(pBForeign));
    assert.ok(!dm.linked_prompt_ids.includes(pC1));
  } finally {
    fx.cleanup();
  }
});

test('MINI-002: Opt-in prompt_scope=window enforces cross-mode 1-to-1 exclusivity with session mode and global-scope zero-claim isolation', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-cross-mode' };
    const projectKey = resolveHistoryProjectKey(fx.repoDir);
    const foreignProjectKey = 'git:/foreign/cross-mode-repo';
    const ctxW1 = createOpCtx(fx.dbPath, fx.repoDir, scope, { sessionId: 'sess-w1' });
    const ctxW2 = createOpCtx(fx.dbPath, fx.repoDir, scope, { sessionId: 'sess-w2' });
    const archiveTool = getArchiveTool();

    let pW1 = 0;
    let pW2 = 0;
    let pW3 = 0;
    let pW2OutOfWindow = 0;
    let pWForeign = 0;

    withDatabase(fx.dbPath, (db) => {
      const insertPrompt = (content: string, pKey: string, sess: string, createdAt: string): number => {
        const msg = createUserMessage(db, { sessionId: sess, projectKey: pKey, content });
        db.prepare('UPDATE user_messages SET created_at = ? WHERE id = ?;').run(createdAt, msg.id);
        return msg.id;
      };

      pW1 = insertPrompt('W1 in window', projectKey, 'sess-w1', '2026-07-01 10:10:00');
      pW2 = insertPrompt('W2 in window 1', projectKey, 'sess-w2', '2026-07-01 10:20:00');
      pW3 = insertPrompt('W2 in window 2', projectKey, 'sess-w2', '2026-07-01 10:30:00');
      pW2OutOfWindow = insertPrompt('W2 outside window', projectKey, 'sess-w2', '2026-07-01 12:00:00');
      pWForeign = insertPrompt('Foreign in window', foreignProjectKey, 'sess-w1', '2026-07-01 10:15:00');
    });

    // 1. Default session save on sess-w1 claims [pW1]
    const s1 = await archiveTool.execute(
      'call-cm-1',
      {
        action: 'save',
        markdown_content: '# Session W1\n\nBody.',
        slug: 'cm-sess-w1',
        summary: 'Session claim on W1',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctxW1 as any,
    );
    assert.equal(s1.isError, false);
    assert.deepEqual((s1.details as any).linked_prompt_ids, [pW1]);

    // 2. Window save claims remaining unclaimed prompts in window across sessions: [pW2, pW3]
    const s2 = await archiveTool.execute(
      'call-cm-2',
      {
        action: 'save',
        markdown_content: '# Window 1\n\nBody.',
        slug: 'cm-window-1',
        summary: 'Window claim across sessions',
        commit: fx.commitSha,
        started_at: '2026-07-01 10:00:00',
        finished_at: '2026-07-01 11:00:00',
        prompt_scope: 'window',
      },
      undefined,
      undefined,
      ctxW1 as any,
    );
    assert.equal(s2.isError, false);
    assert.deepEqual((s2.details as any).linked_prompt_ids, [pW2, pW3]);
    assert.ok(!(s2.details as any).linked_prompt_ids.includes(pW1));
    assert.ok(!(s2.details as any).linked_prompt_ids.includes(pW2OutOfWindow));
    assert.ok(!(s2.details as any).linked_prompt_ids.includes(pWForeign));

    // 3. Repeated window save claims [] (window-to-window exclusivity)
    const s3 = await archiveTool.execute(
      'call-cm-3',
      {
        action: 'save',
        markdown_content: '# Window 2\n\nBody.',
        slug: 'cm-window-2',
        summary: 'Second window claim must be empty',
        commit: fx.secondCommitSha,
        started_at: '2026-07-01 10:00:00',
        finished_at: '2026-07-01 11:00:00',
        prompt_scope: 'window',
      },
      undefined,
      undefined,
      ctxW1 as any,
    );
    assert.equal(s3.isError, false);
    assert.deepEqual((s3.details as any).linked_prompt_ids, []);

    // 4. Default session save on sess-w2 claims ONLY [pW2OutOfWindow] (window-to-session exclusivity)
    const s4 = await archiveTool.execute(
      'call-cm-4',
      {
        action: 'save',
        markdown_content: '# Session W2\n\nBody.',
        slug: 'cm-sess-w2',
        summary: 'Session claim on W2 excludes window-claimed prompts',
        commit: fx.secondCommitSha,
      },
      undefined,
      undefined,
      ctxW2 as any,
    );
    assert.equal(s4.isError, false);
    assert.deepEqual((s4.details as any).linked_prompt_ids, [pW2OutOfWindow]);

    // 5. Global scope with explicit session_ids or prompt_scope='window' claims zero prompts & retains warning
    const globalCtx = createOpCtx(fx.dbPath, fx.repoDir, { kind: 'global' }, { sessionId: 'sess-global-cm' });
    withDatabase(fx.dbPath, (db) => {
      createUserMessage(db, { sessionId: 'sess-global-cm', projectKey, content: 'Unclaimed prompt for global test' });
    });

    for (const extra of [
      { label: 'global-session-ids', params: { session_ids: ['sess-global-cm'] } },
      { label: 'global-window', params: { prompt_scope: 'window', started_at: '2026-01-01 00:00:00', finished_at: '2026-12-31 23:59:59' } },
    ]) {
      const gRes = await archiveTool.execute(
        `call-${extra.label}`,
        {
          action: 'save',
          markdown_content: `# ${extra.label}\n\nBody.`,
          slug: extra.label,
          summary: `Global scope test ${extra.label}`,
          commit: fx.commitSha,
          ...extra.params,
        },
        undefined,
        undefined,
        globalCtx as any,
      );
      assert.equal(gRes.isError, false, `Unexpected error for ${extra.label}: ${resultText(gRes)}`);
      const gd = gRes.details as any;
      assert.deepEqual(gd.linked_prompt_ids, []);
      assert.ok(Array.isArray(gd.warnings) && gd.warnings.length > 0, `${extra.label} must emit global scope warning`);
      withDatabase(fx.dbPath, (db) => {
        const c = (db.prepare('SELECT COUNT(*) AS c FROM workflow_archive_prompts WHERE archive_id = ?;').get(gd.id) as any).c;
        assert.equal(c, 0, `${extra.label} must insert zero workflow_archive_prompts rows`);
      });
    }
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// MINI-002: Exclusive 1-to-1 Session & Child-Session Memory Claiming
// ============================================================================

test('MINI-002: Session mode claims root, direct child (parent_session_id & invoking_parent_session_id), and multi-hop grandchild memories 1-to-1 while excluding unrelated, foreign, deleted, and superseded rows', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-mem-claim' };
    const foreignScope: Scope = { kind: 'project', project: 'proj-mem-foreign' };
    const scopeKey = encodeScope(scope);
    const foreignScopeKey = encodeScope(foreignScope);
    const rootCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, { sessionId: 'sess-root-mc' });
    const archiveTool = getArchiveTool();

    let mRoot = 0;
    let mChildDirect = 0;
    let mChildLegacyParentRef = 0;
    let mGrandchild = 0;
    let mUnrelated = 0;
    let mForeign = 0;
    let mDeleted = 0;
    let mSuperseded = 0;

    withDatabase(fx.dbPath, (db) => {
      // Direct child linked via sessions.parent_session_id
      activateSession(db, 'sess-child-direct', scopeKey, 'child', 'sess-root-mc');
      // Closed/pre-v5 child without sessions.parent_session_id, linked only via memories.invoking_parent_session_id
      activateSession(db, 'sess-child-legacy', scopeKey, 'child');
      // Multi-hop grandchild: root -> sess-child-direct -> sess-grandchild
      activateSession(db, 'sess-grandchild', scopeKey, 'child', 'sess-child-direct');
      // Unrelated session in same project
      activateSession(db, 'sess-unrelated', scopeKey, 'normal');
      // Foreign project session
      activateSession(db, 'sess-foreign-mc', foreignScopeKey, 'normal');

      mRoot = createMemory(db, {
        scopeKey,
        title: 'Root Memory',
        content: 'Created in root session',
        type: 'decision',
        sessionId: 'sess-root-mc',
      }).id;

      mChildDirect = createMemory(db, {
        scopeKey,
        title: 'Direct Child Memory',
        content: 'Created by direct child',
        type: 'note',
        sessionId: 'sess-child-direct',
        invokingParentSessionId: 'sess-root-mc',
      }).id;

      mChildLegacyParentRef = createMemory(db, {
        scopeKey,
        title: 'Legacy Child Memory',
        content: 'Linked via invoking_parent_session_id only',
        type: 'note',
        sessionId: 'sess-child-legacy',
        invokingParentSessionId: 'sess-root-mc',
      }).id;
      db.prepare("UPDATE sessions SET status = 'closed', closed_at = datetime('now') WHERE id = 'sess-child-legacy';").run();

      mGrandchild = createMemory(db, {
        scopeKey,
        title: 'Grandchild Memory',
        content: 'Created two hops down',
        type: 'lesson',
        sessionId: 'sess-grandchild',
        invokingParentSessionId: 'sess-child-direct',
      }).id;

      mUnrelated = createMemory(db, {
        scopeKey,
        title: 'Unrelated Session Memory',
        content: 'Must not be claimed',
        type: 'note',
        sessionId: 'sess-unrelated',
      }).id;

      mForeign = createMemory(db, {
        scopeKey: foreignScopeKey,
        title: 'Foreign Scope Memory',
        content: 'Must not be claimed',
        type: 'note',
        sessionId: 'sess-foreign-mc',
      }).id;

      mDeleted = createMemory(db, {
        scopeKey,
        title: 'Deleted Root Memory',
        content: 'Soft deleted',
        type: 'note',
        sessionId: 'sess-root-mc',
      }).id;
      softDeleteMemory(db, mDeleted, scopeKey);

      mSuperseded = createMemory(db, {
        scopeKey,
        title: 'Superseded Root Memory',
        content: 'Already deprecated',
        type: 'note',
        sessionId: 'sess-root-mc',
      }).id;
      db.prepare("UPDATE memories SET superseded_at = datetime('now') WHERE id = ?;").run(mSuperseded);
    });

    const saveRes = await archiveTool.execute(
      'call-mc-session',
      {
        action: 'save',
        markdown_content: '# Session Memory Claim\n\nBody.',
        slug: 'session-mem-claim',
        summary: 'Claim root, child, and grandchild active memories 1-to-1',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      rootCtx as any,
    );

    assert.equal(saveRes.isError, false, `Unexpected error: ${resultText(saveRes)}`);
    const d = saveRes.details as any;
    const expectedIds = [mRoot, mChildDirect, mChildLegacyParentRef, mGrandchild].sort((a, b) => a - b);
    assert.deepEqual(d.linked_memory_ids, expectedIds);
    assert.ok(!d.linked_memory_ids.includes(mUnrelated));
    assert.ok(!d.linked_memory_ids.includes(mForeign));
    assert.ok(!d.linked_memory_ids.includes(mDeleted));
    assert.ok(!d.linked_memory_ids.includes(mSuperseded));

    withDatabase(fx.dbPath, (db) => {
      const rows = db
        .prepare('SELECT memory_id FROM workflow_archive_memories WHERE archive_id = ? ORDER BY memory_id ASC;')
        .all(d.id) as Array<{ memory_id: number }>;
      assert.deepEqual(rows.map((r) => r.memory_id), expectedIds);
    });
  } finally {
    fx.cleanup();
  }
});

test('MINI-002: Memory claiming enforces 1-to-1 exclusivity across repeated session saves and cross-mode session <-> window saves', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-mem-excl' };
    const scopeKey = encodeScope(scope);
    const ctx1 = createOpCtx(fx.dbPath, fx.repoDir, scope, { sessionId: 'sess-excl-1' });
    const ctx2 = createOpCtx(fx.dbPath, fx.repoDir, scope, { sessionId: 'sess-excl-2' });
    const archiveTool = getArchiveTool();

    let m1 = 0;
    let m2 = 0;
    let m3 = 0;
    let m4 = 0;

    withDatabase(fx.dbPath, (db) => {
      const insertAt = (title: string, sess: string, ts: string): number => {
        const m = createMemory(db, { scopeKey, title, content: title, type: 'note', sessionId: sess });
        db.prepare('UPDATE memories SET created_at = ?, updated_at = ? WHERE id = ?;').run(ts, ts, m.id);
        return m.id;
      };
      m1 = insertAt('S1 First', 'sess-excl-1', '2026-07-01 10:10:00');
      m2 = insertAt('S2 InWindow', 'sess-excl-2', '2026-07-01 10:20:00');
      m3 = insertAt('S2 OutOfWindow', 'sess-excl-2', '2026-07-01 12:30:00');
    });

    // 1. First session save on sess-excl-1 claims [m1]
    const r1 = await archiveTool.execute(
      'call-excl-1',
      {
        action: 'save',
        markdown_content: '# Excl 1\n\nBody.',
        slug: 'excl-1',
        summary: 'Claim m1 in session 1',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctx1 as any,
    );
    assert.equal(r1.isError, false);
    assert.deepEqual((r1.details as any).linked_memory_ids, [m1]);

    // 2. Second session save on sess-excl-1 claims [] (no re-claim)
    const r2 = await archiveTool.execute(
      'call-excl-2',
      {
        action: 'save',
        markdown_content: '# Excl 2\n\nBody.',
        slug: 'excl-2',
        summary: 'No duplicate claim on second session save',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctx1 as any,
    );
    assert.equal(r2.isError, false);
    assert.deepEqual((r2.details as any).linked_memory_ids, []);

    // 3. New memory m4 in sess-excl-1 is claimed exclusively by third save
    withDatabase(fx.dbPath, (db) => {
      m4 = createMemory(db, { scopeKey, title: 'S1 New', content: 'New', type: 'note', sessionId: 'sess-excl-1' }).id;
    });
    const r3 = await archiveTool.execute(
      'call-excl-3',
      {
        action: 'save',
        markdown_content: '# Excl 3\n\nBody.',
        slug: 'excl-3',
        summary: 'Claim only newly created m4',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctx1 as any,
    );
    assert.equal(r3.isError, false);
    assert.deepEqual((r3.details as any).linked_memory_ids, [m4]);

    // 4. Window save covering [10:00, 11:00] claims ONLY [m2] (m1 already claimed by session save)
    const r4 = await archiveTool.execute(
      'call-excl-4',
      {
        action: 'save',
        markdown_content: '# Excl Window\n\nBody.',
        slug: 'excl-window',
        summary: 'Window claim excludes session-claimed m1',
        commit: fx.secondCommitSha,
        prompt_scope: 'window',
        started_at: '2026-07-01 10:00:00',
        finished_at: '2026-07-01 11:00:00',
      },
      undefined,
      undefined,
      ctx1 as any,
    );
    assert.equal(r4.isError, false);
    assert.deepEqual((r4.details as any).linked_memory_ids, [m2]);

    // 5. Session save on sess-excl-2 claims ONLY [m3] (m2 already claimed by window save)
    const r5 = await archiveTool.execute(
      'call-excl-5',
      {
        action: 'save',
        markdown_content: '# Excl S2\n\nBody.',
        slug: 'excl-s2',
        summary: 'Session save excludes window-claimed m2',
        commit: fx.secondCommitSha,
      },
      undefined,
      undefined,
      ctx2 as any,
    );
    assert.equal(r5.isError, false);
    assert.deepEqual((r5.details as any).linked_memory_ids, [m3]);
  } finally {
    fx.cleanup();
  }
});

test('MINI-002: Child caller without session_ids resolves claims to invokingParentSessionId and explicit session_ids claims across listed sessions and descendants', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-child-caller' };
    const scopeKey = encodeScope(scope);
    const archiveTool = getArchiveTool();

    withDatabase(fx.dbPath, (db) => {
      activateSession(db, 'sess-parent-cc', scopeKey, 'normal');
      activateSession(db, 'sess-child-caller', scopeKey, 'child', 'sess-parent-cc');
      activateSession(db, 'sess-sibling-child', scopeKey, 'child', 'sess-parent-cc');
      activateSession(db, 'sess-other-A', scopeKey, 'normal');
      activateSession(db, 'sess-other-A-child', scopeKey, 'child', 'sess-other-A');
      activateSession(db, 'sess-other-B', scopeKey, 'normal');
      activateSession(db, 'sess-unlisted-C', scopeKey, 'normal');
    });

    const childCallerCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, {
      sessionId: 'sess-child-caller',
      isChild: true,
      invokingParentSessionId: 'sess-parent-cc',
    });

    let mParent = 0;
    let mSibling = 0;
    let mA = 0;
    let mAChild = 0;
    let mB = 0;
    let mC = 0;

    withDatabase(fx.dbPath, (db) => {
      mParent = createMemory(db, { scopeKey, title: 'Parent', content: 'P', type: 'note', sessionId: 'sess-parent-cc' }).id;
      mSibling = createMemory(db, {
        scopeKey,
        title: 'Sibling',
        content: 'S',
        type: 'note',
        sessionId: 'sess-sibling-child',
        invokingParentSessionId: 'sess-parent-cc',
      }).id;
      mA = createMemory(db, { scopeKey, title: 'Other A', content: 'A', type: 'note', sessionId: 'sess-other-A' }).id;
      mAChild = createMemory(db, {
        scopeKey,
        title: 'Other A Child',
        content: 'AC',
        type: 'note',
        sessionId: 'sess-other-A-child',
        invokingParentSessionId: 'sess-other-A',
      }).id;
      mB = createMemory(db, { scopeKey, title: 'Other B', content: 'B', type: 'note', sessionId: 'sess-other-B' }).id;
      mC = createMemory(db, { scopeKey, title: 'Unlisted C', content: 'C', type: 'note', sessionId: 'sess-unlisted-C' }).id;
    });

    // Child caller without session_ids claims parent + sibling descendant memories
    const childSave = await archiveTool.execute(
      'call-cc-1',
      {
        action: 'save',
        markdown_content: '# Child Caller\n\nBody.',
        slug: 'child-caller-claim',
        summary: 'Child caller resolves claims to invokingParentSessionId',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      childCallerCtx as any,
    );
    assert.equal(childSave.isError, false, `Unexpected error: ${resultText(childSave)}`);
    assert.deepEqual((childSave.details as any).linked_memory_ids, [mParent, mSibling].sort((a, b) => a - b));

    // Explicit session_ids claims across listed sessions and their descendants, excluding unlisted C
    const multiSave = await archiveTool.execute(
      'call-cc-multi',
      {
        action: 'save',
        markdown_content: '# Multi Session Memories\n\nBody.',
        slug: 'multi-session-mem-claim',
        summary: 'Explicit session_ids claims listed sessions and descendants',
        commit: fx.secondCommitSha,
        prompt_scope: 'session',
        session_ids: ['sess-other-A', 'sess-other-B'],
      },
      undefined,
      undefined,
      childCallerCtx as any,
    );
    assert.equal(multiSave.isError, false, `Unexpected error: ${resultText(multiSave)}`);
    const ids = (multiSave.details as any).linked_memory_ids;
    assert.deepEqual(ids, [mA, mAChild, mB].sort((a, b) => a - b));
    assert.ok(!ids.includes(mC));
  } finally {
    fx.cleanup();
  }
});

test('MINI-002: Synthetic parent_session_id cycle terminates cleanly, window+session_ids is rejected, and schema descriptions document memory claiming', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-cycle' };
    const scopeKey = encodeScope(scope);
    const ctxA = createOpCtx(fx.dbPath, fx.repoDir, scope, { sessionId: 'sess-cyc-A' });
    const archiveTool = getArchiveTool();

    // Verify schema descriptions document both prompt and memory claiming
    const props = (archiveTool.parameters as any).properties;
    assert.match(props.prompt_scope.description, /memor/i, 'prompt_scope description must document memory claiming');
    assert.match(props.session_ids.description, /memor/i, 'session_ids description must document memory claiming');

    // Reject session_ids combined with prompt_scope: 'window'
    const badCombo = await archiveTool.execute(
      'call-cyc-bad',
      {
        action: 'save',
        markdown_content: '# Bad Combo\n\nBody.',
        slug: 'bad-combo',
        summary: 'Must reject window + session_ids',
        commit: fx.commitSha,
        prompt_scope: 'window',
        session_ids: ['sess-cyc-A'],
      },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(badCombo.isError, true);
    assert.match(resultText(badCombo), /invalid_parameter/);

    // Synthetic cycle: sess-cyc-A <-> sess-cyc-B
    let mA = 0;
    let mB = 0;
    withDatabase(fx.dbPath, (db) => {
      activateSession(db, 'sess-cyc-B', scopeKey, 'child', 'sess-cyc-A');
      db.prepare("UPDATE sessions SET parent_session_id = 'sess-cyc-B' WHERE id = 'sess-cyc-A';").run();

      mA = createMemory(db, { scopeKey, title: 'Cycle A', content: 'A', type: 'note', sessionId: 'sess-cyc-A' }).id;
      mB = createMemory(db, { scopeKey, title: 'Cycle B', content: 'B', type: 'note', sessionId: 'sess-cyc-B' }).id;
    });

    const cycRes = await archiveTool.execute(
      'call-cyc-ok',
      {
        action: 'save',
        markdown_content: '# Cycle Safe\n\nBody.',
        slug: 'cycle-safe',
        summary: 'Cycle in sessions.parent_session_id must terminate cleanly',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctxA as any,
    );
    assert.equal(cycRes.isError, false, `Unexpected error: ${resultText(cycRes)}`);
    assert.deepEqual((cycRes.details as any).linked_memory_ids, [mA, mB].sort((a, b) => a - b));
  } finally {
    fx.cleanup();
  }
});

test('Planned archive auto-claims prompts and memories from flow.json.sessions plus current session (and respects explicit session_ids override)', async () => {
  const fx = createArchiveFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-flow-sessions' };
    const scopeKey = encodeScope(scope);
    const projectKey = resolveHistoryProjectKey(fx.repoDir);
    const ctxArchiver = createOpCtx(fx.dbPath, fx.repoDir, scope, { sessionId: 'sess-flow-3' });
    const archiveTool = getArchiveTool();

    const changeDir = join(fx.repoDir, 'openspec', 'changes', 'rotated-change');
    mkdirSync(changeDir, { recursive: true });
    writeFileSync(join(changeDir, 'plan.md'), '# Rotated Change\n', 'utf8');
    writeFileSync(
      join(changeDir, 'flow.json'),
      JSON.stringify({
        version: 1,
        slug: 'rotated-change',
        sessions: ['sess-flow-1', 'sess-flow-2'],
        authorization: { at: '2026-08-01T10:00:00.000Z' },
      }),
      'utf8',
    );

    let m1 = 0;
    let m2Child = 0;
    let m3 = 0;
    let mUnrelated = 0;
    let p1 = 0;
    let p2 = 0;
    let p3 = 0;
    let pUnrelated = 0;

    withDatabase(fx.dbPath, (db) => {
      activateSession(db, 'sess-flow-1', scopeKey, 'normal', null);
      activateSession(db, 'sess-flow-2', scopeKey, 'normal', null);
      activateSession(db, 'sess-flow-2-child', scopeKey, 'child', 'sess-flow-2');
      activateSession(db, 'sess-flow-3', scopeKey, 'normal', null);
      activateSession(db, 'sess-unrelated', scopeKey, 'normal', null);

      m1 = createMemory(db, { scopeKey, title: 'M1', content: 'from sess-1', type: 'note', sessionId: 'sess-flow-1' }).id;
      m2Child = createMemory(db, { scopeKey, title: 'M2 child', content: 'from child of sess-2', type: 'note', sessionId: 'sess-flow-2-child' }).id;
      m3 = createMemory(db, { scopeKey, title: 'M3', content: 'from archiver sess-3', type: 'note', sessionId: 'sess-flow-3' }).id;
      mUnrelated = createMemory(db, { scopeKey, title: 'Unrelated', content: 'from unrelated', type: 'note', sessionId: 'sess-unrelated' }).id;

      p1 = createUserMessage(db, { projectKey, sessionId: 'sess-flow-1', content: 'prompt from sess 1' }).id;
      p2 = createUserMessage(db, { projectKey, sessionId: 'sess-flow-2', content: 'prompt from sess 2' }).id;
      p3 = createUserMessage(db, { projectKey, sessionId: 'sess-flow-3', content: 'prompt from sess 3' }).id;
      pUnrelated = createUserMessage(db, { projectKey, sessionId: 'sess-unrelated', content: 'prompt from unrelated' }).id;
    });

    const saveRes = await archiveTool.execute(
      'call-flow-auto',
      {
        action: 'save',
        change_dir: changeDir,
        summary: 'Planned archive auto-merges flow.json.sessions with current session',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      ctxArchiver as any,
    );
    assert.equal(saveRes.isError, false, `Unexpected error: ${resultText(saveRes)}`);
    assert.deepEqual((saveRes.details as any).linked_memory_ids, [m1, m2Child, m3].sort((a, b) => a - b));
    assert.deepEqual((saveRes.details as any).linked_prompt_ids, [p1, p2, p3].sort((a, b) => a - b));
    assert.ok(!(saveRes.details as any).linked_memory_ids.includes(mUnrelated));
    assert.ok(!(saveRes.details as any).linked_prompt_ids.includes(pUnrelated));
  } finally {
    fx.cleanup();
  }
});
