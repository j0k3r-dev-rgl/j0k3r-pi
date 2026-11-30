import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { type Theme, type ToolRenderResultOptions, highlightCode } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { AMBER, CYAN, DIM, LIME, RED, electric, formatDuration, mutedText } from "./borders.js";
import {
	COMPACT_LEFT_MARGIN_KEY,
	COMPACT_LEFT_MARGIN_VALUE,
	COMPACT_TOOL_RENDERING_KEY,
	COMPACT_TOOL_RENDERING_VERSION,
	CompactToolRow,
	type CompactRowState,
	abbreviateHome,
	compactHeader,
	completedStatus,
	countLines,
	expandedLines,
	failedStatus,
	firstLine,
	mutedExpandedLines,
	resultText,
	runningStatus,
	summarizeArgs,
} from "./compact.js";

export interface CodemodeArgs {
	code?: string;
}

export type CodemodeNestedCallStatus = "running" | "ok" | "error" | "cancelled";

export interface CodemodeNestedCall {
	id: string;
	name: string;
	args: string;
	status: CodemodeNestedCallStatus;
	durationMs?: number;
	error?: string;
	cost?: number;
}

export interface CodemodeToolDetails {
	calls?: CodemodeNestedCall[];
	fullOutputPath?: string;
	nextCursor?: string;
	continuation?: string;
}

const SCRIPT_HEADER_RE = /^Script (completed|failed)\nWall time ([\d.]+) seconds\nOutput:\n?/;
const TOOL_CALL_RE = /\b(?:tools|models)\.([a-zA-Z_$][a-zA-Z0-9_$]*)\b/g;

function extractCodeToolSummary(code: string | undefined): string {
	if (typeof code !== "string" || code.trim() === "") return "";
	const counts = new Map<string, number>();
	for (const match of code.matchAll(TOOL_CALL_RE)) {
		const name = match[1];
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	if (counts.size === 0) return "";
	return [...counts.entries()].map(([name, count]) => (count > 1 ? `${name}×${count}` : name)).join(", ");
}

function formatCallDuration(ms: number | undefined): string {
	if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
	return ms < 1000 ? `${Math.round(ms)}ms` : formatDuration(ms);
}

function formatCallCost(cost: number | undefined): string {
	if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) return "";
	return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2)}`;
}

function callStatusIcon(status: CodemodeNestedCallStatus): string {
	switch (status) {
		case "ok":
			return electric(LIME, "✓");
		case "running":
			return electric(CYAN, "●");
		case "error":
			return electric(RED, "✗");
		case "cancelled":
			return electric(DIM, "⊘");
	}
}

function singleLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function formatPathWithRange(obj: Record<string, unknown>): string {
	const rawPath = typeof obj.path === "string" ? obj.path : typeof obj.file_path === "string" ? obj.file_path : "";
	const path = abbreviateHome(rawPath);
	if (!path) return "";
	const offset = typeof obj.offset === "number" ? obj.offset : undefined;
	const limit = typeof obj.limit === "number" ? obj.limit : undefined;
	if (offset === undefined && limit === undefined) return path;
	const start = offset ?? 1;
	const end = limit !== undefined ? start + limit - 1 : undefined;
	return `${path}:${start}${end !== undefined ? `-${end}` : ""}`;
}

function formatCallTarget(name: string, rawArgs: string | undefined): string {
	const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
	if (!trimmed || trimmed === "{}") return "";
	try {
		const parsed = JSON.parse(trimmed);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const obj = parsed as Record<string, unknown>;
			if (name === "read") return formatPathWithRange(obj) || summarizeArgs(obj, 3, 60);
			if (name === "write" || name === "edit" || name === "ls") {
				const rawPath = typeof obj.path === "string" ? obj.path : typeof obj.file_path === "string" ? obj.file_path : "";
				if (rawPath) return abbreviateHome(rawPath);
			}
			if (name === "bash" || name === "powershell") {
				if (typeof obj.command === "string" && obj.command.trim()) return singleLine(obj.command);
			}
			if (name === "grep" || name === "find") {
				const pattern = typeof obj.pattern === "string" ? obj.pattern : "";
				const path = typeof obj.path === "string" ? abbreviateHome(obj.path) : "";
				if (pattern && path) return `${pattern} in ${path}`;
				if (pattern) return pattern;
				if (path) return path;
			}
			if (name === "codegraph_node") {
				const sym = typeof obj.name === "string" ? obj.name : "";
				const file = typeof obj.file === "string" ? abbreviateHome(obj.file) : "";
				if (sym && file) return `${sym} (${file})`;
				if (sym) return sym;
			}
			if (name === "codegraph_explore" || name === "codegraph_impact") {
				const target = typeof obj.query === "string" ? obj.query : typeof obj.symbol === "string" ? obj.symbol : "";
				if (target) return singleLine(target);
			}
			if (name === "memory_search" || name === "web_search" || name === "tool_search") {
				if (typeof obj.query === "string" && obj.query.trim()) return singleLine(obj.query);
			}
			if (name === "memory_get" && typeof obj.id === "number") {
				return `#${obj.id}`;
			}
			if (name === "subagent_run") {
				const parts = [obj.agent, obj.display_name || obj.action].filter((v): v is string => typeof v === "string" && v.trim() !== "");
				if (parts.length > 0) return parts.join(" ");
			}
			if (name === "workflow_check" || name === "workflow_record") {
				const parts = [
					typeof obj.phase === "string" ? obj.phase : typeof obj.action === "string" ? obj.action : "",
					typeof obj.change_dir === "string" ? abbreviateHome(obj.change_dir) : "",
				].filter(Boolean);
				if (parts.length > 0) return parts.join(" ");
			}
			return summarizeArgs(obj, 3, 60);
		}
	} catch {
		// Fall through to compact display of pre-truncated args string.
	}
	return abbreviateHome(singleLine(trimmed));
}

function parseScriptResult(rawText: string): { output: string; wallTime?: string; scriptError?: string } {
	const match = rawText.match(SCRIPT_HEADER_RE);
	const wallTime = match ? formatDuration(Number(match[2]) * 1000) : undefined;
	const output = match ? rawText.slice(match[0].length) : rawText;
	const errIdx = output.lastIndexOf("Script error:");
	const scriptError = errIdx >= 0 ? firstLine(output.slice(errIdx + "Script error:".length)) : undefined;
	return { output, wallTime, scriptError };
}

function formatNestedCallLine(call: CodemodeNestedCall, theme: Theme): string {
	const target = formatCallTarget(call.name, call.args);
	const metaParts = [formatCallDuration(call.durationMs), formatCallCost(call.cost)].filter(Boolean);
	const parts = [
		electric(DIM, "↳"),
		callStatusIcon(call.status),
		electric(CYAN, call.name),
		target ? mutedText(theme, target) : "",
		metaParts.length > 0 ? electric(DIM, metaParts.join(" · ")) : "",
	].filter(Boolean);
	return parts.join(" ");
}

function formatCallsHeaderSummary(calls: CodemodeNestedCall[]): string {
	if (calls.length === 0) return "";
	const base = `${calls.length} ${calls.length === 1 ? "call" : "calls"}`;
	const failed = calls.filter((c) => c.status === "error").length;
	const totalCost = calls.reduce((sum, c) => sum + (typeof c.cost === "number" && Number.isFinite(c.cost) ? c.cost : 0), 0);
	const parts = [failed > 0 ? `${base} (${failed} failed)` : base];
	const costText = formatCallCost(totalCost);
	if (costText) parts.push(costText);
	return electric(DIM, parts.join(" · "));
}

/**
 * Compact presentation for Pi's shipped `codemode` tool.
 *
 * Always shows the header summary plus one compact row per nested tool call (`details.calls`) with
 * live status, readable target, and duration. Expanding (`Ctrl+O`) reveals per-call errors, the
 * JavaScript script, and the full script output (without the boilerplate "Script completed" header).
 */
export const codemodeRenderers = {
	[COMPACT_TOOL_RENDERING_KEY]: COMPACT_TOOL_RENDERING_VERSION,
	[COMPACT_LEFT_MARGIN_KEY]: COMPACT_LEFT_MARGIN_VALUE,
	renderShell: "self" as const,

	renderCall(args: CodemodeArgs, _theme: Theme, context: any): Component {
		const state: CompactRowState = context.state ?? {};
		const toolSummary = context.argsComplete === false ? "" : extractCodeToolSummary(args?.code);
		return new CompactToolRow(
			() =>
				compactHeader([
					electric(CYAN, "codemode"),
					toolSummary ? electric(DIM, toolSummary) : undefined,
					runningStatus(CYAN, context.argsComplete === false ? "receiving" : "running"),
				]),
			{ state, isCallSlot: true },
		);
	},

	renderResult(
		result: AgentToolResult<CodemodeToolDetails | undefined>,
		options: ToolRenderResultOptions,
		theme: Theme,
		context: any,
	): Component {
		const state: CompactRowState = context.state ?? {};
		state.hasResult = true;
		const calls = Array.isArray(result?.details?.calls) ? result.details.calls : [];
		const rawText = resultText(result);
		const { output, wallTime, scriptError } = parseScriptResult(rawText);
		const trimmedOutput = output.trim();
		const lineCount = countLines(trimmedOutput);
		const isError = Boolean(context.isError);
		const code = typeof context.args?.code === "string" ? context.args.code.replace(/\r/g, "").trimEnd() : "";

		const headerTarget =
			calls.length > 0
				? formatCallsHeaderSummary(calls)
				: options.isPartial
					? (() => {
							const preview = extractCodeToolSummary(code);
							return preview ? electric(DIM, preview) : undefined;
						})()
					: undefined;

		const status = isError
			? failedStatus(scriptError || firstLine(trimmedOutput) || firstLine(rawText) || "failed")
			: options.isPartial
				? (() => {
						if (calls.length === 0) return runningStatus(CYAN, "running");
						const running = calls.filter((c) => c.status === "running").length;
						const done = calls.length - running;
						return runningStatus(CYAN, running > 0 ? `${done}/${calls.length} done · ${running} running` : `${calls.length} done`);
					})()
				: (() => {
						const parts: string[] = [];
						if (wallTime) parts.push(wallTime);
						if (calls.length === 0) {
							parts.push(lineCount === 0 ? "no output" : `${lineCount} ${lineCount === 1 ? "line" : "lines"}`);
						} else if (!wallTime) {
							parts.push(lineCount === 0 ? "completed" : `${lineCount} ${lineCount === 1 ? "line" : "lines"}`);
						}
						return completedStatus(LIME, parts.join(" · "));
					})();

		return new CompactToolRow(
			() => compactHeader([electric(CYAN, "codemode"), headerTarget, status]),
			{
				state,
				isCallSlot: false,
				body: (width, totalWidth) => {
					const lines: string[] = [];
					for (const call of calls) {
						lines.push(formatNestedCallLine(call, theme));
						if (options.expanded && call.error) {
							for (const errLine of call.error.replace(/\r/g, "").split("\n")) {
								if (errLine === "") continue;
								lines.push(`${electric(DIM, "·")} ${electric(RED, errLine)}`);
							}
						}
					}

					if (!options.expanded) return lines;

					if (code) {
						lines.push(electric(DIM, "─ script"));
						lines.push(...expandedLines(highlightCode(code, "javascript").join("\n"), width, totalWidth));
					}

					if (trimmedOutput.length > 0) {
						if (calls.length > 0 || code) lines.push(electric(DIM, "─ output"));
						lines.push(...mutedExpandedLines(output.replace(/^\n+|\n+$/g, ""), width, totalWidth, theme));
					} else if (calls.length === 0 && !code) {
						for (const line of expandedLines("(no output)", width, totalWidth)) {
							lines.push(line === "" ? "" : electric(DIM, line));
						}
					}

					const fullOutputPath = result?.details?.fullOutputPath;
					if (typeof fullOutputPath === "string" && fullOutputPath !== "") {
						for (const line of expandedLines(`[Full output: ${fullOutputPath}]`, width, totalWidth)) {
							lines.push(line === "" ? "" : electric(AMBER, line));
						}
					}

					const continuation = result?.details?.nextCursor ?? result?.details?.continuation;
					if (typeof continuation === "string" && continuation !== "") {
						for (const line of expandedLines(`[continues: ${continuation}]`, width, totalWidth)) {
							lines.push(line === "" ? "" : electric(AMBER, line));
						}
					}

					return lines;
				},
			},
		);
	},
};
