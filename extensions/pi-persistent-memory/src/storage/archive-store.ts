import type { DatabaseSync } from 'node:sqlite';
import type { PublishChunkInput, PublishMetadata } from '../types.ts';
import type {
  CreateWorkflowArchiveInput,
  WorkflowArchiveRecord,
} from '../archive/types.ts';

export function createWorkflowArchiveAtomic(
  db: DatabaseSync,
  input: CreateWorkflowArchiveInput,
): WorkflowArchiveRecord {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const promptScope = input.promptScope ?? 'session';
    const targetSessionIds = input.promptSessionIds && input.promptSessionIds.length > 0
      ? input.promptSessionIds
      : [input.sessionId];

    let linkedMemoryIds: number[] = [];
    if (promptScope === 'window') {
      const linkedMemoryRows = db.prepare(`
        SELECT m.id FROM memories m
        WHERE m.scope_key = ?
          AND m.deleted_at IS NULL
          AND m.superseded_at IS NULL
          AND (
            (m.created_at BETWEEN ? AND ?)
            OR (m.updated_at BETWEEN ? AND ?)
          )
          AND NOT EXISTS (
            SELECT 1 FROM workflow_archive_memories wam WHERE wam.memory_id = m.id
          )
        ORDER BY m.id ASC;
      `).all(
        input.scopeKey,
        input.startedAt,
        input.finishedAt,
        input.startedAt,
        input.finishedAt,
      ) as Array<{ id: number }>;
      linkedMemoryIds = linkedMemoryRows.map((row) => Number(row.id));
    } else {
      const seedValues = targetSessionIds.map(() => '(?)').join(', ');
      const linkedMemoryRows = db.prepare(`
        WITH RECURSIVE
          seed_sessions(id) AS (VALUES ${seedValues}),
          descendant_sessions(id) AS (
            SELECT id FROM seed_sessions
            UNION
            SELECT s.id
            FROM sessions s
            JOIN descendant_sessions ds ON s.parent_session_id = ds.id
          )
        SELECT m.id FROM memories m
        WHERE m.scope_key = ?
          AND m.deleted_at IS NULL
          AND m.superseded_at IS NULL
          AND (
            m.session_id IN (SELECT id FROM descendant_sessions)
            OR m.invoking_parent_session_id IN (SELECT id FROM descendant_sessions)
          )
          AND NOT EXISTS (
            SELECT 1 FROM workflow_archive_memories wam WHERE wam.memory_id = m.id
          )
        ORDER BY m.id ASC;
      `).all(
        ...targetSessionIds,
        input.scopeKey,
      ) as Array<{ id: number }>;
      linkedMemoryIds = linkedMemoryRows.map((row) => Number(row.id));
    }

    let linkedPromptIds: number[] = [];
    if (input.projectKey !== null) {
      if (promptScope === 'window') {
        const linkedPromptRows = db.prepare(`
          SELECT m.id FROM user_messages m
          WHERE m.project_key = ?
            AND m.created_at BETWEEN ? AND ?
            AND NOT EXISTS (
              SELECT 1 FROM workflow_archive_prompts p WHERE p.prompt_id = m.id
            )
          ORDER BY m.id ASC;
        `).all(
          input.projectKey,
          input.startedAt,
          input.finishedAt,
        ) as Array<{ id: number }>;
        linkedPromptIds = linkedPromptRows.map((row) => Number(row.id));
      } else {
        const placeholders = targetSessionIds.map(() => '?').join(', ');
        const linkedPromptRows = db.prepare(`
          SELECT m.id FROM user_messages m
          WHERE m.project_key = ?
            AND m.session_id IN (${placeholders})
            AND NOT EXISTS (
              SELECT 1 FROM workflow_archive_prompts p WHERE p.prompt_id = m.id
            )
          ORDER BY m.id ASC;
        `).all(
          input.projectKey,
          ...targetSessionIds,
        ) as Array<{ id: number }>;
        linkedPromptIds = linkedPromptRows.map((row) => Number(row.id));
      }
    }

    const created = db.prepare(`
      INSERT INTO workflow_archives (
        scope_key,
        project_key,
        workflow_type,
        slug,
        commit_sha,
        summary,
        artifacts_markdown,
        artifacts_manifest_json,
        started_at,
        finished_at,
        linked_memory_ids_json,
        linked_prompt_ids_json,
        content_version,
        indexing_status,
        pending_reason,
        session_id,
        created_at,
        updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', NULL, ?, datetime('now'), datetime('now')
      )
      RETURNING *;
    `).get(
      input.scopeKey,
      input.projectKey,
      input.workflowType,
      input.slug,
      input.commitSha,
      input.summary,
      input.artifactsMarkdown,
      JSON.stringify(input.artifactsManifest),
      input.startedAt,
      input.finishedAt,
      JSON.stringify(linkedMemoryIds),
      JSON.stringify(linkedPromptIds),
      input.sessionId,
    ) as unknown as WorkflowArchiveRecord;

    if (linkedMemoryIds.length > 0) {
      const insertMemoryClaim = db.prepare(`
        INSERT INTO workflow_archive_memories (memory_id, archive_id)
        VALUES (?, ?);
      `);
      for (const memoryId of linkedMemoryIds) {
        insertMemoryClaim.run(memoryId, created.id);
      }
    }

    if (linkedPromptIds.length > 0) {
      const insertClaim = db.prepare(`
        INSERT INTO workflow_archive_prompts (prompt_id, archive_id)
        VALUES (?, ?);
      `);
      for (const promptId of linkedPromptIds) {
        insertClaim.run(promptId, created.id);
      }
    }

    db.prepare(`
      INSERT INTO workflow_archive_fts (rowid, slug, summary, artifacts_markdown)
      VALUES (?, ?, ?, ?);
    `).run(created.id, created.slug, created.summary, created.artifacts_markdown);

    db.exec('COMMIT;');
    return created;
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }
}

export function getWorkflowArchiveById(
  db: DatabaseSync,
  id: number,
): WorkflowArchiveRecord | null {
  const row = db.prepare('SELECT * FROM workflow_archives WHERE id = ?;').get(id) as
    | WorkflowArchiveRecord
    | undefined;
  return row ?? null;
}

export function publishArchiveChunks(
  db: DatabaseSync,
  archiveId: number,
  expectedVersion: number,
  metadata: PublishMetadata,
  chunks: PublishChunkInput[],
): boolean {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const archive = db.prepare(
      'SELECT id, scope_key, content_version FROM workflow_archives WHERE id = ?;',
    ).get(archiveId) as { id: number; scope_key: string; content_version: number } | undefined;

    if (!archive || archive.content_version !== expectedVersion) {
      db.exec('COMMIT;');
      return false;
    }

    const oldChunks = db.prepare(
      'SELECT id FROM workflow_archive_chunks WHERE archive_id = ?;',
    ).all(archiveId) as Array<{ id: number }>;

    for (const c of oldChunks) {
      db.prepare('DELETE FROM workflow_archive_vectors WHERE rowid = ?;').run(BigInt(c.id));
    }
    db.prepare('DELETE FROM workflow_archive_chunks WHERE archive_id = ?;').run(archiveId);

    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      const chunkRow = db.prepare(`
        INSERT INTO workflow_archive_chunks (
          archive_id,
          chunk_index,
          chunk_text,
          start_char,
          end_char,
          token_count,
          content_version,
          model_id,
          model_revision,
          dimensions,
          normalized,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        RETURNING id;
      `).get(
        archiveId,
        ch.chunk_index ?? i,
        ch.chunk_text,
        ch.start_char,
        ch.end_char,
        ch.token_count,
        expectedVersion,
        metadata.model_id,
        metadata.model_revision,
        metadata.dimensions,
        metadata.normalized,
      ) as { id: number };

      const floatArray = new Float32Array(ch.vector);
      const buffer = new Uint8Array(floatArray.buffer);

      db.prepare(`
        INSERT INTO workflow_archive_vectors (rowid, embedding, scope_key)
        VALUES (?, ?, ?);
      `).run(BigInt(chunkRow.id), buffer, archive.scope_key);
    }

    db.prepare(`
      UPDATE workflow_archives
      SET indexing_status = 'indexed',
          pending_reason = NULL,
          updated_at = datetime('now')
      WHERE id = ? AND content_version = ?;
    `).run(archiveId, expectedVersion);

    db.exec('COMMIT;');
    return true;
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }
}

export function markArchivePendingReason(
  db: DatabaseSync,
  archiveId: number,
  expectedVersion: number,
  reason: string,
): boolean {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const archive = db.prepare(
      'SELECT id, content_version FROM workflow_archives WHERE id = ?;',
    ).get(archiveId) as { id: number; content_version: number } | undefined;

    if (!archive || archive.content_version !== expectedVersion) {
      db.exec('COMMIT;');
      return false;
    }

    db.prepare(`
      UPDATE workflow_archives
      SET indexing_status = 'pending',
          pending_reason = ?,
          updated_at = datetime('now')
      WHERE id = ? AND content_version = ?;
    `).run(reason, archiveId, expectedVersion);

    db.exec('COMMIT;');
    return true;
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }
}
