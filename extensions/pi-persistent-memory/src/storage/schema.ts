import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_VERSION } from '../config.ts';

export class SchemaVersionMismatchError extends Error {
  readonly actualVersion: number;
  readonly expectedVersion: number;

  constructor(actualVersion: number, expectedVersion: number) {
    super(`Database schema version mismatch: expected ${expectedVersion}, found ${actualVersion}. Manual migration or rebuilding is required.`);
    this.name = 'SchemaVersionMismatchError';
    this.actualVersion = actualVersion;
    this.expectedVersion = expectedVersion;
  }
}

export function initSchema(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        version INTEGER PRIMARY KEY,
        updated_at TEXT NOT NULL
      );
    `);

    const row = db.prepare('SELECT version FROM schema_meta LIMIT 1;').get() as { version?: number } | undefined;
    let priorVersion: number | null = null;
    if (row && typeof row.version === 'number') {
      priorVersion = row.version;
      if (row.version === 1 || row.version === 2 || row.version === 3 || row.version === 4) {
        db.prepare(`
          UPDATE schema_meta SET version = ?, updated_at = datetime('now');
        `).run(SCHEMA_VERSION);
      } else if (row.version !== SCHEMA_VERSION) {
        throw new SchemaVersionMismatchError(row.version, SCHEMA_VERSION);
      }
    } else {
      db.prepare(`
        INSERT INTO schema_meta (version, updated_at) VALUES (?, datetime('now'));
      `).run(SCHEMA_VERSION);
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        scope_key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('normal', 'child')),
        status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
        parent_session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        closed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_key TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        type TEXT NOT NULL,
        topic_key TEXT,
        content_version INTEGER NOT NULL DEFAULT 1,
        deleted_at TEXT,
        superseded_at TEXT,
        superseded_by INTEGER REFERENCES memories(id),
        indexing_status TEXT NOT NULL DEFAULT 'pending' CHECK (indexing_status IN ('pending', 'indexed', 'failed')),
        pending_reason TEXT,
        session_id TEXT NOT NULL,
        invoking_parent_session_id TEXT,
        invocation_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id)
      );

      CREATE INDEX IF NOT EXISTS idx_memories_scope_status ON memories(scope_key, deleted_at, indexing_status);

      CREATE TABLE IF NOT EXISTS chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_id INTEGER NOT NULL,
        chunk_index INTEGER NOT NULL,
        chunk_text TEXT NOT NULL,
        start_char INTEGER NOT NULL,
        end_char INTEGER NOT NULL,
        token_count INTEGER NOT NULL,
        content_version INTEGER NOT NULL,
        model_id TEXT NOT NULL,
        model_revision TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        normalized INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_chunks_memory_id ON chunks(memory_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_vectors USING vec0(
        embedding float[384] distance_metric=cosine,
        +scope_key text
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        title,
        content,
        content='memories',
        content_rowid='id'
      );

      CREATE TABLE IF NOT EXISTS entities (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        canonical_name TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        display_name TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        memory_id INTEGER,
        session_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(scope_key, type, canonical_name),
        FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE SET NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id)
      );

      CREATE TABLE IF NOT EXISTS relations (
        id TEXT PRIMARY KEY,
        source_entity_id TEXT NOT NULL,
        target_entity_id TEXT NOT NULL,
        relation_type TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        session_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (source_entity_id) REFERENCES entities(id) ON DELETE CASCADE,
        FOREIGN KEY (target_entity_id) REFERENCES entities(id) ON DELETE CASCADE,
        FOREIGN KEY (session_id) REFERENCES sessions(id)
      );

      CREATE TABLE IF NOT EXISTS memory_entity_links (
        id TEXT PRIMARY KEY,
        memory_id INTEGER NOT NULL,
        entity_id TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        session_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(memory_id, entity_id),
        FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE,
        FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE,
        FOREIGN KEY (session_id) REFERENCES sessions(id)
      );

      CREATE TABLE IF NOT EXISTS user_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        project_key TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id)
      );

      CREATE INDEX IF NOT EXISTS idx_user_messages_project ON user_messages(project_key, id DESC);
      CREATE INDEX IF NOT EXISTS idx_user_messages_session ON user_messages(session_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS user_messages_fts USING fts5(
        content,
        content='user_messages',
        content_rowid='id'
      );

      CREATE TABLE IF NOT EXISTS workflow_archives (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_key TEXT NOT NULL,
        project_key TEXT,
        workflow_type TEXT NOT NULL CHECK (workflow_type IN ('planned', 'direct')),
        slug TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        summary TEXT NOT NULL,
        artifacts_markdown TEXT NOT NULL,
        artifacts_manifest_json TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        linked_memory_ids_json TEXT NOT NULL DEFAULT '[]',
        linked_prompt_ids_json TEXT NOT NULL DEFAULT '[]',
        content_version INTEGER NOT NULL DEFAULT 1,
        indexing_status TEXT NOT NULL DEFAULT 'pending' CHECK (indexing_status IN ('pending', 'indexed', 'failed')),
        pending_reason TEXT,
        session_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_workflow_archives_scope_finished
        ON workflow_archives(scope_key, finished_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_workflow_archives_scope_type_finished
        ON workflow_archives(scope_key, workflow_type, finished_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_workflow_archives_scope_status
        ON workflow_archives(scope_key, indexing_status, id);
      CREATE INDEX IF NOT EXISTS idx_workflow_archives_slug
        ON workflow_archives(scope_key, slug);
      CREATE INDEX IF NOT EXISTS idx_workflow_archives_commit
        ON workflow_archives(scope_key, commit_sha);

      CREATE TABLE IF NOT EXISTS workflow_archive_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        archive_id INTEGER NOT NULL,
        chunk_index INTEGER NOT NULL,
        chunk_text TEXT NOT NULL,
        start_char INTEGER NOT NULL,
        end_char INTEGER NOT NULL,
        token_count INTEGER NOT NULL,
        content_version INTEGER NOT NULL,
        model_id TEXT NOT NULL,
        model_revision TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        normalized INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (archive_id) REFERENCES workflow_archives(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_workflow_archive_chunks_archive_id
        ON workflow_archive_chunks(archive_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS workflow_archive_vectors USING vec0(
        embedding float[384] distance_metric=cosine,
        +scope_key text
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS workflow_archive_fts USING fts5(
        slug,
        summary,
        artifacts_markdown,
        content='workflow_archives',
        content_rowid='id'
      );

      CREATE INDEX IF NOT EXISTS idx_memories_scope_created
        ON memories(scope_key, created_at);
      CREATE INDEX IF NOT EXISTS idx_memories_scope_updated
        ON memories(scope_key, updated_at);
      CREATE INDEX IF NOT EXISTS idx_user_messages_project_created
        ON user_messages(project_key, created_at);
      CREATE INDEX IF NOT EXISTS idx_user_messages_session_project
        ON user_messages(session_id, project_key, id);

      CREATE TABLE IF NOT EXISTS workflow_archive_prompts (
        prompt_id INTEGER PRIMARY KEY REFERENCES user_messages(id) ON DELETE CASCADE,
        archive_id INTEGER NOT NULL REFERENCES workflow_archives(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_workflow_archive_prompts_archive
        ON workflow_archive_prompts(archive_id);

      CREATE TABLE IF NOT EXISTS workflow_archive_memories (
        memory_id INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
        archive_id INTEGER NOT NULL REFERENCES workflow_archives(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_workflow_archive_memories_archive
        ON workflow_archive_memories(archive_id);
    `);

    // Additive v5 column migrations (MUST precede indexes referencing new columns)
    const sessionColumns = db.prepare('PRAGMA table_info(sessions);').all() as Array<{ name: string }>;
    if (!sessionColumns.some((col) => col.name === 'parent_session_id')) {
      db.exec('ALTER TABLE sessions ADD COLUMN parent_session_id TEXT;');
    }

    const memoryColumns = db.prepare('PRAGMA table_info(memories);').all() as Array<{ name: string }>;
    if (!memoryColumns.some((col) => col.name === 'superseded_at')) {
      db.exec('ALTER TABLE memories ADD COLUMN superseded_at TEXT;');
    }
    if (!memoryColumns.some((col) => col.name === 'superseded_by')) {
      db.exec('ALTER TABLE memories ADD COLUMN superseded_by INTEGER REFERENCES memories(id);');
    }

    const existingTopicIndex = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_memories_scope_topic';",
    ).get() as { sql?: string | null } | undefined;
    const needsPartialTopicIndexRebuild =
      (priorVersion !== null && priorVersion < 5) ||
      (existingTopicIndex?.sql != null && !/WHERE\s+superseded_at\s+IS\s+NULL/i.test(existingTopicIndex.sql));
    if (needsPartialTopicIndexRebuild) {
      db.exec('DROP INDEX IF EXISTS idx_memories_scope_topic;');
    }

    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_scope_topic
        ON memories(scope_key, topic_key) WHERE superseded_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_memories_scope_superseded
        ON memories(scope_key, superseded_at);
      CREATE INDEX IF NOT EXISTS idx_memories_superseded_by
        ON memories(superseded_by);
    `);

    if (priorVersion !== null && priorVersion < 4) {
      const existingArchives = db.prepare(
        'SELECT id, linked_prompt_ids_json FROM workflow_archives ORDER BY id ASC;',
      ).all() as Array<{ id: number; linked_prompt_ids_json: string }>;

      const insertClaim = db.prepare(`
        INSERT OR IGNORE INTO workflow_archive_prompts (prompt_id, archive_id)
        SELECT ?, ? WHERE EXISTS (SELECT 1 FROM user_messages WHERE id = ?);
      `);

      for (const archive of existingArchives) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(archive.linked_prompt_ids_json);
        } catch {
          continue;
        }
        if (!Array.isArray(parsed)) {
          continue;
        }
        for (const item of parsed) {
          if (typeof item === 'number' && Number.isSafeInteger(item) && item > 0) {
            insertClaim.run(item, archive.id, item);
          }
        }
      }
    }

    if (priorVersion !== null && priorVersion < 5) {
      const existingArchives = db.prepare(
        'SELECT id, linked_memory_ids_json FROM workflow_archives ORDER BY id ASC;',
      ).all() as Array<{ id: number; linked_memory_ids_json: string }>;

      const insertMemoryClaim = db.prepare(`
        INSERT OR IGNORE INTO workflow_archive_memories (memory_id, archive_id)
        SELECT ?, ? WHERE EXISTS (SELECT 1 FROM memories WHERE id = ?);
      `);

      for (const archive of existingArchives) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(archive.linked_memory_ids_json);
        } catch {
          continue;
        }
        if (!Array.isArray(parsed)) {
          continue;
        }
        for (const item of parsed) {
          if (typeof item === 'number' && Number.isSafeInteger(item) && item > 0) {
            insertMemoryClaim.run(item, archive.id, item);
          }
        }
      }
    }

    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }
}
