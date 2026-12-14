export const SUBAGENT_CONTEXT_HANDOFF_THRESHOLD_PERCENT = 90;
export const SUBAGENT_CONTEXT_HARD_CEILING_PERCENT = 96;
export const SUBAGENT_CONTEXT_MAX_WRAPUP_MD_WRITES = 2;

export const INLINE_CONTEXT_GUARD_NAME = 'subagent-context-guard-v1';
export const INLINE_CONTEXT_GUARD_PATH = `<inline:${INLINE_CONTEXT_GUARD_NAME}>`;

const HANDOFF_NOTICE_MARKER = '[Subagent context guard';

export interface SubagentContextGuardOptions {
  thresholdPercent?: number;
  hardCeilingPercent?: number;
  maxWrapupMdWrites?: number;
  onTriggered?: (info: { percent: number; thresholdPercent: number }) => void;
}

export interface SubagentContextGuardState {
  triggered: boolean;
  maxObservedPercent: number;
  steered: boolean;
  wrapupMdWrites: number;
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function percentFromContextUsage(usage: unknown): number | null {
  if (!usage || typeof usage !== 'object') return null;
  const record = usage as { tokens?: unknown; contextWindow?: unknown; percent?: unknown };
  if (typeof record.percent === 'number' && Number.isFinite(record.percent) && record.percent >= 0) {
    return record.percent;
  }
  if (typeof record.tokens === 'number' && Number.isFinite(record.tokens) && record.tokens >= 0 && isFinitePositive(record.contextWindow)) {
    return (record.tokens / record.contextWindow) * 100;
  }
  return null;
}

function percentFromAssistantMessage(message: unknown, contextWindow: unknown): number | null {
  if (!message || typeof message !== 'object' || !isFinitePositive(contextWindow)) return null;
  const usage = (message as { usage?: unknown }).usage;
  if (!usage || typeof usage !== 'object') return null;
  const record = usage as { totalTokens?: unknown; input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown };
  const totalTokens = isFinitePositive(record.totalTokens)
    ? record.totalTokens
    : (
        (typeof record.input === 'number' && Number.isFinite(record.input) ? record.input : 0) +
        (typeof record.output === 'number' && Number.isFinite(record.output) ? record.output : 0) +
        (typeof record.cacheRead === 'number' && Number.isFinite(record.cacheRead) ? record.cacheRead : 0) +
        (typeof record.cacheWrite === 'number' && Number.isFinite(record.cacheWrite) ? record.cacheWrite : 0)
      );
  if (!isFinitePositive(totalTokens)) return null;
  return (totalTokens / contextWindow) * 100;
}

function assistantMessageHasToolCalls(message: unknown): boolean {
  if (!message || typeof message !== 'object') return false;
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return false;
  return content.some((part) => part && typeof part === 'object' && (part as { type?: unknown }).type === 'toolCall');
}

function extractToolTargetPath(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const record = input as { path?: unknown; file_path?: unknown; file?: unknown };
  const raw = record.path ?? record.file_path ?? record.file;
  return typeof raw === 'string' ? raw.trim() : '';
}

function isMarkdownWrapupToolCall(toolName: string, input: unknown): boolean {
  if (toolName !== 'write' && toolName !== 'edit') return false;
  const target = extractToolTargetPath(input).toLowerCase();
  return target.endsWith('.md');
}

function buildContextHandoffBlockReason(percent: number, thresholdPercent: number, mdWritesRemaining: number): string {
  const mdHint = mdWritesRemaining > 0
    ? 'If you need to record your progress in your assigned .md artifact (or a checkpoint .md file), you may write/edit that .md now; otherwise respond directly.'
    : 'Do not invoke any more tools—emit your final handoff response immediately.';
  return [
    `Subagent context limit reached (${percent.toFixed(1)}% >= ${thresholdPercent}%).`,
    'Stop all new exploration, commands, and code edits immediately.',
    mdHint,
    'Include completed work, modified files, checks executed, and exact remaining steps, and explicitly instruct the orchestrator to launch a new subagent with a clean context to continue (do not resume this saturated session).',
  ].join(' ');
}

function buildContextHandoffSteeringMessage(percent: number, thresholdPercent: number): string {
  return [
    `Context threshold reached (${percent.toFixed(1)}% >= ${thresholdPercent}%).`,
    'Stop new work immediately. Record your progress (completed work, modified files, checks run, and exact remaining steps) in your assigned .md artifact if applicable or directly in your final response, and explicitly tell the orchestrator to launch a new subagent with a clean context to continue.',
  ].join(' ');
}

export function createSubagentContextHandoffGuard(options?: SubagentContextGuardOptions) {
  const thresholdPercent = options?.thresholdPercent ?? SUBAGENT_CONTEXT_HANDOFF_THRESHOLD_PERCENT;
  const hardCeilingPercent = options?.hardCeilingPercent ?? SUBAGENT_CONTEXT_HARD_CEILING_PERCENT;
  const maxWrapupMdWrites = options?.maxWrapupMdWrites ?? SUBAGENT_CONTEXT_MAX_WRAPUP_MD_WRITES;

  let triggered = false;
  let maxObservedPercent = 0;
  let steered = false;
  let wrapupMdWrites = 0;
  let sessionRef: any = undefined;

  function resolveContextPercent(ctx: any, eventMessage?: unknown): number | null {
    try {
      const fromCtx = percentFromContextUsage(ctx?.getContextUsage?.());
      if (fromCtx !== null) return fromCtx;
    } catch {}
    try {
      const fromSession = percentFromContextUsage(sessionRef?.getContextUsage?.());
      if (fromSession !== null) return fromSession;
    } catch {}
    const contextWindow = ctx?.model?.contextWindow ?? sessionRef?.model?.contextWindow;
    return percentFromAssistantMessage(eventMessage, contextWindow);
  }

  function markTriggered(percent: number): void {
    if (percent > maxObservedPercent) maxObservedPercent = percent;
    if (!triggered) {
      triggered = true;
      try {
        options?.onTriggered?.({ percent, thresholdPercent });
      } catch {}
    }
  }

  function evaluateToolCall(event: any, ctx: any): { block: true; reason: string } | undefined {
    const measured = resolveContextPercent(ctx);
    const effectivePercent = measured ?? (triggered ? maxObservedPercent : null);
    if (effectivePercent === null) return undefined;
    if (effectivePercent < thresholdPercent && !triggered) return undefined;

    markTriggered(effectivePercent);

    const toolName = typeof event?.toolName === 'string'
      ? event.toolName
      : (typeof event?.name === 'string' ? event.name : '');
    const underHardCeiling = effectivePercent < hardCeilingPercent;

    if (underHardCeiling && toolName === 'report_orchestrator') {
      return undefined;
    }

    if (underHardCeiling && isMarkdownWrapupToolCall(toolName, event?.input) && wrapupMdWrites < maxWrapupMdWrites) {
      wrapupMdWrites += 1;
      return undefined;
    }

    const mdWritesRemaining = underHardCeiling ? Math.max(0, maxWrapupMdWrites - wrapupMdWrites) : 0;
    return {
      block: true,
      reason: buildContextHandoffBlockReason(effectivePercent, thresholdPercent, mdWritesRemaining),
    };
  }

  async function handleTurnEnd(event: any, ctx: any): Promise<void> {
    const measured = resolveContextPercent(ctx, event?.message);
    if (measured === null || measured < thresholdPercent) return;

    markTriggered(measured);

    if (steered) return;
    if (!assistantMessageHasToolCalls(event?.message)) return;
    if (typeof sessionRef?.steer !== 'function') return;

    steered = true;
    try {
      await Promise.resolve(sessionRef.steer(buildContextHandoffSteeringMessage(measured, thresholdPercent)));
    } catch {}
  }

  function appendHandoffNoticeIfNeeded(result: string): string {
    if (!triggered) return result;
    if (result.includes(HANDOFF_NOTICE_MARKER)) return result;
    const pct = (maxObservedPercent || thresholdPercent).toFixed(1);
    const notice = `${HANDOFF_NOTICE_MARKER} (${pct}% >= ${thresholdPercent}%): context limit reached. To continue any remaining work, launch a new subagent with a clean context using the recorded progress or .md artifact above instead of continuing this session.]`;
    return result.trim() ? `${result.trimEnd()}\n\n${notice}` : notice;
  }

  const extensionFactory = {
    name: INLINE_CONTEXT_GUARD_NAME,
    factory: (pi: any) => {
      if (typeof pi?.on !== 'function') return;
      pi.on('tool_call', (event: any, ctx: any) => evaluateToolCall(event, ctx));
      pi.on('turn_end', async (event: any, ctx: any) => handleTurnEnd(event, ctx));
    },
  };

  return {
    extensionFactory,
    bindSession(session: any) {
      sessionRef = session;
    },
    evaluateToolCall,
    handleTurnEnd,
    appendHandoffNoticeIfNeeded,
    getState(): SubagentContextGuardState {
      return {
        triggered,
        maxObservedPercent,
        steered,
        wrapupMdWrites,
      };
    },
  };
}
