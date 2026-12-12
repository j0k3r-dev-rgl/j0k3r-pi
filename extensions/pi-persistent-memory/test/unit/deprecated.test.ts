import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { withDatabase } from '../../src/storage/db.ts';
import { initSchema } from '../../src/storage/schema.ts';
import { activateSession } from '../../src/storage/session-store.ts';
import {
  createMemory,
  replaceMemory,
  softDeleteMemory,
  restoreMemory,
  publishValidatedChunks,
  markPendingReason,
} from '../../src/storage/memory-store.ts';
import { encodeScope } from '../../src/identity.ts';
import type { Scope } from '../../src/types.ts';
import { createMemoryTools, TOOL_NAMES } from '../../src/tools/index.ts';
import type { OperationContext } from '../../src/tools/types.ts';
import { formatSuccessResult, MAX_TOOL_RESULT_BYTES } from '../../src/tools/result-helper.ts';
import { getDeprecatedMemoryDetail } from '../../src/deprecated/service.ts';
import { ActivationDiagnostics } from '../../src/diagnostics/activation.ts';
import { E5ClientError, CANONICAL_MODEL, CANONICAL_REVISION } from '../../src/client/e5-client.ts';
import type { HealthStatus, ValidatedEmbeddingResult } from '../../src/client/types.ts';
import { OfflineE5Client } from '../fixtures/offline-e5.ts';

function resultText(result: any): string {
  return String(result?.content?.[0]?.text ?? '');
}

function assertUnderBudget(result: any, label: string): void {
  const bytes = Buffer.byteLength(JSON.stringify(result), 'utf8');
  assert.ok(bytes <= MAX_TOOL_RESULT_BYTES, `${label} exceeded ${MAX_TOOL_RESULT_BYTES} bytes: got ${bytes}`);
}

class ControllableE5Client extends OfflineE5Client {
  mode: 'ok' | 'unavailable' | 'aborted' = 'ok';

  override async health(): Promise<HealthStatus> {
    if (this.mode === 'unavailable') {
      throw new E5ClientError('unavailable', 'service_unavailable', 'E5 service offline');
    }
    return super.health();
  }

  override async embedPassage(input: string | string[], signal?: AbortSignal): Promise<ValidatedEmbeddingResult> {
    if (signal?.aborted || this.mode === 'aborted') {
      throw new E5ClientError('cancelled', 'caller_cancelled', 'Cancelled by caller');
    }
    if (this.mode === 'unavailable') {
      throw new E5ClientError('unavailable', 'service_unavailable', 'E5 service offline');
    }
    const text = Array.isArray(input) ? input.join('\n') : input;
    return this.makeVector(text);
  }

  override async embedQuery(input: string, signal?: AbortSignal): Promise<ValidatedEmbeddingResult> {
    if (signal?.aborted || this.mode === 'aborted') {
      throw new E5ClientError('cancelled', 'caller_cancelled', 'Cancelled by caller');
    }
    if (this.mode === 'unavailable') {
      throw new E5ClientError('unavailable', 'service_unavailable', 'E5 service offline');
    }
    return this.makeVector(input);
  }

  private makeVector(text: string): ValidatedEmbeddingResult {
    const lower = text.toLowerCase();
    const vec = new Array<number>(384).fill(0);
    if (lower.includes('deprecated_only_token_xyz')) vec[1] = 1;
    else if (lower.includes('active_only_token_abc')) vec[2] = 1;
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

interface Fixture {
  rootDir: string;
  repoDir: string;
  dbPath: string;
  commitSha: string;
  secondCommitSha: string;
  cleanup: () => void;
}

function createFixture(): Fixture {
  const rootDir = mkdtempSync(join(tmpdir(), 'pi-memory-deprecated-test-'));
  const repoDir = join(rootDir, 'repo');
  const dbPath = join(rootDir, 'memories.db');
  mkdirSync(repoDir, { recursive: true });

  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Deprecated Tester'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'tester@example.com'], { cwd: repoDir, stdio: 'ignore' });

  writeFileSync(join(repoDir, 'README.md'), '# Deprecated Test\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });
  const commitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();

  writeFileSync(join(repoDir, 'NOTES.md'), 'v2\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'second'], { cwd: repoDir, stdio: 'ignore' });
  const secondCommitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();

  withDatabase(dbPath, (db) => {
    initSchema(db);
  });

  return {
    rootDir,
    repoDir,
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
  options?: { sessionId?: string; client?: OfflineE5Client },
): OperationContext {
  const sessionId = options?.sessionId ?? 'sess-dep-1';
  const scopeKey = encodeScope(scope);
  withDatabase(dbPath, (db) => {
    activateSession(db, sessionId, scopeKey, 'normal');
  });
  return {
    sessionId,
    scope,
    scopeKey,
    isChild: false,
    cwd,
    signal: new AbortController().signal,
    assertActive: () => {},
    dbPath,
    client: options?.client ?? new ControllableE5Client(),
  };
}

function getTool(name: string) {
  const tool = createMemoryTools().find((t) => t.name === name);
  assert.ok(tool, `Tool ${name} must be registered`);
  return tool;
}

// ============================================================================
// MINI-003: Immutability, Deprecation Chaining on memory_save, and Exclusions
// ============================================================================

test('MINI-003: Updating an unclaimed memory stays in-place while updating an archive-claimed memory creates an immutable deprecation chain', async () => {
  const fx = createFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-chain-basic' };
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope);
    const saveTool = getTool('memory_save');
    const archiveTool = getTool('memory_archive');

    // 1. Unclaimed memory update by id and topic_key stays in-place
    const sUnclaimed = await saveTool.execute(
      'c-1',
      { action: 'save', title: 'Unclaimed v1', content: 'Initial unclaimed body', type: 'note', topic_key: 'topic/unclaimed' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(sUnclaimed.isError, false);
    const unclaimedId = (sUnclaimed.details as any).id;
    assert.equal((sUnclaimed.details as any).superseded_memory_id, undefined);

    const sUnclaimedUpdate = await saveTool.execute(
      'c-2',
      { action: 'save', id: unclaimedId, title: 'Unclaimed v2', content: 'Updated in-place body', type: 'note', topic_key: 'topic/unclaimed' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(sUnclaimedUpdate.isError, false);
    assert.equal((sUnclaimedUpdate.details as any).id, unclaimedId);
    assert.equal((sUnclaimedUpdate.details as any).superseded_memory_id, undefined);
    withDatabase(fx.dbPath, (db) => {
      const row = db.prepare('SELECT content_version, superseded_at, superseded_by FROM memories WHERE id = ?;').get(unclaimedId) as any;
      assert.equal(row.content_version, 2);
      assert.equal(row.superseded_at, null);
      assert.equal(row.superseded_by, null);
    });

    // 2. Archive-claimed memory update by id preserves old row immutably and chains to new active row
    const sV1 = await saveTool.execute(
      'c-3',
      { action: 'save', title: 'Auth Decision v1', content: 'Use session cookies', type: 'decision', topic_key: 'arch/auth' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(sV1.isError, false);
    const v1Id = (sV1.details as any).id;

    // Claim v1 in Archive 1
    const arch1 = await archiveTool.execute(
      'c-arch-1',
      {
        action: 'save',
        markdown_content: '# Archive 1\n\nClaim v1.',
        slug: 'claim-v1',
        summary: 'Archive claiming Auth Decision v1',
        commit: fx.commitSha,
      },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(arch1.isError, false);
    assert.ok((arch1.details as any).linked_memory_ids.includes(v1Id));

    let v1Snapshot: any;
    withDatabase(fx.dbPath, (db) => {
      v1Snapshot = db.prepare('SELECT * FROM memories WHERE id = ?;').get(v1Id);
    });

    // Update v1 by id -> must create new row v2 and mark v1 superseded
    const sV2 = await saveTool.execute(
      'c-4',
      { action: 'save', id: v1Id, title: 'Auth Decision v2', content: 'Use OAuth2 PKCE tokens', type: 'decision', topic_key: 'arch/auth' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(sV2.isError, false, `Unexpected error: ${resultText(sV2)}`);
    const v2Id = (sV2.details as any).id;
    assert.notEqual(v2Id, v1Id);
    assert.equal((sV2.details as any).superseded_memory_id, v1Id);
    assert.match(resultText(sV2), new RegExp(`Superseded: \\[${v1Id}\\]`));
    assertUnderBudget(sV2, 'memory_save deprecation response');

    withDatabase(fx.dbPath, (db) => {
      const v1After = db.prepare('SELECT * FROM memories WHERE id = ?;').get(v1Id) as any;
      // Immutable columns byte-for-byte unchanged
      assert.equal(v1After.title, v1Snapshot.title);
      assert.equal(v1After.content, v1Snapshot.content);
      assert.equal(v1After.type, v1Snapshot.type);
      assert.equal(v1After.topic_key, v1Snapshot.topic_key);
      assert.equal(v1After.content_version, v1Snapshot.content_version);
      assert.equal(v1After.created_at, v1Snapshot.created_at);
      assert.equal(v1After.updated_at, v1Snapshot.updated_at);
      assert.equal(v1After.session_id, v1Snapshot.session_id);
      assert.ok(typeof v1After.superseded_at === 'string' && v1After.superseded_at.length > 0);
      assert.equal(v1After.superseded_by, v2Id);

      // Old row removed from chunks, memory_vectors, and memory_fts
      const oldChunks = (db.prepare('SELECT COUNT(*) AS c FROM chunks WHERE memory_id = ?;').get(v1Id) as any).c;
      assert.equal(oldChunks, 0, 'Deprecated row must have 0 chunks');
      const oldFts = db.prepare("SELECT rowid FROM memory_fts WHERE memory_fts MATCH 'cookies';").all() as Array<{ rowid: number }>;
      assert.ok(!oldFts.some((r) => r.rowid === v1Id), 'Deprecated row must be removed from memory_fts');

      // New active row v2
      const v2Row = db.prepare('SELECT * FROM memories WHERE id = ?;').get(v2Id) as any;
      assert.equal(v2Row.title, 'Auth Decision v2');
      assert.equal(v2Row.content, 'Use OAuth2 PKCE tokens');
      assert.equal(v2Row.topic_key, 'arch/auth');
      assert.equal(v2Row.content_version, 1);
      assert.equal(v2Row.deleted_at, null);
      assert.equal(v2Row.superseded_at, null);
      assert.equal(v2Row.superseded_by, null);
      assert.equal(v2Row.indexing_status, 'indexed');
    });
  } finally {
    fx.cleanup();
  }
});

test('MINI-003: Multi-version v1 -> v2 -> v3 chain via topic_key succeeds without unique-index violation and rejects mutations on superseded rows', async () => {
  const fx = createFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-multi-ver' };
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope);
    const saveTool = getTool('memory_save');
    const deleteTool = getTool('memory_delete');
    const restoreTool = getTool('memory_restore');
    const archiveTool = getTool('memory_archive');

    // v1 saved & claimed in Archive 1
    const r1 = await saveTool.execute(
      'mv-1',
      { action: 'save', title: 'Storage v1', content: 'JSON flat files', type: 'decision', topic_key: 'arch/storage' },
      undefined,
      undefined,
      opCtx as any,
    );
    const v1Id = (r1.details as any).id;
    const a1 = await archiveTool.execute(
      'mv-a1',
      { action: 'save', markdown_content: '# A1', slug: 'a1', summary: 'Claim storage v1', commit: fx.commitSha },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(a1.isError, false);

    // v2 saved via topic_key (supersedes v1) & claimed in Archive 2
    const r2 = await saveTool.execute(
      'mv-2',
      { action: 'save', title: 'Storage v2', content: 'SQLite WAL', type: 'decision', topic_key: 'arch/storage' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(r2.isError, false);
    const v2Id = (r2.details as any).id;
    assert.equal((r2.details as any).superseded_memory_id, v1Id);

    const a2 = await archiveTool.execute(
      'mv-a2',
      { action: 'save', markdown_content: '# A2', slug: 'a2', summary: 'Claim storage v2', commit: fx.secondCommitSha },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(a2.isError, false);

    // v3 saved via topic_key (supersedes v2)
    const r3 = await saveTool.execute(
      'mv-3',
      { action: 'save', title: 'Storage v3', content: 'SQLite WAL + sqlite-vec', type: 'decision', topic_key: 'arch/storage' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(r3.isError, false);
    const v3Id = (r3.details as any).id;
    assert.equal((r3.details as any).superseded_memory_id, v2Id);

    withDatabase(fx.dbPath, (db) => {
      const m1 = db.prepare('SELECT superseded_at, superseded_by FROM memories WHERE id = ?;').get(v1Id) as any;
      const m2 = db.prepare('SELECT superseded_at, superseded_by FROM memories WHERE id = ?;').get(v2Id) as any;
      const m3 = db.prepare('SELECT superseded_at, superseded_by FROM memories WHERE id = ?;').get(v3Id) as any;
      assert.ok(m1.superseded_at);
      assert.equal(m1.superseded_by, v2Id);
      assert.ok(m2.superseded_at);
      assert.equal(m2.superseded_by, v3Id);
      assert.equal(m3.superseded_at, null);
      assert.equal(m3.superseded_by, null);
    });

    // Prohibited mutations on superseded v1: update, delete, restore, replaceMemory, publishValidatedChunks, markPendingReason
    const forkAttempt = await saveTool.execute(
      'mv-fork',
      { action: 'save', id: v1Id, title: 'Fork Attempt', content: 'Must fail', type: 'decision' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(forkAttempt.isError, true);
    assert.match(resultText(forkAttempt), /target_superseded:/);

    const delAttempt = await deleteTool.execute(
      'mv-del',
      { id: v1Id, owner_scope: 'project' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(delAttempt.isError, true);
    assert.match(resultText(delAttempt), /target_superseded:/);

    const resAttempt = await restoreTool.execute(
      'mv-res',
      { id: v1Id, owner_scope: 'project' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(resAttempt.isError, true);
    assert.match(resultText(resAttempt), /target_superseded:/);

    withDatabase(fx.dbPath, (db) => {
      assert.throws(() => {
        replaceMemory(db, v1Id, {
          scopeKey: opCtx.scopeKey,
          title: 'X',
          content: 'Y',
          type: 'note',
          sessionId: opCtx.sessionId,
        });
      }, /target_superseded:/);

      assert.throws(() => {
        softDeleteMemory(db, v1Id, opCtx.scopeKey);
      }, /target_superseded:/);

      assert.throws(() => {
        restoreMemory(db, v1Id, opCtx.scopeKey);
      }, /target_superseded:/);

      assert.throws(() => {
        publishValidatedChunks(
          db,
          v1Id,
          1,
          { model_id: CANONICAL_MODEL, model_revision: CANONICAL_REVISION, dimensions: 384, normalized: 1 },
          [{ chunk_index: 0, chunk_text: 'x', start_char: 0, end_char: 1, token_count: 1, vector: new Array(384).fill(0.01) }],
        );
      });

      assert.equal(markPendingReason(db, v1Id, 1, 'should-not-mark'), false);

      // Confirm v1 chain pointer was NOT mutated by any failed attempt
      const m1After = db.prepare('SELECT title, superseded_by FROM memories WHERE id = ?;').get(v1Id) as any;
      assert.equal(m1After.title, 'Storage v1');
      assert.equal(m1After.superseded_by, v2Id);
    });
  } finally {
    fx.cleanup();
  }
});

test('MINI-003: Embedding failure/cancellation after deprecation commit leaves new active row committed/pending and preserves superseded_memory_id', async () => {
  const fx = createFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-e5-fail' };
    const client = new ControllableE5Client();
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, { client });
    const saveTool = getTool('memory_save');
    const archiveTool = getTool('memory_archive');

    const r1 = await saveTool.execute(
      'ef-1',
      { action: 'save', title: 'Resilience v1', content: 'Old text', type: 'note', topic_key: 'resilience/key' },
      undefined,
      undefined,
      opCtx as any,
    );
    const v1Id = (r1.details as any).id;

    await archiveTool.execute(
      'ef-arch',
      { action: 'save', markdown_content: '# A', slug: 'a-ef', summary: 'Claim v1', commit: fx.commitSha },
      undefined,
      undefined,
      opCtx as any,
    );

    // Simulate E5 cancellation during Phase 2 embedding after deprecation commit
    client.mode = 'aborted';
    const r2 = await saveTool.execute(
      'ef-2',
      { action: 'save', id: v1Id, title: 'Resilience v2', content: 'New text', type: 'note', topic_key: 'resilience/key' },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(r2.isError, true);
    assert.equal((r2.details as any)?.committed, true);
    assert.equal((r2.details as any)?.superseded_memory_id, v1Id);
    const v2Id = (r2.details as any)?.id;
    assert.ok(v2Id && v2Id !== v1Id);

    withDatabase(fx.dbPath, (db) => {
      const m1 = db.prepare('SELECT superseded_at, superseded_by FROM memories WHERE id = ?;').get(v1Id) as any;
      const m2 = db.prepare('SELECT indexing_status, superseded_at FROM memories WHERE id = ?;').get(v2Id) as any;
      assert.ok(m1.superseded_at);
      assert.equal(m1.superseded_by, v2Id);
      assert.equal(m2.indexing_status, 'pending');
      assert.equal(m2.superseded_at, null);
    });
  } finally {
    fx.cleanup();
  }
});

test('MINI-003: Deprecated memories are invisible across memory_search, memory_context, memory_get, memory_deleted_list, reindex, diagnostics, and graph queries', async () => {
  const fx = createFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-active-excl' };
    const client = new ControllableE5Client();
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope, { client });
    const saveTool = getTool('memory_save');
    const archiveTool = getTool('memory_archive');
    const searchTool = getTool('memory_search');
    const contextTool = getTool('memory_context');
    const getToolMem = getTool('memory_get');
    const deletedListTool = getTool('memory_deleted_list');
    const entityTool = getTool('memory_entity');
    const relationTool = getTool('memory_relation');

    // Create v1 with unique token
    const r1 = await saveTool.execute(
      'ae-1',
      {
        action: 'save',
        title: 'Deprecated Target DEPRECATED_ONLY_TOKEN_XYZ',
        content: 'Legacy detail DEPRECATED_ONLY_TOKEN_XYZ',
        type: 'lesson',
        topic_key: 'excl/topic',
      },
      undefined,
      undefined,
      opCtx as any,
    );
    const v1Id = (r1.details as any).id;

    // Link v1 into the knowledge graph BEFORE deprecating it
    const conceptEnt = await entityTool.execute(
      'ae-ent-c',
      { action: 'save', type: 'concept', name: 'Anchor Concept' },
      undefined,
      undefined,
      opCtx as any,
    );
    const conceptId = (conceptEnt.details as any).id;

    const memEnt = await entityTool.execute(
      'ae-ent-m',
      { action: 'save', type: 'memory', name: 'Old Memory Entity', memory_id: v1Id },
      undefined,
      undefined,
      opCtx as any,
    );
    const memEntityId = (memEnt.details as any).id;

    await relationTool.execute(
      'ae-rel',
      { action: 'save', source: conceptId, target: memEntityId, relation_type: 'related_to' },
      undefined,
      undefined,
      opCtx as any,
    );
    await relationTool.execute(
      'ae-assoc',
      { action: 'associate', memory_id: v1Id, entity_id: conceptId },
      undefined,
      undefined,
      opCtx as any,
    );

    // Claim v1 in an archive, then supersede it with v2
    await archiveTool.execute(
      'ae-arch',
      { action: 'save', markdown_content: '# A', slug: 'a-ae', summary: 'Claim v1', commit: fx.commitSha },
      undefined,
      undefined,
      opCtx as any,
    );

    const r2 = await saveTool.execute(
      'ae-2',
      {
        action: 'save',
        topic_key: 'excl/topic',
        title: 'Active Replacement ACTIVE_ONLY_TOKEN_ABC',
        content: 'Current detail ACTIVE_ONLY_TOKEN_ABC',
        type: 'lesson',
      },
      undefined,
      undefined,
      opCtx as any,
    );
    const v2Id = (r2.details as any).id;
    assert.equal((r2.details as any).superseded_memory_id, v1Id);

    // Mark v1 as pending in DB to verify reindex & diagnostics ignore superseded rows
    withDatabase(fx.dbPath, (db) => {
      db.prepare("UPDATE memories SET indexing_status = 'pending' WHERE id = ?;").run(v1Id);
    });

    // 1. memory_search (hybrid, semantic, fts5) excludes v1, finds v2
    for (const mode of ['hybrid', 'semantic', 'fts5'] as const) {
      const depSearch = await searchTool.execute(
        `ae-s-dep-${mode}`,
        { mode, query: 'DEPRECATED_ONLY_TOKEN_XYZ' },
        undefined,
        undefined,
        opCtx as any,
      );
      assert.equal(depSearch.isError, false);
      assert.ok(!resultText(depSearch).includes(`[${v1Id}]`), `memory_search(${mode}) must not return deprecated v1`);

      const actSearch = await searchTool.execute(
        `ae-s-act-${mode}`,
        { mode, query: 'ACTIVE_ONLY_TOKEN_ABC' },
        undefined,
        undefined,
        opCtx as any,
      );
      assert.equal(actSearch.isError, false);
      assert.ok(resultText(actSearch).includes(`[${v2Id}]`), `memory_search(${mode}) must return active v2`);
    }

    // 2. memory_context excludes v1, includes v2
    const ctxRes = await contextTool.execute('ae-ctx', {}, undefined, undefined, opCtx as any);
    assert.equal(ctxRes.isError, false);
    assert.ok(!resultText(ctxRes).includes(`[${v1Id}]`), 'memory_context must exclude deprecated v1');
    assert.ok(resultText(ctxRes).includes(`[${v2Id}]`), 'memory_context must include active v2');

    // 3. memory_get on v1 fails with target_superseded:
    const getRes = await getToolMem.execute('ae-get', { id: v1Id }, undefined, undefined, opCtx as any);
    assert.equal(getRes.isError, true);
    assert.match(resultText(getRes), /target_superseded:/);

    // 4. memory_deleted_list excludes v1
    const delListRes = await deletedListTool.execute('ae-del-list', {}, undefined, undefined, opCtx as any);
    assert.equal(delListRes.isError, false);
    assert.ok(!resultText(delListRes).includes(`[${v1Id}]`));

    // 5. memory_save(action='reindex') excludes v1 (both single-ID and bulk)
    const reindexSingle = await saveTool.execute('ae-reidx-1', { action: 'reindex', id: v1Id }, undefined, undefined, opCtx as any);
    assert.equal(reindexSingle.isError, true);
    const reindexBulk = await saveTool.execute('ae-reidx-all', { action: 'reindex' }, undefined, undefined, opCtx as any);
    assert.equal(reindexBulk.isError, false);
    assert.equal((reindexBulk.details as any).processed, 0, 'Bulk reindex must not process superseded pending rows');

    // 6. ActivationDiagnostics excludes superseded pending v1
    const diag = new ActivationDiagnostics(fx.dbPath, client as any);
    let diagMsg = '';
    await diag.runDiagnostics(opCtx.scopeKey, opCtx.sessionId, { ui: { notify: (m: string) => { diagMsg = m; } } });
    assert.ok(!diagMsg.includes('1 pending in scope'), `Diagnostics must exclude superseded pending row, got: ${diagMsg}`);

    // 7. Knowledge graph excludes v1 across entity save/get/list, relation/associate, and graph traversal
    const newMemEntRes = await entityTool.execute(
      'ae-ent-new',
      { action: 'save', type: 'memory', name: 'Blocked Superseded', memory_id: v1Id },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(newMemEntRes.isError, true);

    const getOldEnt = await entityTool.execute('ae-ent-get', { action: 'get', id: memEntityId }, undefined, undefined, opCtx as any);
    assert.equal(getOldEnt.isError, true);

    const listEnt = await entityTool.execute('ae-ent-list', { action: 'list' }, undefined, undefined, opCtx as any);
    assert.equal(listEnt.isError, false);
    assert.ok(!resultText(listEnt).includes(memEntityId), 'entity list must hide superseded memory entities');

    const graphRes = await searchTool.execute(
      'ae-graph',
      { mode: 'graph', entity_id: conceptId },
      undefined,
      undefined,
      opCtx as any,
    );
    assert.equal(graphRes.isError, false);
    assert.ok(!resultText(graphRes).includes(memEntityId), 'graph traversal must hide superseded memory entity');
    assert.ok(!resultText(graphRes).includes(`Memory [${v1Id}]`), 'graph traversal must hide associations to superseded memory');
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// MINI-004: Deferred Tool memory_deprecated (list, search, get, chain)
// ============================================================================

test('MINI-004: memory_deprecated registers as deferred tool under memory-admin with strict flat schema and actionable guidelines', () => {
  assert.ok(TOOL_NAMES.includes('memory_deprecated' as any), 'TOOL_NAMES must include memory_deprecated');
  const tool = getTool('memory_deprecated');
  assert.equal((tool as any).exposure, 'deferred');
  assert.equal((tool as any).namespace?.name, 'memory-admin');

  const schema = tool.parameters as any;
  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, false);
  for (const prop of ['action', 'query', 'id', 'topic_key', 'limit', 'cursor', 'global']) {
    assert.ok(schema.properties[prop], `Missing property ${prop} in DeprecatedSchema`);
    assert.ok(
      typeof schema.properties[prop].description === 'string' && schema.properties[prop].description.length > 15,
      `Property ${prop} must have >15-char description`,
    );
  }
  assert.ok(tool.promptGuidelines && tool.promptGuidelines.length > 0);
  assert.ok(tool.promptGuidelines.some((g) => g.includes('memory_deprecated')));
});

test('MINI-004: memory_deprecated list, search, get, and chain work end-to-end across v1 -> v2 -> v3 with offline E5 and scope isolation', async () => {
  const fx = createFixture();
  try {
    const scopeA: Scope = { kind: 'project', project: 'proj-dep-A' };
    const scopeB: Scope = { kind: 'project', project: 'proj-dep-B' };
    const client = new ControllableE5Client();
    const ctxA = createOpCtx(fx.dbPath, fx.repoDir, scopeA, { sessionId: 'sess-dep-A', client });
    const ctxB = createOpCtx(fx.dbPath, fx.repoDir, scopeB, { sessionId: 'sess-dep-B', client });

    const saveTool = getTool('memory_save');
    const archiveTool = getTool('memory_archive');
    const deleteTool = getTool('memory_delete');
    const depTool = getTool('memory_deprecated');

    // Build chain v1 -> v2 -> v3 in scopeA under topic_key 'arch/auth'
    const v1Id = ((await saveTool.execute('s1', { action: 'save', title: 'Auth v1 Cookie', content: 'Legacy cookie auth mechanism', type: 'decision', topic_key: 'arch/auth' }, undefined, undefined, ctxA as any)).details as any).id;
    const arch1Id = ((await archiveTool.execute('a1', { action: 'save', markdown_content: '# A1', slug: 'dep-a1', summary: 'Claim v1', commit: fx.commitSha }, undefined, undefined, ctxA as any)).details as any).id;

    const v2Id = ((await saveTool.execute('s2', { action: 'save', title: 'Auth v2 Bearer', content: 'Static bearer token mechanism', type: 'decision', topic_key: 'arch/auth' }, undefined, undefined, ctxA as any)).details as any).id;
    const arch2Id = ((await archiveTool.execute('a2', { action: 'save', markdown_content: '# A2', slug: 'dep-a2', summary: 'Claim v2', commit: fx.secondCommitSha }, undefined, undefined, ctxA as any)).details as any).id;

    const v3Id = ((await saveTool.execute('s3', { action: 'save', title: 'Auth v3 OAuth2', content: 'OAuth2 PKCE rotating tokens', type: 'decision', topic_key: 'arch/auth' }, undefined, undefined, ctxA as any)).details as any).id;

    // Also create a standalone active memory and a soft-deleted non-deprecated memory in scopeA
    const standaloneId = ((await saveTool.execute('s-alone', { action: 'save', title: 'Standalone Active', content: 'No history', type: 'note' }, undefined, undefined, ctxA as any)).details as any).id;
    const deletedId = ((await saveTool.execute('s-del', { action: 'save', title: 'Deleted Only', content: 'Soft deleted', type: 'note' }, undefined, undefined, ctxA as any)).details as any).id;
    await deleteTool.execute('d-del', { id: deletedId, owner_scope: 'project' }, undefined, undefined, ctxA as any);

    // Build a foreign-scope deprecated memory in scopeB
    const foreignV1Id = ((await saveTool.execute('sb1', { action: 'save', title: 'Foreign Secret v1', content: 'Foreign deprecated payload', type: 'note', topic_key: 'foreign/only' }, undefined, undefined, ctxB as any)).details as any).id;
    await archiveTool.execute('ab1', { action: 'save', markdown_content: '# AB1', slug: 'dep-ab1', summary: 'Claim foreign v1', commit: fx.commitSha }, undefined, undefined, ctxB as any);
    await saveTool.execute('sb2', { action: 'save', title: 'Foreign Secret v2', content: 'Foreign active payload', type: 'note', topic_key: 'foreign/only' }, undefined, undefined, ctxB as any);

    // Force distinct superseded_at timestamps so ordering is deterministic
    withDatabase(fx.dbPath, (db) => {
      db.prepare("UPDATE memories SET superseded_at = '2026-07-01 10:00:00' WHERE id = ?;").run(v1Id);
      db.prepare("UPDATE memories SET superseded_at = '2026-07-01 11:00:00' WHERE id = ?;").run(v2Id);
      db.prepare("UPDATE memories SET superseded_at = '2026-07-01 12:00:00' WHERE id = ?;").run(foreignV1Id);
      // Clear memory_fts and take E5 offline to prove memory_deprecated.search queries memories directly
      db.exec("INSERT INTO memory_fts(memory_fts) VALUES('delete-all');");
    });
    client.mode = 'unavailable';

    // 1. action: 'list' (local scope) -> [v2Id, v1Id] in superseded_at DESC, id DESC order with archive_id
    const listLocal = await depTool.execute('l-local', { action: 'list' }, undefined, undefined, ctxA as any);
    assert.equal(listLocal.isError, false, `list failed: ${resultText(listLocal)}`);
    assertUnderBudget(listLocal, 'deprecated list local');
    const dl = listLocal.details as any;
    assert.equal(dl.domain, 'deprecated_memory');
    assert.equal(dl.action, 'list');
    assert.deepEqual(dl.items.map((i: any) => i.id), [v2Id, v1Id]);
    assert.equal(dl.items[0].archive_id, arch2Id);
    assert.equal(dl.items[1].archive_id, arch1Id);
    assert.ok(!dl.items.some((i: any) => i.id === foreignV1Id || i.id === v3Id || i.id === deletedId));

    // list with global: true includes foreignV1Id
    const listGlobal = await depTool.execute('l-global', { action: 'list', global: true }, undefined, undefined, ctxA as any);
    assert.equal(listGlobal.isError, false);
    assert.deepEqual((listGlobal.details as any).items.map((i: any) => i.id), [foreignV1Id, v2Id, v1Id]);

    // list with topic_key filter
    const listTopic = await depTool.execute('l-topic', { action: 'list', topic_key: 'arch/auth' }, undefined, undefined, ctxA as any);
    assert.equal(listTopic.isError, false);
    assert.deepEqual((listTopic.details as any).items.map((i: any) => i.id), [v2Id, v1Id]);

    // 2. action: 'search' works with empty memory_fts and offline E5
    const searchRes = await depTool.execute('sr-1', { action: 'search', query: 'COOKIE legacy' }, undefined, undefined, ctxA as any);
    assert.equal(searchRes.isError, false, `search failed: ${resultText(searchRes)}`);
    assertUnderBudget(searchRes, 'deprecated search');
    const ds = searchRes.details as any;
    assert.equal(ds.domain, 'deprecated_memory');
    assert.equal(ds.action, 'search');
    assert.deepEqual(ds.results.map((r: any) => r.id), [v1Id]);
    assert.equal(ds.results[0].archive_id, arch1Id);

    // search isolates foreign scope unless global: true
    const searchForeignBlocked = await depTool.execute('sr-f1', { action: 'search', query: 'Foreign Secret' }, undefined, undefined, ctxA as any);
    assert.equal(searchForeignBlocked.isError, false);
    assert.equal((searchForeignBlocked.details as any).results.length, 0);

    const searchForeignGlobal = await depTool.execute('sr-f2', { action: 'search', query: 'Foreign Secret', global: true }, undefined, undefined, ctxA as any);
    assert.equal(searchForeignGlobal.isError, false);
    assert.deepEqual((searchForeignGlobal.details as any).results.map((r: any) => r.id), [foreignV1Id]);

    // 3. action: 'get' returns exact lineage links and enforces status/scope guards
    const getV1 = await depTool.execute('g-v1', { action: 'get', id: v1Id }, undefined, undefined, ctxA as any);
    assert.equal(getV1.isError, false, `get v1 failed: ${resultText(getV1)}`);
    assertUnderBudget(getV1, 'deprecated get v1');
    const gv1 = getV1.details as any;
    assert.equal(gv1.domain, 'deprecated_memory');
    assert.equal(gv1.action, 'get');
    assert.equal(gv1.superseded_by, v2Id);
    assert.equal(gv1.supersedes_id, null);
    assert.equal(gv1.archive_id, arch1Id);

    const getV2 = await depTool.execute('g-v2', { action: 'get', id: v2Id }, undefined, undefined, ctxA as any);
    assert.equal(getV2.isError, false);
    assert.equal((getV2.details as any).supersedes_id, v1Id);
    assert.equal((getV2.details as any).superseded_by, v3Id);
    assert.equal((getV2.details as any).archive_id, arch2Id);

    // get rejections: active -> target_not_deprecated, deleted -> target_deleted, foreign -> target_not_found
    const getActive = await depTool.execute('g-act', { action: 'get', id: v3Id }, undefined, undefined, ctxA as any);
    assert.equal(getActive.isError, true);
    assert.match(resultText(getActive), /target_not_deprecated:/);

    const getDeleted = await depTool.execute('g-del', { action: 'get', id: deletedId }, undefined, undefined, ctxA as any);
    assert.equal(getDeleted.isError, true);
    assert.match(resultText(getDeleted), /target_deleted:/);

    const getForeignBlocked = await depTool.execute('g-for1', { action: 'get', id: foreignV1Id }, undefined, undefined, ctxA as any);
    assert.equal(getForeignBlocked.isError, true);
    assert.match(resultText(getForeignBlocked), /target_not_found:/);

    const getForeignOk = await depTool.execute('g-for2', { action: 'get', id: foreignV1Id, global: true }, undefined, undefined, ctxA as any);
    assert.equal(getForeignOk.isError, false);
    assert.equal((getForeignOk.details as any).id, foreignV1Id);

    // 4. action: 'chain' resolves identical v1 -> v2 -> v3 lineage from ANY anchor (v1, v2, v3, or topic_key)
    for (const anchor of [
      { label: 'id=v1', params: { action: 'chain', id: v1Id } },
      { label: 'id=v2', params: { action: 'chain', id: v2Id } },
      { label: 'id=v3', params: { action: 'chain', id: v3Id } },
      { label: 'topic_key', params: { action: 'chain', topic_key: 'arch/auth' } },
    ]) {
      const ch = await depTool.execute(`ch-${anchor.label}`, anchor.params, undefined, undefined, ctxA as any);
      assert.equal(ch.isError, false, `chain(${anchor.label}) failed: ${resultText(ch)}`);
      assertUnderBudget(ch, `chain ${anchor.label}`);
      const cd = ch.details as any;
      assert.equal(cd.domain, 'deprecated_memory');
      assert.equal(cd.action, 'chain');
      assert.equal(cd.total_versions, 3);
      assert.deepEqual(
        cd.chain.map((n: any) => ({ version: n.version, id: n.id, status: n.status, archive_id: n.archive_id, superseded_by: n.superseded_by })),
        [
          { version: 1, id: v1Id, status: 'deprecated', archive_id: arch1Id, superseded_by: v2Id },
          { version: 2, id: v2Id, status: 'deprecated', archive_id: arch2Id, superseded_by: v3Id },
          { version: 3, id: v3Id, status: 'active', archive_id: null, superseded_by: null },
        ],
      );
    }

    // Standalone active memory returns 1-node chain
    const standaloneChain = await depTool.execute('ch-alone', { action: 'chain', id: standaloneId }, undefined, undefined, ctxA as any);
    assert.equal(standaloneChain.isError, false);
    assert.equal((standaloneChain.details as any).total_versions, 1);
    assert.equal((standaloneChain.details as any).chain[0].status, 'active');

    // Foreign topic_key: blocked without global, succeeds with global: true when unique
    const chForBlocked = await depTool.execute('ch-fb', { action: 'chain', topic_key: 'foreign/only' }, undefined, undefined, ctxA as any);
    assert.equal(chForBlocked.isError, true);
    assert.match(resultText(chForBlocked), /target_not_found:/);

    const chForGlobal = await depTool.execute('ch-fg', { action: 'chain', topic_key: 'foreign/only', global: true }, undefined, undefined, ctxA as any);
    assert.equal(chForGlobal.isError, false);
    assert.equal((chForGlobal.details as any).total_versions, 2);

    // Ambiguous foreign topic_key across two foreign scopes with global: true -> ambiguous_topic_key:
    const scopeC: Scope = { kind: 'project', project: 'proj-dep-C' };
    const ctxC = createOpCtx(fx.dbPath, fx.repoDir, scopeC, { sessionId: 'sess-dep-C', client });
    withDatabase(fx.dbPath, (db) => {
      createMemory(db, { scopeKey: ctxC.scopeKey, title: 'C Foreign', content: 'C', type: 'note', topicKey: 'foreign/only', sessionId: ctxC.sessionId });
    });
    const chAmbiguous = await depTool.execute('ch-amb', { action: 'chain', topic_key: 'foreign/only', global: true }, undefined, undefined, ctxA as any);
    assert.equal(chAmbiguous.isError, true);
    assert.match(resultText(chAmbiguous), /ambiguous_topic_key:/);
  } finally {
    fx.cleanup();
  }
});

test('MINI-004: memory_deprecated paginates giant UTF-8 get, long chains, and list/search <= 6144 bytes and guards synthetic cycles', async () => {
  const fx = createFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-dep-page' };
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope);
    const depTool = getTool('memory_deprecated');

    const giantTitle = 'Deprecated "Title" \\Path\\ \nLine 🚀 '.repeat(70);
    const giantContent = 'Deprecated "Body" \\Path\\ \nLine 🌍 測試 '.repeat(180);
    let giantDepId = 0;
    const chainIds: number[] = [];
    let cycA = 0;
    let cycB = 0;

    withDatabase(fx.dbPath, (db) => {
      // Giant deprecated memory for lossless UTF-8 pagination
      const mGiant = createMemory(db, { scopeKey: opCtx.scopeKey, title: giantTitle, content: giantContent, type: 'guide', sessionId: opCtx.sessionId });
      giantDepId = mGiant.id;
      db.prepare("UPDATE memories SET superseded_at = '2026-07-01 10:00:00' WHERE id = ?;").run(giantDepId);

      // 25-version chain with long titles to force chain pagination <= 6144 bytes
      for (let i = 1; i <= 25; i++) {
        const m = createMemory(db, {
          scopeKey: opCtx.scopeKey,
          title: `Chain Version ${i} ` + 'V'.repeat(180),
          content: `Body for version ${i}`,
          type: 'decision',
          sessionId: opCtx.sessionId,
        });
        chainIds.push(m.id);
      }
      for (let i = 0; i < chainIds.length - 1; i++) {
        db.prepare("UPDATE memories SET superseded_at = ?, superseded_by = ? WHERE id = ?;").run(
          `2026-07-02 10:${String(i).padStart(2, '0')}:00`,
          chainIds[i + 1],
          chainIds[i],
        );
      }

      // Synthetic cycle: cycA -> cycB -> cycA
      cycA = createMemory(db, { scopeKey: opCtx.scopeKey, title: 'Cycle A', content: 'A', type: 'note', sessionId: opCtx.sessionId }).id;
      cycB = createMemory(db, { scopeKey: opCtx.scopeKey, title: 'Cycle B', content: 'B', type: 'note', sessionId: opCtx.sessionId }).id;
      db.prepare("UPDATE memories SET superseded_at = '2026-07-03 10:00:00', superseded_by = ? WHERE id = ?;").run(cycB, cycA);
      db.prepare("UPDATE memories SET superseded_at = '2026-07-03 10:01:00', superseded_by = ? WHERE id = ?;").run(cycA, cycB);
    });

    // 1. Lossless UTF-8 get pagination
    let getCursor: string | undefined;
    let getPages = 0;
    let seenTitlePages = 0;
    let seenContentPages = 0;
    const toolPageTexts: string[] = [];
    do {
      getPages++;
      const res = await depTool.execute('pg-get', { action: 'get', id: giantDepId, cursor: getCursor }, undefined, undefined, opCtx as any);
      assert.equal(res.isError, false, `get page ${getPages} failed: ${resultText(res)}`);
      assertUnderBudget(res, `deprecated get page ${getPages}`);
      const d = res.details as any;
      assert.equal(d.content, undefined, 'executeDeprecatedTool must omit content from details to avoid doubling budget');
      if (d.field === 'title') seenTitlePages++;
      else if (d.field === 'content') seenContentPages++;
      else assert.fail(`Unexpected deprecated get field: ${String(d.field)}`);
      toolPageTexts.push(resultText(res));
      getCursor = d.next_cursor ?? undefined;
    } while (getCursor);
    assert.ok(getPages > 1, `Expected multiple get pages, got ${getPages}`);
    assert.ok(seenTitlePages > 0, 'Expected at least one title page for giantTitle');
    assert.ok(seenContentPages > 0, 'Expected at least one content page for giantContent');

    let detailCursor: string | undefined;
    let reconstructedTitle = '';
    let reconstructedContent = '';
    let detailPages = 0;
    do {
      const page = getDeprecatedMemoryDetail(fx.dbPath, { id: giantDepId, scope, cursor: detailCursor });
      const renderedText = toolPageTexts[detailPages];
      assert.ok(renderedText !== undefined, `Missing tool page text for page ${detailPages + 1}`);
      if (page.field === 'title') {
        assert.ok(renderedText.includes(page.title), `Tool page ${detailPages + 1} text missing title slice`);
        reconstructedTitle += page.title;
      } else {
        assert.ok(renderedText.includes(page.content), `Tool page ${detailPages + 1} text missing content slice`);
        reconstructedContent += page.content;
      }
      detailPages++;
      detailCursor = page.next_cursor ?? undefined;
    } while (detailCursor);
    assert.equal(detailPages, getPages);
    assert.equal(reconstructedTitle, giantTitle);
    assert.equal(reconstructedContent, giantContent);

    // 2. Long chain pagination (all 25 versions without duplicates or drops)
    let chainCursor: string | undefined;
    const seenChainIds: number[] = [];
    let chainPages = 0;
    do {
      chainPages++;
      const res = await depTool.execute('pg-chain', { action: 'chain', id: chainIds[0], cursor: chainCursor }, undefined, undefined, opCtx as any);
      assert.equal(res.isError, false, `chain page ${chainPages} failed: ${resultText(res)}`);
      assertUnderBudget(res, `deprecated chain page ${chainPages}`);
      const d = res.details as any;
      for (const entry of d.chain) seenChainIds.push(entry.id);
      chainCursor = d.next_cursor ?? undefined;
    } while (chainCursor);
    assert.ok(chainPages > 1, `Expected multiple chain pages, got ${chainPages}`);
    assert.deepEqual(seenChainIds, chainIds);

    // 3. Paginated list (all deprecated items with zero duplicates)
    let listCursor: string | undefined;
    const seenListIds = new Set<number>();
    let listPages = 0;
    do {
      listPages++;
      const res = await depTool.execute('pg-list', { action: 'list', limit: 10, cursor: listCursor }, undefined, undefined, opCtx as any);
      assert.equal(res.isError, false);
      assertUnderBudget(res, `deprecated list page ${listPages}`);
      const d = res.details as any;
      for (const item of d.items) {
        assert.ok(!seenListIds.has(item.id), `Duplicate ID ${item.id} on list page ${listPages}`);
        seenListIds.add(item.id);
      }
      listCursor = d.next_cursor ?? undefined;
    } while (listCursor);
    assert.ok(listPages > 1);
    assert.equal(seenListIds.size, 27); // 1 giant + 24 deprecated chain nodes + 2 cycle nodes

    // 4. Synthetic cycle terminates cleanly with cycle warning
    const cycRes = await depTool.execute('pg-cyc', { action: 'chain', id: cycA }, undefined, undefined, opCtx as any);
    assert.equal(cycRes.isError, false, `cycle chain failed: ${resultText(cycRes)}`);
    assertUnderBudget(cycRes, 'deprecated cycle chain');
    const cd = cycRes.details as any;
    assert.equal(cd.chain.length, 2);
    assert.ok(Array.isArray(cd.warnings) && cd.warnings.length > 0, 'Cycle chain must emit a cycle warning');
  } finally {
    fx.cleanup();
  }
});

test('MINI-004: memory_deprecated BVA, invalid inputs, forbidden combinations, cursor tampering, and lean output formatting', async () => {
  const fx = createFixture();
  try {
    const scope: Scope = { kind: 'project', project: 'proj-dep-bva' };
    const opCtx = createOpCtx(fx.dbPath, fx.repoDir, scope);
    const depTool = getTool('memory_deprecated');

    // Invalid action
    const badAction = await depTool.execute('bva-1', { action: 'delete' }, undefined, undefined, opCtx as any);
    assert.equal(badAction.isError, true);
    assert.match(resultText(badAction), /invalid_action:/);

    // Unknown/extra property
    const extraProp = await depTool.execute('bva-2', { action: 'list', unknown_field: 'x' }, undefined, undefined, opCtx as any);
    assert.equal(extraProp.isError, true);
    assert.match(resultText(extraProp), /invalid_parameter:/);

    // Forbidden parameter combinations & BVA
    const invalidCases: Array<{ label: string; params: Record<string, unknown> }> = [
      { label: 'list+query', params: { action: 'list', query: 'foo' } },
      { label: 'list+id', params: { action: 'list', id: 1 } },
      { label: 'list limit 0', params: { action: 'list', limit: 0 } },
      { label: 'list limit 21', params: { action: 'list', limit: 21 } },
      { label: 'list limit float', params: { action: 'list', limit: 1.5 } },
      { label: 'list whitespace topic_key', params: { action: 'list', topic_key: ' \u00A0\t\n ' } },
      { label: 'search empty query', params: { action: 'search', query: '' } },
      { label: 'search unicode ws query', params: { action: 'search', query: '\u00A0\t\n' } },
      { label: 'search+id', params: { action: 'search', query: 'ok', id: 1 } },
      { label: 'get missing id', params: { action: 'get' } },
      { label: 'get id 0', params: { action: 'get', id: 0 } },
      { label: 'get id -1', params: { action: 'get', id: -1 } },
      { label: 'get id float', params: { action: 'get', id: 2.5 } },
      { label: 'get+query', params: { action: 'get', id: 1, query: 'x' } },
      { label: 'get+topic_key', params: { action: 'get', id: 1, topic_key: 'a/b' } },
      { label: 'get+limit', params: { action: 'get', id: 1, limit: 5 } },
      { label: 'chain neither id nor topic_key', params: { action: 'chain' } },
      { label: 'chain both id and topic_key', params: { action: 'chain', id: 1, topic_key: 'a/b' } },
      { label: 'chain+query', params: { action: 'chain', id: 1, query: 'x' } },
      { label: 'chain+limit', params: { action: 'chain', id: 1, limit: 5 } },
      { label: 'chain whitespace topic_key', params: { action: 'chain', topic_key: '\u00A0 \t' } },
      { label: 'whitespace cursor', params: { action: 'list', cursor: ' \u00A0\n ' } },
    ];

    for (const tc of invalidCases) {
      const res = await depTool.execute(`bva-${tc.label}`, tc.params, undefined, undefined, opCtx as any);
      assert.equal(res.isError, true, `${tc.label} must fail`);
      assert.match(resultText(res), /invalid_parameter:/, `${tc.label} must return invalid_parameter:`);
    }

    // Tampered cursor -> cursor_invalid:
    const badCursor = await depTool.execute('bva-cur', { action: 'list', cursor: 'not-a-valid-cursor!!!' }, undefined, undefined, opCtx as any);
    assert.equal(badCursor.isError, true);
    assert.match(resultText(badCursor), /cursor_invalid:/);

    // Scope/param-mismatched cursor -> cursor_scope_mismatch:
    withDatabase(fx.dbPath, (db) => {
      for (let i = 1; i <= 5; i++) {
        const m = createMemory(db, { scopeKey: opCtx.scopeKey, title: `Dep ${i}`, content: 'body', type: 'note', sessionId: opCtx.sessionId });
        db.prepare("UPDATE memories SET superseded_at = '2026-07-01 10:00:00' WHERE id = ?;").run(m.id);
      }
    });
    const page1 = await depTool.execute('bva-p1', { action: 'list', limit: 2 }, undefined, undefined, opCtx as any);
    assert.equal(page1.isError, false);
    const validCursor = (page1.details as any).next_cursor;
    assert.ok(typeof validCursor === 'string' && validCursor.length > 0);

    const mismatchCursor = await depTool.execute('bva-mis', { action: 'list', limit: 2, global: true, cursor: validCursor }, undefined, undefined, opCtx as any);
    assert.equal(mismatchCursor.isError, true);
    assert.match(resultText(mismatchCursor), /cursor_scope_mismatch:/);

    // Output formatting: formatMemoryOutput formats all 4 envelopes without raw JSON fallback
    const envelopes = [
      {
        domain: 'deprecated_memory',
        action: 'list',
        items: [{ id: 1, title: 'Old v1', type: 'decision', topic_key: 'arch/a', archive_id: 3, superseded_at: '2026-07-01 10:00:00', superseded_by: 2 }],
        count: 1,
        scope: { kind: 'project', project: 'proj-dep-bva' },
        filters: {},
        has_more: false,
        next_cursor: null,
      },
      {
        domain: 'deprecated_memory',
        action: 'search',
        results: [{ id: 1, title: 'Old v1', excerpt: 'Legacy excerpt', type: 'decision', topic_key: 'arch/a', archive_id: 3, superseded_at: '2026-07-01 10:00:00', superseded_by: 2 }],
        count: 1,
        scope: { kind: 'project', project: 'proj-dep-bva' },
        filters: { query: 'legacy' },
        has_more: false,
        next_cursor: null,
      },
      {
        domain: 'deprecated_memory',
        action: 'get',
        id: 1,
        title: 'Old v1',
        content: 'Full deprecated body',
        type: 'decision',
        topic_key: 'arch/a',
        field: 'content',
        offset: 0,
        total_field_bytes: 20,
        page_bytes: 20,
        superseded_at: '2026-07-01 10:00:00',
        superseded_by: 2,
        supersedes_id: null,
        archive_id: 3,
        has_more: false,
        next_cursor: null,
      },
      {
        domain: 'deprecated_memory',
        action: 'chain',
        anchor_id: 2,
        total_versions: 2,
        chain: [
          { version: 1, id: 1, title: 'Old v1', type: 'decision', topic_key: 'arch/a', status: 'deprecated', archive_id: 3, created_at: '2026-07-01 09:00:00', superseded_at: '2026-07-01 10:00:00', superseded_by: 2 },
          { version: 2, id: 2, title: 'New v2', type: 'decision', topic_key: 'arch/a', status: 'active', archive_id: null, created_at: '2026-07-01 10:00:00', superseded_at: null, superseded_by: null },
        ],
        count: 2,
        scope: { kind: 'project', project: 'proj-dep-bva' },
        has_more: false,
        next_cursor: null,
      },
    ];

    for (const env of envelopes) {
      const formatted = resultText(formatSuccessResult(env));
      assert.ok(formatted.length > 0, `Formatted output for ${env.action} must be non-empty`);
      assert.doesNotMatch(formatted, /"domain"\s*:/, `Output for ${env.action} must not fall back to raw JSON`);
    }
  } finally {
    fx.cleanup();
  }
});
