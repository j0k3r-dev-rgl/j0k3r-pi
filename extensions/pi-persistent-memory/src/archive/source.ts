import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, parse, relative, resolve, sep } from 'node:path';
import type { ArchiveManifestEntry, ArchivePromptScope, ArchiveSourcePayload } from './types.ts';
import { tryParseUtcTimestamp } from './time.ts';

export const MAX_ARCHIVE_MARKDOWN_BYTES = 4 * 1024 * 1024; // 4 MiB
export const SLUG_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
export const COMMIT_HEX_REGEX = /^[0-9a-fA-F]{7,40}$/;

export function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validatePromptClaimOptions(
  promptScope: unknown,
  sessionIds: unknown,
): { promptScope: ArchivePromptScope; sessionIds?: string[] } {
  let resolvedScope: ArchivePromptScope = 'session';
  if (promptScope !== undefined) {
    if (promptScope !== 'session' && promptScope !== 'window') {
      throw new Error(
        `invalid_parameter: 'prompt_scope' must be 'session' or 'window' (got '${String(promptScope)}')`,
      );
    }
    resolvedScope = promptScope;
  }

  if (sessionIds === undefined) {
    return { promptScope: resolvedScope };
  }

  if (resolvedScope === 'window') {
    throw new Error(
      "invalid_parameter: 'session_ids' is forbidden when 'prompt_scope' is 'window'",
    );
  }

  if (!Array.isArray(sessionIds) || sessionIds.length === 0) {
    throw new Error(
      "invalid_parameter: 'session_ids' must be a non-empty array of unique non-empty session ID strings",
    );
  }

  const seen = new Set<string>();
  const validated: string[] = [];
  for (const item of sessionIds) {
    if (typeof item !== 'string' || item.trim().length === 0 || item !== item.trim()) {
      throw new Error(
        "invalid_parameter: Each element of 'session_ids' must be a non-empty string without leading or trailing whitespace",
      );
    }
    if (seen.has(item)) {
      throw new Error(
        `invalid_parameter: 'session_ids' contains duplicate session ID '${item}'`,
      );
    }
    seen.add(item);
    validated.push(item);
  }

  return { promptScope: resolvedScope, sessionIds: validated };
}

export function validateSlug(slug: unknown, contextLabel = 'slug'): string {
  if (!isNonEmptyText(slug) || !SLUG_REGEX.test(slug)) {
    throw new Error(
      `invalid_parameter: '${contextLabel}' must be a non-empty identifier matching ${SLUG_REGEX.source}`,
    );
  }
  return slug;
}

export function validateCommitFormat(commit: unknown): string {
  if (typeof commit !== 'string' || !COMMIT_HEX_REGEX.test(commit)) {
    throw new Error(
      "invalid_commit: 'commit' must be a 7-40 character hexadecimal Git commit SHA with no whitespace or flags",
    );
  }
  return commit.toLowerCase();
}

export function verifyGitCommit(commit: unknown, cwd: string): string {
  const normalizedInput = validateCommitFormat(commit);

  const res = spawnSync(
    'git',
    ['-C', cwd, 'rev-parse', '--verify', '--quiet', `${normalizedInput}^{commit}`],
    {
      encoding: 'utf8',
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  if (res.error || res.status !== 0) {
    throw new Error(
      `invalid_commit: Commit '${normalizedInput}' could not be verified as a Git commit object in the repository`,
    );
  }

  const resolved = (res.stdout ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(resolved)) {
    throw new Error(
      `invalid_commit: Git rev-parse returned an invalid commit SHA for '${normalizedInput}'`,
    );
  }

  return resolved;
}

function assertNoSymlinkAlongPath(resolvedTarget: string): void {
  const parsedRoot = parse(resolvedTarget).root;
  const rawTmp = resolve(tmpdir());
  let startPrefix = parsedRoot;

  try {
    const realTmp = realpathSync(rawTmp);
    if (realTmp !== rawTmp && (resolvedTarget === rawTmp || resolvedTarget.startsWith(rawTmp + sep))) {
      startPrefix = rawTmp;
    }
  } catch {
    // Ignore tmpdir realpath lookup failure; inspect from filesystem root.
  }

  const remainder = relative(startPrefix, resolvedTarget);
  if (!remainder || remainder === '.') {
    try {
      const st = lstatSync(resolvedTarget);
      if (st.isSymbolicLink()) {
        throw new Error('symlink_not_allowed: change_dir must not be a symlink');
      }
    } catch (err: any) {
      if (err?.message?.includes('symlink_not_allowed')) throw err;
      throw new Error(`invalid_change_dir: change_dir does not exist or is inaccessible (${err.code ?? err.message})`);
    }
    return;
  }

  const segments = remainder.split(sep).filter(Boolean);
  let current = startPrefix;
  for (const segment of segments) {
    current = join(current, segment);
    let st;
    try {
      st = lstatSync(current);
    } catch (err: any) {
      throw new Error(`invalid_change_dir: Path component does not exist or is inaccessible (${err.code ?? err.message})`);
    }
    if (st.isSymbolicLink()) {
      throw new Error('symlink_not_allowed: Symlinks are not allowed along change_dir path');
    }
  }
}

export function readPlannedChangeDir(
  changeDir: unknown,
  cwd: string,
  explicitSlug?: unknown,
): ArchiveSourcePayload {
  if (!isNonEmptyText(changeDir) || changeDir.includes('\0')) {
    throw new Error("invalid_change_dir: 'change_dir' must be a non-empty path string");
  }

  const resolvedDir = resolve(cwd, changeDir);
  assertNoSymlinkAlongPath(resolvedDir);

  let rootStat;
  try {
    rootStat = lstatSync(resolvedDir);
  } catch (err: any) {
    throw new Error(`invalid_change_dir: change_dir does not exist (${err.code ?? err.message})`);
  }

  if (rootStat.isSymbolicLink()) {
    throw new Error('symlink_not_allowed: change_dir must not be a symlink');
  }
  if (!rootStat.isDirectory()) {
    throw new Error('invalid_change_dir: change_dir must be a directory');
  }

  const slug = explicitSlug !== undefined
    ? validateSlug(explicitSlug, 'slug')
    : validateSlug(basename(resolvedDir), 'slug (derived from change_dir)');

  const markdownFiles: Array<{ relPath: string; absPath: string; size: number }> = [];
  let earliestMs: number | null = null;
  let derivedSessionIds: string[] | undefined;
  let runningMarkdownBytes = 0;

  const recordTimestampMs = (ms: number): void => {
    if (!Number.isFinite(ms) || ms <= 0) return;
    const floored = Math.floor(ms / 1000) * 1000;
    if (earliestMs === null || floored < earliestMs) {
      earliestMs = floored;
    }
  };

  const walk = (currentDir: string): void => {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );

    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      const relPosix = relative(resolvedDir, fullPath).split(sep).join('/');
      const st = lstatSync(fullPath);

      if (st.isSymbolicLink()) {
        throw new Error(`symlink_not_allowed: Symlink is not allowed inside change_dir: ${relPosix}`);
      }
      if (st.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!st.isFile()) {
        throw new Error(`non_regular_file: Non-regular file is not allowed inside change_dir: ${relPosix}`);
      }

      if (st.birthtimeMs > 0) {
        recordTimestampMs(st.birthtimeMs);
      }
      if (st.mtimeMs > 0) {
        recordTimestampMs(st.mtimeMs);
      }

      if (relPosix === 'flow.json' && st.size <= 1_048_576) {
        try {
          const parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
          if (parsed && typeof parsed === 'object') {
            if (typeof parsed.authorization?.at === 'string') {
              const authTs = tryParseUtcTimestamp(parsed.authorization.at);
              if (authTs) {
                recordTimestampMs(authTs.epochMs);
              }
            }
            if (Array.isArray(parsed.sessions)) {
              const seen = new Set<string>();
              const validSessions: string[] = [];
              for (const entryId of parsed.sessions) {
                if (typeof entryId !== 'string') continue;
                const trimmed = entryId.trim();
                if (!trimmed || trimmed !== entryId || seen.has(trimmed)) continue;
                seen.add(trimmed);
                validSessions.push(trimmed);
              }
              if (validSessions.length > 0) {
                derivedSessionIds = validSessions;
              }
            }
          }
        } catch {
          // Ignore malformed flow.json when deriving optional started_at/sessions hints
        }
      }

      if (entry.name.toLowerCase().endsWith('.md')) {
        if (st.size > MAX_ARCHIVE_MARKDOWN_BYTES || runningMarkdownBytes + st.size > MAX_ARCHIVE_MARKDOWN_BYTES) {
          throw new Error('payload_too_large: Total Markdown artifacts in change_dir exceed 4 MiB limit');
        }
        runningMarkdownBytes += st.size;
        markdownFiles.push({ relPath: relPosix, absPath: fullPath, size: st.size });
      }
    }
  };

  walk(resolvedDir);

  if (markdownFiles.length === 0) {
    throw new Error('missing_markdown_artifacts: No Markdown (.md) files found inside change_dir');
  }

  markdownFiles.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

  const manifest: ArchiveManifestEntry[] = [];
  const sections: string[] = [];

  for (const file of markdownFiles) {
    const rawBuf = readFileSync(file.absPath);
    const sha256 = createHash('sha256').update(rawBuf).digest('hex');
    const content = rawBuf.toString('utf8');
    manifest.push({
      path: file.relPath,
      size: rawBuf.length,
      sha256,
    });
    sections.push(`# Artifact: ${file.relPath}\n\n${content}`);
  }

  const artifactsMarkdown = sections.join('\n\n');
  if (Buffer.byteLength(artifactsMarkdown, 'utf8') > MAX_ARCHIVE_MARKDOWN_BYTES) {
    throw new Error('payload_too_large: Assembled Markdown payload exceeds 4 MiB limit');
  }

  return {
    workflowType: 'planned',
    slug,
    artifactsMarkdown,
    artifactsManifest: manifest,
    derivedStartedAtMs: earliestMs,
    ...(derivedSessionIds ? { derivedSessionIds } : {}),
  };
}

export function prepareDirectMarkdown(
  markdownContent: unknown,
  slug: unknown,
): ArchiveSourcePayload {
  if (!isNonEmptyText(markdownContent)) {
    throw new Error("invalid_parameter: 'markdown_content' must be a non-empty string for direct workflow archive");
  }

  const contentBytes = Buffer.byteLength(markdownContent, 'utf8');
  if (contentBytes > MAX_ARCHIVE_MARKDOWN_BYTES) {
    throw new Error('payload_too_large: markdown_content exceeds 4 MiB limit');
  }

  const validSlug = validateSlug(slug, 'slug');
  const sha256 = createHash('sha256').update(markdownContent, 'utf8').digest('hex');

  return {
    workflowType: 'direct',
    slug: validSlug,
    artifactsMarkdown: markdownContent,
    artifactsManifest: [
      {
        path: 'direct.md',
        size: contentBytes,
        sha256,
      },
    ],
    derivedStartedAtMs: null,
  };
}
