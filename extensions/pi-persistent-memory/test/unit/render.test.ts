import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolExecutionComponent, initTheme } from '@earendil-works/pi-coding-agent';
import { visibleWidth } from '@earendil-works/pi-tui';
import { createMemoryTools } from '../../src/tools/index.ts';

initTheme();

function plainLines(lines: string[]): string[] {
  return lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, '').trimEnd()).filter(Boolean);
}

function assertTransparentAndUnboxed(lines: string[]): void {
  const joined = lines.join('\n');
  assert.ok(!lines.some((line) => /\x1b\[(?:[^m;]*;)*(?:4[0-7]|48|10[0-7]|7)(?:;|m)/.test(line)), 'Memory rows must not apply a background');
  assert.doesNotMatch(joined, /[╭╮╰╯│]/);
}

function assertNoHints(lines: string[]): void {
  const plain = lines.join('\n').replace(/\x1b\[[0-9;]*m/g, '');
  assert.doesNotMatch(plain, /\b(to expand|to collapse|ctrl\+o|app\.tools\.expand)\b/i);
}

test('M5-A07: Transparent cyan inline brain/tool call, native collapsed state without hints', () => {
  const tools = createMemoryTools();
  const searchTool = tools.find((t) => t.name === 'memory_search')!;

  assert.equal((searchTool as any).compactToolRenderingVersion, 1);
  assert.equal(searchTool.renderShell, 'self');

  const mockUi = { requestRender: () => {} };
  const comp = new ToolExecutionComponent(
    'memory_search',
    'call-1',
    { query: 'test query' },
    {},
    searchTool as any,
    mockUi as any,
    process.cwd(),
  );

  // Pending call before result
  const pendingLines = comp.render(80);
  assert.equal(plainLines(pendingLines).length, 1);
  assert.match(plainLines(pendingLines)[0], /🧠 memory_search.*test query.*───/);
  assertTransparentAndUnboxed(pendingLines);
  assertNoHints(pendingLines);

  // New row defaults collapsed
  assert.equal((comp as any).expanded, false);

  // Partial execution state
  comp.updateResult({ content: [{ type: 'text', text: 'Executing...' }], isError: false }, true);
  const partialLines = comp.render(80);
  assert.ok(partialLines.length > 0);
  assert.equal(plainLines(partialLines).length, 1);
  assert.match(plainLines(partialLines)[0], /🧠 memory_search.*test query.*───.*Executing/);
  assertTransparentAndUnboxed(partialLines);
  assertNoHints(partialLines);

  // Finished result
  comp.updateResult(
    {
      content: [{ type: 'text', text: 'Detailed search result line 1\nDetailed search result line 2' }],
      details: { count: 2, has_more: false },
      isError: false,
    },
    false,
  );

  // Collapsed rendering includes count, separator, and NO expand hint
  const collapsedLines = comp.render(80);
  const collapsedText = collapsedLines.join('\n');
  assert.equal(plainLines(collapsedLines).length, 1, 'Collapsed call and result must share a single line');
  assert.match(collapsedText, /🧠 memory_search/);
  assert.match(collapsedText, /───/);
  assert.match(collapsedText, /\x1b\[38;2;135;206;250m/);
  assertTransparentAndUnboxed(collapsedLines);
  assertNoHints(collapsedLines);
  assert.match(collapsedText, /Found 2 result\(s\)/);
  assert.ok(!collapsedText.includes('Detailed search result line 1'));
});

test('M5-A07: Mouse primary click toggles expanded on SAME Pi state, keyboard path matches', () => {
  const tools = createMemoryTools();
  const getTool = tools.find((t) => t.name === 'memory_get')!;
  const mockUi = { requestRender: () => {} };

  const comp = new ToolExecutionComponent(
    'memory_get',
    'call-2',
    { id: 42 },
    {},
    getTool as any,
    mockUi as any,
    process.cwd(),
  );

  const fullContent = 'Full stored content of memory #42 with multiple detailed paragraphs.';
  comp.updateResult(
    {
      content: [{ type: 'text', text: fullContent }],
      details: { id: 42, has_more: false },
      isError: false,
    },
    false,
  );

  assert.equal((comp as any).expanded, false);
  comp.render(80);

  const handledLeft = comp.handleMouse({
    type: 'click',
    button: 'left',
    x: 2,
    y: 1,
    width: 80,
    height: 10,
    screenX: 2,
    screenY: 1,
    shift: false,
    alt: false,
    ctrl: false,
  });
  assert.equal(handledLeft?.handled, true);
  assert.equal((comp as any).expanded, true);

  const expandedLines = comp.render(80);
  const expandedText = expandedLines.join('\n');
  assert.ok(expandedText.includes(fullContent));
  assert.deepEqual(plainLines(expandedLines), [` ${fullContent}`]);
  assertTransparentAndUnboxed(expandedLines);
  assertNoHints(expandedLines);

  const handledLeft2 = comp.handleMouse({
    type: 'click',
    button: 'left',
    x: 2,
    y: 1,
    width: 80,
    height: 10,
    screenX: 2,
    screenY: 1,
    shift: false,
    alt: false,
    ctrl: false,
  });
  assert.equal(handledLeft2?.handled, true);
  assert.equal((comp as any).expanded, false);

  const handledRight = comp.handleMouse({
    type: 'click',
    button: 'right',
    x: 2,
    y: 1,
    width: 80,
    height: 10,
    screenX: 2,
    screenY: 1,
    shift: false,
    alt: false,
    ctrl: false,
  });
  assert.equal(handledRight, undefined);
  assert.equal((comp as any).expanded, false);

  comp.setExpanded(true);
  assert.equal((comp as any).expanded, true);
  comp.setExpanded(false);
  assert.equal((comp as any).expanded, false);
});

test('M5-A07: Width safety across terminals (0, 1, 2, 10, 20, 80) with CJK/emoji/combining/OSC and theme invalidation', () => {
  const tools = createMemoryTools();
  const saveTool = tools.find((t) => t.name === 'memory_save')!;
  const mockUi = { requestRender: () => {} };

  const comp = new ToolExecutionComponent(
    'memory_save',
    'call-3',
    { title: 'Wide chars 🚀 測試文本 café\u0301 日本語' },
    {},
    saveTool as any,
    mockUi as any,
    process.cwd(),
  );

  comp.updateResult(
    {
      content: [{ type: 'text', text: 'Saved wide text 🌍 🚀 測試文本 café\u0301 日本語 한국어 \x1b]8;;https://example.com\x07link\x1b]8;;\x07' }],
      details: { id: 99, status: 'saved', indexing_status: 'indexed' },
      isError: false,
    },
    false,
  );

  // Width 0 emits zero cells
  assert.equal(saveTool.renderCall!({ title: 'x' }, {} as any, {} as any).render(0).length, 0);
  assert.equal(saveTool.renderResult!({ content: [{ type: 'text', text: 'x' }], details: {} }, { expanded: false, isPartial: false }, {} as any, {} as any).render(0).length, 0);
  assert.equal(saveTool.renderResult!({ content: [{ type: 'text', text: 'x' }], details: {} }, { expanded: true, isPartial: false }, {} as any, {} as any).render(0).length, 0);

  for (const expanded of [false, true]) {
    comp.setExpanded(expanded);
    for (const width of [1, 2, 10, 20, 80]) {
      const rendered = comp.render(width);
      assert.ok(Array.isArray(rendered));
      for (const line of rendered) {
        const visWidth = visibleWidth(line);
        assert.ok(visWidth <= width, `Rendered line exceeded width ${width}: got ${visWidth} for "${line}"`);
      }
    }
  }

  assert.doesNotThrow(() => {
    comp.invalidate();
    comp.render(80);
  });
});

test('All twelve memory tools carry compactToolRenderingVersion: 1 and use one transparent cyan inline row and lossless expanded text', () => {
  const tools = createMemoryTools();
  assert.equal(tools.length, 12);
  for (const tool of tools) {
    assert.equal((tool as any).compactToolRenderingVersion, 1, tool.name);
    assert.equal(tool.renderShell, 'self', tool.name);
    const comp = new ToolExecutionComponent(tool.name, `call-${tool.name}`,
      { id: 42, query: 'prior decisions', title: 'Note', action: 'save' }, {}, tool as any,
      { requestRender() {} } as any, process.cwd());
    const text = 'First result block\nSecond result block';
    comp.updateResult({ content: [{ type: 'text', text }],
      details: { id: 42, count: 2, has_more: true, next_cursor: 'PRIVATE-CURSOR' }, isError: false }, false);
    const collapsed = comp.render(160);
    assert.equal(plainLines(collapsed).length, 1, tool.name);
    assert.match(plainLines(collapsed)[0], new RegExp(`🧠 ${tool.name}.*───`));
    assertTransparentAndUnboxed(collapsed);
    assertNoHints(collapsed);
    assert.match(collapsed.join(''), /\x1b\[38;2;135;206;250m/);
    comp.setExpanded(true);
    const expanded = comp.render(160);
    assert.deepEqual(plainLines(expanded), text.split('\n').map((l) => ` ${l}`), tool.name);
    assert.equal((tool as any).compactLeftMargin, 1, tool.name);
    assertTransparentAndUnboxed(expanded);
    assert.doesNotMatch(expanded.join('\n'), /PRIVATE-CURSOR|More data available|🧠|to expand/);
    comp.setExpanded(false);
    assert.equal(plainLines(comp.render(160)).length, 1, tool.name);
  }
});

test('Overflowing inline calls and collapsed headers wrap automatically without ellipsis clipping', () => {
  const tool = createMemoryTools().find((tool) => tool.name === 'memory_search')!;
  const comp = new ToolExecutionComponent(tool.name, 'long-call',
    { query: 'First line\nSecond line 🚀 測試文本 END_QUERY_MARKER' }, {}, tool as any,
    { requestRender() {} } as any, process.cwd());
  for (const width of [1, 2, 20, 80]) {
    const lines = comp.render(width);
    for (const line of lines) assert.ok(visibleWidth(line) <= width, `Width ${width}: ${visibleWidth(line)}`);
    assertTransparentAndUnboxed(lines);
  }
  const narrowCall = tool.renderCall!({ query: 'long query text without clipping END_QUERY_MARKER', mode: 'hybrid' }, {} as any, { state: {} } as any).render(30);
  assert.ok(narrowCall.length > 1, 'Overflowing call header must wrap onto multiple lines');
  assert.doesNotMatch(narrowCall.join('\n').replace(/\x1b\[[0-9;]*m/g, ''), /…(?=.*END_QUERY_MARKER)/);
  assert.match(narrowCall.map((line) => line.replace(/\x1b\[[0-9;]*m/g, '').slice(1)).join(' ').replace(/\s+/g, ' '), /END_QUERY_MARKER/);
  for (const line of narrowCall) {
    assert.ok(visibleWidth(line) <= 30);
    assert.ok(line.startsWith(' '));
  }

  const narrowResult = tool.renderResult!(
    { content: [{ type: 'text', text: 'body' }], details: { count: 7, has_more: true }, isError: false },
    { expanded: false, isPartial: false },
    {} as any,
    { args: { query: 'long query text END_RES_MARKER', mode: 'hybrid' }, state: {} } as any,
  ).render(32);
  assert.ok(narrowResult.length > 1, 'Overflowing collapsed result header must wrap');
  assert.doesNotMatch(narrowResult.join('\n'), /…/);
  assert.match(narrowResult.map((line) => line.replace(/\x1b\[[0-9;]*m/g, '').slice(1)).join(' ').replace(/\s+/g, ' '), /more available/);
  for (const line of narrowResult) {
    assert.ok(visibleWidth(line) <= 32);
    assert.ok(line.startsWith(' '));
  }
});

test('Expanded plain-text bodies use theme muted foreground with #7aa7b8 fallback while preserving existing ANSI colors', () => {
  const tool = createMemoryTools().find((t) => t.name === 'memory_get')!;
  const customTheme = {
    fg: (token: string, text: string) => (token === 'muted' ? `\x1b[38;2;10;20;30m${text}\x1b[39m` : text),
  };
  const payload = {
    content: [{ type: 'text' as const, text: 'Plain memory content\n\x1b[33mAmber diagnostic line\x1b[0m' }],
    details: { id: 7 },
    isError: false,
  };

  const withTheme = tool.renderResult!(payload, { expanded: true, isPartial: false }, customTheme as any, { state: {} } as any).render(80);
  const joinedTheme = withTheme.join('\n');
  assert.ok(joinedTheme.includes('\x1b[38;2;10;20;30mPlain memory content\x1b[39m'));
  assert.ok(joinedTheme.includes('\x1b[33mAmber diagnostic line\x1b[0m'));
  assert.ok(!joinedTheme.includes('\x1b[38;2;10;20;30m\x1b[33m'));

  const fallback = tool.renderResult!(payload, { expanded: true, isPartial: false }, undefined as any, { state: {} } as any).render(80);
  const joinedFallback = fallback.join('\n');
  assert.ok(joinedFallback.includes('\x1b[38;2;122;167;184mPlain memory content\x1b[39m'));
  assert.ok(joinedFallback.includes('\x1b[33mAmber diagnostic line\x1b[0m'));
});

test('Width 1 emits blank column and width 2 preserves intact wide graphemes (A漢B) via conditional margin omission', () => {
  const tool = createMemoryTools().find((t) => t.name === 'memory_get')!;
  const comp = tool.renderResult!(
    { content: [{ type: 'text', text: 'A漢B' }], details: { id: 1 }, isError: false },
    { expanded: true, isPartial: false },
    {} as any,
    { state: {} } as any,
  );
  assert.deepEqual(comp.render(0), []);
  assert.deepEqual(comp.render(1), [' ']);

  const w2 = comp.render(2);
  const stripped = w2.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ''));
  assert.ok(stripped.includes(' A'));
  assert.ok(stripped.includes('漢'));
  assert.ok(stripped.includes(' B'));
  for (const line of w2) {
    assert.ok(visibleWidth(line) <= 2, `width 2 exceeded: ${visibleWidth(line)}`);
  }
});

test('M5-A07: Error, empty, and partial states render deliberately without hints or exceptions', () => {
  const tools = createMemoryTools();
  const delTool = tools.find((t) => t.name === 'memory_delete')!;
  const mockUi = { requestRender: () => {} };

  const comp = new ToolExecutionComponent(
    'memory_delete',
    'call-4',
    { id: 999, owner_scope: 'project' },
    {},
    delTool as any,
    mockUi as any,
    process.cwd(),
  );

  // 1. Error state (collapsed)
  comp.updateResult(
    {
      content: [{ type: 'text', text: 'Error: target_not_found: Memory 999 not found' }],
      details: { error: 'target_not_found: Memory 999 not found' },
      isError: true,
    },
    false,
  );

  const errorCollapsed = comp.render(80);
  assert.match(errorCollapsed.join('\n'), /target_not_found/);
  assertNoHints(errorCollapsed);

  // 2. Error state (expanded)
  comp.setExpanded(true);
  const errorExpanded = comp.render(80);
  assert.deepEqual(plainLines(errorExpanded), [' Error: target_not_found: Memory 999 not found']);
  assert.doesNotMatch(errorExpanded.join('\n'), /Error details|🧠|to expand/);
  assertTransparentAndUnboxed(errorExpanded);

  // 3. Empty result
  comp.updateResult(
    {
      content: [],
      details: {},
      isError: false,
    },
    false,
  );
  const emptyExpanded = comp.render(80).join('\n');
  assert.equal(emptyExpanded.trim(), '', 'Expanded empty content must not invent text');

  // 4. Malformed inputs never throw
  assert.doesNotThrow(() => {
    delTool.renderCall!(null as any, undefined as any, undefined as any).render(80);
    delTool.renderResult!(null as any, undefined as any, undefined as any, undefined as any).render(80);
  });
});

test('MINI-003: memory_archive renders all 5 actions with workflow_type, continuation, error, partial, and width safety', () => {
  const archiveTool = createMemoryTools().find((t) => t.name === 'memory_archive')!;
  assert.ok(archiveTool, 'memory_archive tool must be registered');
  assert.equal((archiveTool as any).compactToolRenderingVersion, 1);
  assert.equal(archiveTool.renderShell, 'self');

  const cases: Array<{
    name: string;
    args: Record<string, unknown>;
    details: Record<string, unknown>;
    text: string;
    isError?: boolean;
    expectCollapsed?: RegExp[];
  }> = [
    {
      name: 'save planned',
      args: { action: 'save', change_dir: 'openspec/changes/my-change', summary: 'Planned summary', commit: 'abcdef1' },
      details: {
        action: 'save',
        id: 7,
        archive_id: 7,
        workflow_type: 'planned',
        slug: 'my-change',
        commit_sha: 'abcdef1234567890abcdef1234567890abcdef12',
        indexing_status: 'indexed',
      },
      text: 'Archive [7] saved (planned)',
      expectCollapsed: [/planned/i],
    },
    {
      name: 'save direct pending',
      args: { action: 'save', markdown_content: '# Direct', slug: 'quick-fix', summary: 'Direct summary', commit: 'abcdef1' },
      details: {
        action: 'save',
        id: 8,
        archive_id: 8,
        workflow_type: 'direct',
        slug: 'quick-fix',
        commit_sha: 'abcdef1234567890abcdef1234567890abcdef12',
        indexing_status: 'pending',
      },
      text: 'Archive [8] saved (direct); indexing pending',
      expectCollapsed: [/direct/i],
    },
    {
      name: 'search with continuation',
      args: { action: 'search', query: 'schema migration', mode: 'hybrid' },
      details: { action: 'search', count: 3, has_more: true, next_cursor: 'SECRET_CURSOR' },
      text: '[7] my-change (planned)\nSummary snippet',
      expectCollapsed: [/memory_archive/],
    },
    {
      name: 'list filtered by workflow_type',
      args: { action: 'list', workflow_type: 'direct' },
      details: { action: 'list', count: 2, workflow_type: 'direct', has_more: false },
      text: '[8] quick-fix (direct)',
      expectCollapsed: [/direct/i],
    },
    {
      name: 'get detail',
      args: { action: 'get', id: 7 },
      details: { action: 'get', id: 7, workflow_type: 'planned', offset: 0, page_bytes: 120, total_bytes: 120, has_more: false },
      text: 'Archive [7] my-change (planned)\n\n# Artifact: plan.md\nBody content',
      expectCollapsed: [/planned/i],
    },
    {
      name: 'reindex batch',
      args: { action: 'reindex' },
      details: { action: 'reindex', processed: 2, succeeded: 2, failed: 0, remaining: 0, has_more: false },
      text: 'Reindexed 2 archive(s): 2 indexed, 0 failed',
      expectCollapsed: [/memory_archive/],
    },
    {
      name: 'error state',
      args: { action: 'save', change_dir: 'missing', summary: 'x', commit: 'deadbeef' },
      details: { error: 'invalid_commit: commit not found' },
      text: 'Error: invalid_commit: commit not found',
      isError: true,
      expectCollapsed: [/invalid_commit/],
    },
  ];

  for (const tc of cases) {
    const comp = new ToolExecutionComponent(
      'memory_archive',
      `call-${tc.name}`,
      tc.args,
      {},
      archiveTool as any,
      { requestRender() {} } as any,
      process.cwd(),
    );

    // Partial state
    comp.updateResult({ content: [{ type: 'text', text: 'Working...' }], isError: false }, true);
    const partial = comp.render(100);
    assert.ok(partial.length > 0, `${tc.name} partial must render`);
    assertTransparentAndUnboxed(partial);
    assertNoHints(partial);

    // Completed collapsed state
    comp.updateResult(
      { content: [{ type: 'text', text: tc.text }], details: tc.details, isError: Boolean(tc.isError) },
      false,
    );
    const collapsed = comp.render(140);
    const collapsedPlain = plainLines(collapsed).join(' ');
    assert.match(collapsedPlain, /🧠 memory_archive.*───/, `${tc.name} collapsed header`);
    for (const pattern of tc.expectCollapsed ?? []) {
      assert.match(collapsedPlain, pattern, `${tc.name} collapsed must match ${pattern}`);
    }
    assertTransparentAndUnboxed(collapsed);
    assertNoHints(collapsed);

    // Expanded state preserves exact body text including blank lines
    comp.setExpanded(true);
    const expanded = comp.render(140);
    assert.deepEqual(
      expanded.map((l) => l.replace(/\x1b\[[0-9;]*m/g, '')).filter((l) => l.length > 0),
      tc.text.split('\n').map((l) => ` ${l}`),
      `${tc.name} expanded body`,
    );
    assertTransparentAndUnboxed(expanded);
    assertNoHints(expanded);

    // Width safety across narrow and standard terminals
    for (const width of [0, 1, 2, 10, 20, 80]) {
      for (const exp of [false, true]) {
        comp.setExpanded(exp);
        const lines = comp.render(width);
        if (width === 0) {
          assert.equal(lines.length, 0, `${tc.name} width 0 must emit 0 lines`);
        } else {
          for (const line of lines) {
            assert.ok(visibleWidth(line) <= width, `${tc.name} width ${width} (expanded=${exp}) exceeded: ${visibleWidth(line)}`);
          }
        }
      }
    }
  }
});

test('MINI-003 & MINI-004: memory_save surfaces supersedes #<id> and memory_deprecated renders all 4 actions with width safety', () => {
  const tools = createMemoryTools();
  const saveTool = tools.find((t) => t.name === 'memory_save')!;
  const saveComp = new ToolExecutionComponent(
    'memory_save',
    'call-save-superseded',
    { action: 'save', title: 'Updated Decision', type: 'decision' },
    {},
    saveTool as any,
    { requestRender() {} } as any,
    process.cwd(),
  );
  saveComp.updateResult(
    {
      content: [{ type: 'text', text: 'Memory [14] saved and indexed\nSuperseded: [9]' }],
      details: { action: 'save', id: 14, superseded_memory_id: 9, indexing_status: 'indexed', status: 'saved' },
      isError: false,
    },
    false,
  );
  const saveCollapsed = plainLines(saveComp.render(140)).join(' ');
  assert.match(saveCollapsed, /supersedes #9/i);
  assertTransparentAndUnboxed(saveComp.render(140));
  assertNoHints(saveComp.render(140));

  const deprecatedTool = tools.find((t) => t.name === 'memory_deprecated')!;
  assert.ok(deprecatedTool, 'memory_deprecated tool must be registered');
  assert.equal((deprecatedTool as any).compactToolRenderingVersion, 1);
  assert.equal(deprecatedTool.renderShell, 'self');

  const cases: Array<{
    name: string;
    args: Record<string, unknown>;
    details: Record<string, unknown>;
    text: string;
    isError?: boolean;
    expectCollapsed?: RegExp[];
  }> = [
    {
      name: 'list',
      args: { action: 'list', topic_key: 'arch/auth' },
      details: { domain: 'deprecated_memory', action: 'list', count: 2, has_more: false },
      text: '[5] Auth v1 (archive #1)\n[9] Auth v2 (archive #2)',
      expectCollapsed: [/memory_deprecated/, /list/i],
    },
    {
      name: 'search with continuation',
      args: { action: 'search', query: 'oauth token' },
      details: { domain: 'deprecated_memory', action: 'search', count: 3, has_more: true, next_cursor: 'SECRET_CURSOR' },
      text: '[5] Auth v1\nOld OAuth token flow',
      expectCollapsed: [/memory_deprecated/, /oauth token/i],
    },
    {
      name: 'get detail',
      args: { action: 'get', id: 5 },
      details: {
        domain: 'deprecated_memory',
        action: 'get',
        id: 5,
        superseded_by: 9,
        archive_id: 1,
        has_more: false,
      },
      text: 'Deprecated memory [5] Auth v1\nSuperseded by: [9] · Archive: [1]\n\nFull old body',
      expectCollapsed: [/memory_deprecated/, /5/],
    },
    {
      name: 'chain',
      args: { action: 'chain', topic_key: 'arch/auth' },
      details: {
        domain: 'deprecated_memory',
        action: 'chain',
        anchor_id: 14,
        total_versions: 3,
        count: 3,
        has_more: false,
      },
      text: 'Deprecation chain (3 versions):\nv1 [5] Auth v1 (deprecated, archive #1) -> [9]\nv2 [9] Auth v2 (deprecated, archive #2) -> [14]\nv3 [14] Auth v3 (active)',
      expectCollapsed: [/memory_deprecated/, /chain/i],
    },
    {
      name: 'error state',
      args: { action: 'get', id: 999 },
      details: { error: 'target_not_found: Deprecated memory 999 not found' },
      text: 'Error: target_not_found: Deprecated memory 999 not found',
      isError: true,
      expectCollapsed: [/target_not_found/],
    },
  ];

  for (const tc of cases) {
    const comp = new ToolExecutionComponent(
      'memory_deprecated',
      `call-dep-${tc.name}`,
      tc.args,
      {},
      deprecatedTool as any,
      { requestRender() {} } as any,
      process.cwd(),
    );

    // Partial state
    comp.updateResult({ content: [{ type: 'text', text: 'Working...' }], isError: false }, true);
    const partial = comp.render(100);
    assert.ok(partial.length > 0, `${tc.name} partial must render`);
    assertTransparentAndUnboxed(partial);
    assertNoHints(partial);

    // Completed collapsed state
    comp.updateResult(
      { content: [{ type: 'text', text: tc.text }], details: tc.details, isError: Boolean(tc.isError) },
      false,
    );
    const collapsed = comp.render(140);
    const collapsedPlain = plainLines(collapsed).join(' ');
    assert.match(collapsedPlain, /🧠 memory_deprecated.*───/, `${tc.name} collapsed header`);
    for (const pattern of tc.expectCollapsed ?? []) {
      assert.match(collapsedPlain, pattern, `${tc.name} collapsed must match ${pattern}`);
    }
    assertTransparentAndUnboxed(collapsed);
    assertNoHints(collapsed);

    // Expanded state preserves exact body text
    comp.setExpanded(true);
    const expanded = comp.render(140);
    assert.deepEqual(
      expanded.map((l) => l.replace(/\x1b\[[0-9;]*m/g, '')).filter((l) => l.length > 0),
      tc.text.split('\n').map((l) => ` ${l}`),
      `${tc.name} expanded body`,
    );
    assertTransparentAndUnboxed(expanded);
    assertNoHints(expanded);

    // Width safety across narrow and standard terminals
    for (const width of [0, 1, 2, 10, 20, 80]) {
      for (const exp of [false, true]) {
        comp.setExpanded(exp);
        const lines = comp.render(width);
        if (width === 0) {
          assert.equal(lines.length, 0, `${tc.name} width 0 must emit 0 lines`);
        } else {
          for (const line of lines) {
            assert.ok(visibleWidth(line) <= width, `${tc.name} width ${width} (expanded=${exp}) exceeded: ${visibleWidth(line)}`);
          }
        }
      }
    }
  }
});
