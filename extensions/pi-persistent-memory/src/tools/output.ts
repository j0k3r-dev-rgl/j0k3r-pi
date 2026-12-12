// Model-facing presentation only. Storage/service envelopes and renderer details stay unchanged.
type Data = Record<string, any>;
const inline = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim();

function owner(item: Data): string {
  const scope = item.scope ?? (item.scope_key ? JSON.parse(item.scope_key) : undefined);
  if (!scope) return '';
  const kind = Array.isArray(scope) ? scope[0] : scope.kind;
  const project = Array.isArray(scope) ? scope[1] : scope.project;
  return kind === 'global' ? 'global' : `project:${inline(project)}`;
}

function entity(item: Data): string {
  const name = item.display_name ?? item.canonical_name;
  return [`[${item.id}] ${inline(name)} (${item.type}; ${owner(item)})`,
    item.canonical_name && item.canonical_name !== name ? `Canonical name: ${inline(item.canonical_name)}` : '',
    item.aliases?.length ? `Aliases: ${item.aliases.map(inline).join(', ')}` : '',
    item.memory_id != null ? `Memory: [${item.memory_id}]` : '',
    item.memory_summary ? `${inline(item.memory_summary.title)}\n${item.memory_summary.excerpt}` : '',
    item.truncated || item.aliases_truncated ? 'Display abbreviated.' : '',
  ].filter(Boolean).join('\n');
}

function memoryList(items: Data[], label: string, showOwner: boolean): string {
  return [`${items.length} ${label} on this page.`, ...items.map((item) =>
    [`[${item.id}] ${inline(item.title)}${showOwner ? ` (${owner(item)})` : ''}`,
      item.excerpt && item.excerpt !== item.title ? item.excerpt : '',
      item.deleted_at ? `Deleted: ${item.deleted_at}` : '',
    ].filter(Boolean).join('\n'))].join('\n\n');
}

function continuation(data: Data): string {
  if (!data.has_more) return '';
  return data.next_cursor
    ? `\n\nMore available. Continue with the same selectors and cursor: ${data.next_cursor}`
    : '\n\nMore available. Use a focused graph root.';
}

function isWorkflowArchiveEnvelope(data: Data): boolean {
  if (data.domain === 'workflow_archive') return true;
  if (data.archive_id !== undefined || data.artifacts_markdown !== undefined) return true;
  if (data.action === 'save' && data.workflow_type !== undefined) return true;
  if (data.action === 'search' && Array.isArray(data.results)) return true;
  if (data.action === 'list' && Array.isArray(data.items)) return true;
  if (Array.isArray(data.results) && data.results[0]?.workflow_type !== undefined) return true;
  if (Array.isArray(data.items) && data.items[0]?.workflow_type !== undefined) return true;
  return false;
}

function formatWorkflowArchiveOutput(data: Data): string {
  let text: string;
  if (data.action === 'save') {
    const aid = data.archive_id ?? data.id;
    const wfType = data.workflow_type ?? 'planned';
    const memCount = Array.isArray(data.linked_memory_ids) ? data.linked_memory_ids.length : 0;
    const promptCount = Array.isArray(data.linked_prompt_ids) ? data.linked_prompt_ids.length : 0;
    text = [
      `Archive [${aid}] (${wfType}) "${inline(data.slug)}" saved${data.indexed ? ' and indexed.' : '; indexing pending.'}`,
      `Commit: ${data.commit_sha}`,
      `Window: ${data.started_at} .. ${data.finished_at}`,
      `Artifacts: ${data.artifact_count ?? 0} | Linked memories: ${memCount} | Linked prompts: ${promptCount}`,
      data.pending_reason ? `Pending reason: ${data.pending_reason}` : '',
    ].filter(Boolean).join('\n');
  } else if (data.action === 'reindex') {
    text = `Archive reindex: ${data.processed} processed, ${data.succeeded} indexed, ${data.failed} failed, ${data.stale} stale, ${data.remaining} remaining.`;
  } else if (data.action === 'get' || data.artifacts_markdown !== undefined) {
    const aid = data.archive_id ?? data.id;
    const wfType = data.workflow_type ?? 'planned';
    const offset = Number(data.offset ?? 0);
    const pageBytes = Number(data.page_bytes ?? Buffer.byteLength(String(data.artifacts_markdown ?? ''), 'utf8'));
    const totalBytes = Number(data.total_bytes ?? pageBytes);
    const paged = Boolean(data.has_more || offset > 0);
    const rangeSuffix = paged ? ` (bytes ${offset}–${offset + pageBytes} of ${totalBytes})` : '';

    if (offset > 0) {
      text = `Archive [${aid}] (${wfType}) ${inline(data.slug)}${rangeSuffix}\n\n${data.artifacts_markdown ?? ''}`;
    } else {
      const memIds = Array.isArray(data.linked_memory_ids) && data.linked_memory_ids.length > 0
        ? data.linked_memory_ids.join(', ')
        : 'none';
      const promptIds = Array.isArray(data.linked_prompt_ids) && data.linked_prompt_ids.length > 0
        ? data.linked_prompt_ids.join(', ')
        : 'none';
      const manifest = Array.isArray(data.artifacts_manifest) ? data.artifacts_manifest : [];
      const manifestLine = manifest.length > 0
        ? manifest.map((m: Data) => `${m.path} (${m.size}B)`).join(', ')
        : 'none';
      const rawSummary = String(data.summary ?? '');
      const displaySummary = rawSummary.length > 800 ? rawSummary.slice(0, 800) + '...' : rawSummary;

      text = [
        `Archive [${aid}] (${wfType}) ${inline(data.slug)}${rangeSuffix}`,
        `Commit: ${data.commit_sha}`,
        `Window: ${data.started_at} .. ${data.finished_at}`,
        `Summary: ${displaySummary}`,
        `Linked memories: ${memIds} | Linked prompts: ${promptIds}`,
        `Artifacts (${manifest.length}): ${manifestLine}`,
        '',
        String(data.artifacts_markdown ?? ''),
      ].join('\n');
    }
  } else if (Array.isArray(data.results)) {
    const showOwner = !!data.scope?.explicit_global || data.scope?.kind === 'global';
    text = [
      `${data.results.length} workflow archives on this page.`,
      ...data.results.map((item: Data) =>
        [
          `[${item.archive_id ?? item.id}] (${item.workflow_type}) ${inline(item.slug)} · ${String(item.commit_sha ?? '').slice(0, 12)}${showOwner ? ` (${owner(item)})` : ''}`,
          `Window: ${item.started_at} .. ${item.finished_at}`,
          item.excerpt || item.summary || '',
        ].filter(Boolean).join('\n'),
      ),
    ].join('\n\n');
    if (data.actual_mode && data.requested_mode && data.actual_mode !== data.requested_mode) {
      text += `\nSearch fallback: ${data.actual_mode}.`;
    }
  } else if (Array.isArray(data.items)) {
    const showOwner = !!data.scope?.explicit_global || data.scope?.kind === 'global';
    text = [
      `${data.items.length} workflow archives on this page.`,
      ...data.items.map((item: Data) =>
        [
          `[${item.archive_id ?? item.id}] (${item.workflow_type}) ${inline(item.slug)} · ${String(item.commit_sha ?? '').slice(0, 12)}${showOwner ? ` (${owner(item)})` : ''}`,
          `Window: ${item.started_at} .. ${item.finished_at}`,
          item.summary || '',
        ].filter(Boolean).join('\n'),
      ),
    ].join('\n\n');
  } else {
    return JSON.stringify(data);
  }

  if (data.notice) text += `\nNotice: ${data.notice}`;
  if (data.warnings?.length) text += `\nWarning: ${data.warnings.join('; ')}`;
  return text + continuation(data);
}

export function formatMemoryOutput(data: Data): string {
  if (isWorkflowArchiveEnvelope(data)) {
    return formatWorkflowArchiveOutput(data);
  }
  let text: string;
  if (data.action === 'save') {
    text = `Memory [${data.id}] saved${data.indexed ? ' and indexed.' : '; indexing pending. Do not save again to retry indexing.'}`;
    if (data.topic_key) text += `\nTopic key: ${data.topic_key}`;
  } else if (data.action === 'reindex') {
    text = `Reindex: ${data.processed} processed, ${data.succeeded} indexed, ${data.failed} failed, ${data.stale} stale, ${data.remaining} remaining.`;
  } else if (data.action === 'delete' || data.action === 'restore') {
    text = `Memory [${data.id}] ${data.action === 'delete' ? 'soft-deleted (recoverable).' : 'restored; indexing pending.'}`;
  } else if (data.operation === 'save_entity') {
    text = `Entity saved.\n${entity(data)}`;
  } else if (data.operation === 'save_relation') {
    text = `Relation [${data.id}] ${data.existed ? 'already exists' : 'saved'}: [${data.source_entity_id}] --${data.relation_type}--> [${data.target_entity_id}].`;
  } else if (data.operation === 'delete_relation') {
    text = `Relation [${data.id}] deleted.`;
  } else if (Array.isArray(data.results)) {
    text = memoryList(data.results, 'memory excerpts', !!data.scope?.explicit_global || data.scope?.kind === 'global');
    if (data.actual_mode !== data.requested_mode) text += `\nSearch fallback: ${data.actual_mode}.`;
  } else if (Array.isArray(data.nodes)) {
    text = `Graph root: [${data.root.id}]. ${data.nodes.length} entities, ${data.edges.length} relations.\n\n` +
      data.nodes.map(entity).join('\n\n');
    if (data.edges.length) text += '\n\n' + data.edges.map((edge: Data) =>
      `[${edge.id}] [${edge.source}] --${edge.type}--> [${edge.target}]`).join('\n');
    if (data.associations?.length) text += '\n\n' + data.associations.map((link: Data) =>
      `[${link.id}] Memory [${link.memory_id}] linked to entity [${link.entity_id}]`).join('\n');
    if (data.limits?.has_more) {
      const reached = ['depth', 'entity', 'byte'].filter((key) => data.limits[`${key}_limit`]);
      text += `\n\nPartial graph (${reached.join(', ')} limit). Use a focused graph root.`;
    }
  } else if (Array.isArray(data.entities)) {
    text = `${data.entities.length} entities on this page.\n\n${data.entities.map(entity).join('\n\n')}`;
  } else if (Array.isArray(data.records)) {
    text = `${data.records.length} user messages on this page.\n\n` + data.records.map((item: Data) =>
      `[${item.id}] ${item.created_at} (session:${item.session_id})\n${item.excerpt}`).join('\n\n');
  } else if (Array.isArray(data.items)) {
    const deleted = data.items[0]?.deleted_at !== undefined || !data.scope;
    text = memoryList(data.items, deleted ? 'deleted memories' : 'context excerpts', deleted || !!data.scope?.explicit_global);
  } else if (data.field) {
    const paged = data.has_more || data.offset > 0 || data.title_abbreviated;
    const progress = `${data.page_bytes} of ${data.total_field_bytes} bytes`;
    text = data.field === 'title'
      ? `[${data.id}] Title page (${progress})\n\n${data.title}`
      : `[${data.id}] ${data.title}${paged ? ` (content page; ${progress})` : ''}\n\n${data.content}`;
  } else if (typeof data.content === 'string' && data.session_id !== undefined) {
    const progress = data.has_more || data.offset > 0
      ? ` (bytes ${data.offset}–${data.offset + Buffer.byteLength(data.content, 'utf8')} of ${data.total_bytes})` : '';
    text = `Message [${data.id}] ${data.created_at} (session:${data.session_id})${progress}\n\n${data.content}`;
  } else if (data.canonical_name !== undefined) {
    text = entity(data);
  } else {
    // Unknown envelopes remain complete rather than silently losing fields.
    return JSON.stringify(data);
  }
  if (data.notice) text += `\nNotice: ${data.notice}`;
  if (data.warnings?.length) text += `\nWarning: ${data.warnings.join('; ')}`;
  return text + continuation(data);
}
