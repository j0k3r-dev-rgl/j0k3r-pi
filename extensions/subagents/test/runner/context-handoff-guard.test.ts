import { describe, it, expect, vi } from 'vitest';
import type { SubagentDefinition, SubagentsConfig } from '../../src/types.js';
import {
  INLINE_CONTEXT_GUARD_NAME,
  INLINE_CONTEXT_GUARD_PATH,
  SUBAGENT_CONTEXT_HANDOFF_THRESHOLD_PERCENT,
  SUBAGENT_CONTEXT_HARD_CEILING_PERCENT,
  SUBAGENT_CONTEXT_MAX_WRAPUP_MD_WRITES,
  createSubagentContextHandoffGuard,
} from '../../src/runner/context-handoff-guard.js';

describe('subagent context handoff guard', () => {
  it('allows all tool calls and does not steer or append notice below 90%', async () => {
    const onTriggered = vi.fn();
    const guard = createSubagentContextHandoffGuard({ onTriggered });
    const steer = vi.fn(async () => undefined);
    guard.bindSession({ steer });

    const ctx = {
      getContextUsage: () => ({ tokens: 170_000, contextWindow: 200_000, percent: 85 }),
    };

    const readResult = guard.evaluateToolCall({ toolName: 'read', input: { path: 'src/app.ts' } }, ctx);
    expect(readResult).toBeUndefined();

    await guard.handleTurnEnd({
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'src/app.ts' } }],
      },
    }, ctx);

    expect(steer).not.toHaveBeenCalled();
    expect(onTriggered).not.toHaveBeenCalled();
    expect(guard.getState().triggered).toBe(false);
    expect(guard.appendHandoffNoticeIfNeeded('All done.')).toBe('All done.');
  });

  it('blocks non-markdown tools at >= 90% with handoff instructions, while allowing bounded .md wrap-up writes and report_orchestrator', () => {
    const onTriggered = vi.fn();
    const guard = createSubagentContextHandoffGuard({ onTriggered });

    const ctx90 = {
      getContextUsage: () => ({ tokens: 180_000, contextWindow: 200_000, percent: 90 }),
    };

    const blockedRead = guard.evaluateToolCall({ toolName: 'read', input: { path: 'src/index.ts' } }, ctx90);
    expect(blockedRead?.block).toBe(true);
    expect(blockedRead?.reason).toContain('90.0%');
    expect(blockedRead?.reason).toContain('.md');
    expect(blockedRead?.reason.toLowerCase()).toContain('clean context');
    expect(onTriggered).toHaveBeenCalledTimes(1);

    const blockedCodeEdit = guard.evaluateToolCall({ toolName: 'edit', input: { path: 'src/index.ts' } }, ctx90);
    expect(blockedCodeEdit?.block).toBe(true);

    const blockedCodeWrite = guard.evaluateToolCall({ toolName: 'write', input: { file_path: 'src/new.ts' } }, ctx90);
    expect(blockedCodeWrite?.block).toBe(true);

    const allowedReport = guard.evaluateToolCall({ toolName: 'report_orchestrator', input: { report: 'wrapping up' } }, ctx90);
    expect(allowedReport).toBeUndefined();

    // Up to SUBAGENT_CONTEXT_MAX_WRAPUP_MD_WRITES (2) markdown writes/edits are allowed while < 96%
    expect(SUBAGENT_CONTEXT_MAX_WRAPUP_MD_WRITES).toBe(2);
    const mdWrite1 = guard.evaluateToolCall({ toolName: 'write', input: { path: '/tmp/checkpoint.md' } }, ctx90);
    expect(mdWrite1).toBeUndefined();
    const mdEdit2 = guard.evaluateToolCall({ toolName: 'edit', input: { file_path: 'openspec/changes/x/APPLY.MD ' } }, ctx90);
    expect(mdEdit2).toBeUndefined();

    // Third markdown write is blocked to prevent looping into 98%
    const mdWrite3 = guard.evaluateToolCall({ toolName: 'write', input: { path: '/tmp/checkpoint.md' } }, ctx90);
    expect(mdWrite3?.block).toBe(true);
    expect(guard.getState().wrapupMdWrites).toBe(2);
  });

  it('blocks even .md writes and report_orchestrator at hard ceiling (>= 96%)', () => {
    const guard = createSubagentContextHandoffGuard();
    const ctx96 = {
      getContextUsage: () => ({ tokens: 192_000, contextWindow: 200_000, percent: SUBAGENT_CONTEXT_HARD_CEILING_PERCENT }),
    };

    expect(guard.evaluateToolCall({ toolName: 'write', input: { path: 'progress.md' } }, ctx96)?.block).toBe(true);
    expect(guard.evaluateToolCall({ toolName: 'report_orchestrator', input: { report: 'hi' } }, ctx96)?.block).toBe(true);
  });

  it('steers once on turn_end when >= 90% and assistant has pending tool calls, and skips steering on final response', async () => {
    const guard = createSubagentContextHandoffGuard();
    const steer = vi.fn(async () => undefined);
    guard.bindSession({ steer });

    const ctx91 = {
      getContextUsage: () => ({ tokens: 182_000, contextWindow: 200_000, percent: 91 }),
    };

    // Turn with tool call -> steers once
    await guard.handleTurnEnd({
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command: 'ls' } }],
      },
    }, ctx91);
    expect(steer).toHaveBeenCalledTimes(1);
    expect(String((steer.mock.calls[0] as unknown[])[0])).toContain('91.0%');
    expect(String((steer.mock.calls[0] as unknown[])[0]).toLowerCase()).toContain('new subagent');

    // Second turn -> does not steer again
    await guard.handleTurnEnd({
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'tc2', name: 'write', arguments: { path: 'handoff.md' } }],
      },
    }, ctx91);
    expect(steer).toHaveBeenCalledTimes(1);

    // Separate guard where assistant already ended without tool calls -> no steer needed, still records triggered
    const guardFinal = createSubagentContextHandoffGuard();
    const steerFinal = vi.fn(async () => undefined);
    guardFinal.bindSession({ steer: steerFinal });

    await guardFinal.handleTurnEnd({
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Partial progress summary.' }],
      },
    }, ctx91);

    expect(steerFinal).not.toHaveBeenCalled();
    expect(guardFinal.getState().triggered).toBe(true);
    const wrapped = guardFinal.appendHandoffNoticeIfNeeded('Partial progress summary.');
    expect(wrapped).toContain('Subagent context guard');
    expect(wrapped).toContain('launch a new subagent with a clean context');
    // Idempotent if called twice
    expect(guardFinal.appendHandoffNoticeIfNeeded(wrapped)).toBe(wrapped);
  });

  it('handles missing/invalid usage gracefully, falls back to message usage, and survives steer failures', async () => {
    const guard = createSubagentContextHandoffGuard();
    const steer = vi.fn(async () => {
      throw new Error('steer failed');
    });
    guard.bindSession({ steer, model: { contextWindow: 200_000 } });

    // Null / invalid context usage does not throw or trigger
    expect(guard.evaluateToolCall({ toolName: 'read', input: { path: 'a.ts' } }, { getContextUsage: () => null })).toBeUndefined();
    expect(guard.evaluateToolCall({ toolName: 'read', input: { path: 'a.ts' } }, { getContextUsage: () => ({ tokens: null, contextWindow: 0, percent: Number.NaN }) })).toBeUndefined();
    expect(guard.getState().triggered).toBe(false);

    // Fallback to assistant message usage.totalTokens / model.contextWindow
    await expect(
      guard.handleTurnEnd(
        {
          message: {
            role: 'assistant',
            usage: { totalTokens: 184_000 },
            content: [{ type: 'toolCall', id: 'tc1', name: 'read', arguments: {} }],
          },
        },
        { getContextUsage: () => null },
      ),
    ).resolves.toBeUndefined();

    expect(guard.getState().triggered).toBe(true);
    expect(guard.getState().maxObservedPercent).toBeCloseTo(92, 1);
    expect(steer).toHaveBeenCalledTimes(1);
  });

  it('integrates with sdkSubagentRunner: registers inline extension, preserves turn_end only for guard, blocks tools at >=90%, steers, and appends handoff notice', async () => {
    vi.resetModules();

    const capturedHandlers = new Map<string, Function[]>();
    let capturedExtensionsOverride: ((base: any) => any) | undefined;
    let capturedFactoryNames: string[] = [];

    class MockDefaultResourceLoader {
      reload = vi.fn(async () => undefined);
      constructor(options: any) {
        capturedExtensionsOverride = options.extensionsOverride;
        capturedFactoryNames = (options.extensionFactories ?? []).map((ext: any) => ext.name);
        for (const ext of options.extensionFactories ?? []) {
          if (ext.name === INLINE_CONTEXT_GUARD_NAME) {
            ext.factory({
              on: (event: string, handler: Function) => {
                const list = capturedHandlers.get(event) ?? [];
                list.push(handler);
                capturedHandlers.set(event, list);
              },
            });
          }
        }
      }
    }

    const steer = vi.fn(async () => undefined);
    let blockedDecision: any;
    let allowedMdDecision: any;
    const session = {
      model: { provider: 'cliproxyapi', id: 'claude-test', contextWindow: 200_000 },
      messages: [{ role: 'assistant', content: 'Saved checkpoint to progress.md.' }],
      getContextUsage: () => ({ tokens: 184_000, contextWindow: 200_000, percent: 92 }),
      steer,
      subscribe: vi.fn(() => vi.fn()),
      prompt: vi.fn(async () => {
        const fakeCtx = { getContextUsage: session.getContextUsage, model: session.model };
        for (const handler of capturedHandlers.get('tool_call') ?? []) {
          blockedDecision = await handler({ toolName: 'bash', input: { command: 'rg foo' } }, fakeCtx);
          allowedMdDecision = await handler({ toolName: 'write', input: { path: 'progress.md', content: '# progress' } }, fakeCtx);
        }
        for (const handler of capturedHandlers.get('turn_end') ?? []) {
          await handler({
            message: {
              role: 'assistant',
              content: [{ type: 'toolCall', id: 'tc1', name: 'bash', arguments: {} }],
            },
          }, fakeCtx);
        }
      }),
      abort: vi.fn(async () => undefined),
      sessionManager: {
        getSessionId: () => 'child-ctx-guard-1',
        getSessionFile: () => '/tmp/child-ctx-guard-1.jsonl',
        getBranch: () => [],
      },
    };

    vi.doMock('@earendil-works/pi-coding-agent', () => ({
      DefaultResourceLoader: MockDefaultResourceLoader,
      createEventBus: () => ({ emit: vi.fn(), on: vi.fn() }),
      getAgentDir: () => '/agent-dir',
      SessionManager: {
        inMemory: () => session.sessionManager,
        create: async () => session.sessionManager,
      },
      createAgentSession: vi.fn(async () => ({ session })),
    }));

    const { sdkSubagentRunner } = await import('../../src/runner.js');
    const activities: string[] = [];

    const definition: SubagentDefinition = {
      name: 'worker',
      description: 'worker subagent',
      filePath: '/tmp/worker.md',
      instructions: 'do work',
      tools: ['read', 'bash', 'write'],
    };
    const config: SubagentsConfig = {
      timeout_ms: 5000,
      stall_timeout_ms: 5000,
      max_concurrency: 1,
      default_tools: ['read'],
      model_profiles: {},
      session_resources: 'lean',
    };

    const runResult = await sdkSubagentRunner({
      definition,
      task: 'investigate codebase',
      cwd: '/workspace',
      ctx: { model: session.model, sessionManager: { getSessionId: () => 'parent-1' } },
      config,
      signal: new AbortController().signal,
      onActivity: (activity) => {
        if (activity.message) activities.push(activity.message);
      },
    });

    expect(capturedFactoryNames).toContain(INLINE_CONTEXT_GUARD_NAME);
    expect(blockedDecision?.block).toBe(true);
    expect(allowedMdDecision).toBeUndefined();
    expect(steer).toHaveBeenCalledTimes(1);
    expect(activities.some((msg) => msg.includes('92.0%') && msg.includes(`${SUBAGENT_CONTEXT_HANDOFF_THRESHOLD_PERCENT}%`))).toBe(true);
    expect(runResult.result).toContain('Saved checkpoint to progress.md.');
    expect(runResult.result).toContain('Subagent context guard');
    expect(runResult.result).toContain('launch a new subagent with a clean context');

    // Verify isolateSubagentExtensions keeps turn_end for guard only, and strips it from other extensions
    expect(capturedExtensionsOverride).toBeTypeOf('function');
    const isolated = capturedExtensionsOverride!({
      extensions: [
        {
          path: INLINE_CONTEXT_GUARD_PATH,
          handlers: new Map([
            ['tool_call', [vi.fn()]],
            ['turn_end', [vi.fn()]],
            ['message_start', [vi.fn()]],
          ]),
        },
        {
          path: '/other/extension.ts',
          handlers: new Map([
            ['tool_call', [vi.fn()]],
            ['turn_end', [vi.fn()]],
          ]),
        },
      ],
    });
    expect([...isolated.extensions[0].handlers.keys()].sort()).toEqual(['tool_call', 'turn_end']);
    expect([...isolated.extensions[1].handlers.keys()]).toEqual(['tool_call']);
  });
});
