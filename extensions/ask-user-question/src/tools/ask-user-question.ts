import { DynamicBorder, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { answersText } from "../core/answers.ts";
import { QuestionParamsSchema } from "../core/schema.ts";
import { validateQuestionnaire } from "../core/validate.ts";
import { QuestionnaireInteraction } from "../render/interaction.ts";
import { COMPACT_TOOL_RENDERING, renderQuestionCall, renderQuestionResult } from "../render/index.ts";
import { QuestionnaireView, type QuestionnaireResult } from "../render/questionnaire-view.ts";
import type { QuestionnaireDetails } from "../types.ts";

export async function getNtfyUrl(): Promise<string | undefined> {
  if (process.env.PI_NTFY_URL) return process.env.PI_NTFY_URL.trim();
  if (process.env.NTFY_TOPIC_URL) return process.env.NTFY_TOPIC_URL.trim();

  try {
    const { existsSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { homedir } = await import("node:os");

    const candidatePaths = [
      join(process.cwd(), ".env"),
      join(homedir(), ".pi", "agent", ".env"),
    ];

    for (const envPath of candidatePaths) {
      if (existsSync(envPath)) {
        const content = readFileSync(envPath, "utf8");
        for (const line of content.split("\n")) {
          const trimmed = line.trim();
          if (trimmed.startsWith("#") || !trimmed.includes("=")) continue;
          const [key, ...vals] = trimmed.split("=");
          const val = vals.join("=").trim().replace(/^['"]|['"]$/g, "");
          if ((key.trim() === "PI_NTFY_URL" || key.trim() === "NTFY_TOPIC_URL") && val) {
            return val;
          }
        }
      }
    }
  } catch {
    // Ignore reading error
  }
  return undefined;
}

export async function notifyNtfyQuestion(header?: string, question?: string): Promise<void> {
  const url = await getNtfyUrl();
  if (!url) return;

  try {
    const title = header ? `Pi: ${header}` : "Pi necesita tu atención";
    const body = question || "Pi requiere una decisión o intervención humana.";
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Title: title,
        Priority: "high",
        Tags: "question,warning",
        "Content-Type": "text/plain; charset=utf-8",
      },
      body,
      signal: AbortSignal.timeout(3000),
    });
    await response.body?.cancel();
  } catch {
    // Best effort: network errors must never interrupt tool execution.
  }
}

/** Open/free-text decisions only; closed authorization domains use their own UI. */
export function registerQuestionTool(pi: ExtensionAPI): void {
  const tool: ToolDefinition<typeof QuestionParamsSchema, QuestionnaireDetails> = {
    name: "ask_user_question",
    label: "Ask User Question",
    description: "Ask one to six structured questions, each with two to five ordered options, optional previews, multiple selection and an always-available free-text response. Requires the interactive Pi TUI.",
    promptSnippet: "Ask the user for necessary decisions through a native interactive questionnaire.",
    promptGuidelines: [
      "Use ask_user_question only for open user-owned product/design decisions (discover code/env facts yourself first); do not interview on clear tasks. Batch up to six questions only when independent and permitted; defer dependent choices.",
      "Write in the user's language with concise headers and two to five honest options (labels <=60 chars; multiSelect only if non-exclusive). Explain why the decision is needed, relevant background, and each option's consequences, trade-offs, and practical differences (recommendations allowed without preselecting).",
      "Treat free text (Type something.) as the user's actual answer, never an implicit approval. On cancellation, stop dependent work and wait—never guess, retry automatically, or treat cancel as approval.",
      "Never use ask_user_question for closed-domain provider consent, security confirmations, or exact opaque-token authorizations; if unavailable or limits do not fit, ask in chat without omitting options.",
    ],
    exposure: "model-only",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    executionMode: "sequential",
    parameters: QuestionParamsSchema,
    async execute(_id, params, signal, _onUpdate, ctx) {
      signal?.throwIfAborted();
      const error = validateQuestionnaire(params);
      if (error) throw new Error(`Invalid questionnaire: ${error.message}`);
      if (ctx.mode !== "tui") throw new Error("ask_user_question requires the interactive TUI; ask the user in chat instead.");

      const firstQ = params.questions[0];
      void notifyNtfyQuestion(firstQ?.header, firstQ?.question);

      let removeAbortListener = () => {};
      let selection: QuestionnaireResult;
      try {
        selection = await ctx.ui.custom<QuestionnaireResult>((tui, theme, keybindings, done) => {
          let settled = false;
          const finish = (result: QuestionnaireResult) => {
            if (settled) return;
            settled = true;
            removeAbortListener();
            done(result);
          };
          const abort = () => finish({ cancelled: true, answers: [] });
          const view = new QuestionnaireView({ questions: params.questions, theme, keybindings, onComplete: finish });
          const container = new QuestionnaireInteraction(view, () => tui.requestRender(), () => {
            removeAbortListener();
            finish({ cancelled: true, answers: [] });
          });
          container.addChild(new DynamicBorder((text) => theme.fg("accent", text)));
          container.addChild(view);
          container.addChild(new DynamicBorder((text) => theme.fg("accent", text)));
          if (signal) {
            removeAbortListener = () => signal.removeEventListener("abort", abort);
            signal.addEventListener("abort", abort, { once: true });
            // Queue an already-aborted completion until Pi mounts the component.
            if (signal.aborted) queueMicrotask(abort);
          }
          return container;
        });
      } finally { removeAbortListener(); }
      signal?.throwIfAborted();
      if (!selection || selection.cancelled) {
        return { content: [{ type: "text", text: "User cancelled the questionnaire. No decision was accepted; stop dependent work and wait for the user." }], details: { cancelled: true } };
      }
      return { content: [{ type: "text", text: answersText(selection.answers) }], details: { answers: selection.answers } };
    },
    renderShell: "self",
    ...COMPACT_TOOL_RENDERING,
    renderCall: renderQuestionCall,
    renderResult: renderQuestionResult,
  };
  pi.registerTool(tool);
}
