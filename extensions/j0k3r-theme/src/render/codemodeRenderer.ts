import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { type Theme, type ToolRenderResultOptions, highlightCode } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { AMBER, CYAN, DIM, LIME, ORANGE, PINK, RED, VIOLET, electric, formatDuration, mutedText } from "./borders.js";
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

function toolColor(name: string): string {
	if (name === "bash" || name === "powershell") return ORANGE;
	if (name === "edit") return VIOLET;
	if (name === "write" || name.startsWith("codegraph_")) return PINK;
	return CYAN;
}

function callStatusIcon(status: CodemodeNestedCallStatus, toolName?: string): string {
	switch (status) {
		case "ok":
			return electric(LIME, "✓");
		case "running":
			return electric(toolName ? toolColor(toolName) : CYAN, "●");
		case "error":
			return electric(RED, "✗");
		case "cancelled":
			return electric(DIM, "⊘");
	}
}

function singleLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/**
 * Extracts a string property from a JSON object string, even when Pi's `previewArgs` truncated it
 * at 200 characters with a trailing `...`. Returns `{ value, truncated }` when found.
 */
function extractJsonStringField(raw: string, field: string): { value: string; truncated: boolean } | undefined {
	const keyPattern = new RegExp(`"${field}"\\s*:\\s*"`);
	const match = keyPattern.exec(raw);
	if (!match) return undefined;
	const start = match.index + match[0].length;
	const maybeTruncated = raw.endsWith("...");
	const endLimit = maybeTruncated ? raw.length - 3 : raw.length;
	let out = "";
	for (let i = start; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === '"') return { value: out, truncated: false };
		if (maybeTruncated && i >= endLimit) return { value: out, truncated: true };
		if (ch !== "\\") {
			out += ch;
			continue;
		}
		if (i + 1 >= endLimit && maybeTruncated) return { value: out, truncated: true };
		const next = raw[++i];
		if (next === undefined) return { value: out, truncated: true };
		switch (next) {
			case '"':
				out += '"';
				break;
			case "\\":
				out += "\\";
				break;
			case "/":
				out += "/";
				break;
			case "b":
				out += "\b";
				break;
			case "f":
				out += "\f";
				break;
			case "n":
				out += "\n";
				break;
			case "r":
				out += "\r";
				break;
			case "t":
				out += "\t";
				break;
			case "u": {
				const hex = raw.slice(i + 1, i + 5);
				if (hex.length === 4 && /^[0-9a-fA-F]{4}$/.test(hex) && (!maybeTruncated || i + 5 <= endLimit)) {
					out += String.fromCharCode(Number.parseInt(hex, 16));
					i += 4;
				} else {
					return { value: out, truncated: true };
				}
				break;
			}
			default:
				out += next;
				break;
		}
	}
	return { value: out, truncated: true };
}

/**
 * Extracts static JS string and non-interpolated template literals from `context.args.code` so a
 * long `bash`/`powershell` command truncated at 200 chars in `details.calls[].args` can be
 * recovered verbatim for display.
 */
function extractCodeStringLiterals(code: string): string[] {
	if (!code) return [];
	const literals: string[] = [];
	const len = code.length;
	for (let i = 0; i < len; i++) {
		const ch = code[i];
		if (ch === "/" && code[i + 1] === "/") {
			const nl = code.indexOf("\n", i + 2);
			i = nl < 0 ? len : nl;
			continue;
		}
		if (ch === "/" && code[i + 1] === "*") {
			const end = code.indexOf("*/", i + 2);
			i = end < 0 ? len : end + 1;
			continue;
		}
		if (ch !== '"' && ch !== "'" && ch !== "`") continue;
		const quote = ch;
		let value = "";
		let valid = true;
		let interpolated = false;
		i++;
		while (i < len) {
			const c = code[i];
			if (c === quote) break;
			if (quote === "`" && c === "$" && code[i + 1] === "{") {
				interpolated = true;
				break;
			}
			if (c === "\\") {
				const next = code[++i];
				if (next === undefined) {
					valid = false;
					break;
				}
				switch (next) {
					case "n":
						value += "\n";
						break;
					case "r":
						value += "\r";
						break;
					case "t":
						value += "\t";
						break;
					case "b":
						value += "\b";
						break;
					case "f":
						value += "\f";
						break;
					case "v":
						value += "\v";
						break;
					case "\n":
						break;
					case "\r":
						if (code[i + 1] === "\n") i++;
						break;
					case "x": {
						const hex = code.slice(i + 1, i + 3);
						if (/^[0-9a-fA-F]{2}$/.test(hex)) {
							value += String.fromCharCode(Number.parseInt(hex, 16));
							i += 2;
						} else {
							value += next;
						}
						break;
					}
					case "u": {
						if (code[i + 1] === "{") {
							const close = code.indexOf("}", i + 2);
							const hex = close > i + 2 ? code.slice(i + 2, close) : "";
							if (hex && /^[0-9a-fA-F]+$/.test(hex)) {
								const cp = Number.parseInt(hex, 16);
								if (cp <= 0x10ffff) value += String.fromCodePoint(cp);
								i = close;
								break;
							}
						}
						const hex = code.slice(i + 1, i + 5);
						if (/^[0-9a-fA-F]{4}$/.test(hex)) {
							value += String.fromCharCode(Number.parseInt(hex, 16));
							i += 4;
						} else {
							value += next;
						}
						break;
					}
					default:
						value += next;
						break;
				}
				i++;
				continue;
			}
			value += c;
			i++;
		}
		if (valid && !interpolated && i < len && code[i] === quote && value.length > 0) {
			literals.push(value);
		}
	}
	return literals;
}

function recoverFullShellCommand(rawArgs: string | undefined, codeLiterals: string[]): { command: string; truncated: boolean } | undefined {
	const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
	if (!trimmed || trimmed === "{}") return undefined;
	try {
		const parsed = JSON.parse(trimmed);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof (parsed as any).command === "string") {
			return { command: (parsed as any).command, truncated: false };
		}
	} catch {
		// Fall through to partial JSON extraction + recovery from script literals.
	}
	const partial = extractJsonStringField(trimmed, "command");
	if (!partial) return undefined;
	if (!partial.truncated) return { command: partial.value, truncated: false };
	if (partial.value.length > 0) {
		const recovered = codeLiterals.find((lit) => lit.length >= partial.value.length && lit.startsWith(partial.value));
		if (recovered !== undefined) return { command: recovered, truncated: false };
	}
	return { command: partial.value, truncated: true };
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

function formatStyledCallTarget(name: string, rawArgs: string | undefined, theme: Theme): string {
	const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
	if (!trimmed || trimmed === "{}") return "";
	const color = toolColor(name);
	try {
		const parsed = JSON.parse(trimmed);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const obj = parsed as Record<string, unknown>;
			if (name === "read") {
				const target = formatPathWithRange(obj);
				return target ? electric(color, target) : mutedText(theme, summarizeArgs(obj, 3, 60));
			}
			if (name === "write" || name === "edit" || name === "ls") {
				const rawPath = typeof obj.path === "string" ? obj.path : typeof obj.file_path === "string" ? obj.file_path : "";
				if (rawPath) return electric(color, abbreviateHome(rawPath));
			}
			if (name === "grep" || name === "find") {
				const pattern = typeof obj.pattern === "string" ? obj.pattern : "";
				const path = typeof obj.path === "string" ? abbreviateHome(obj.path) : "";
				if (pattern && path) return `${electric(color, `/${pattern}/`)} ${electric(DIM, `in ${path}`)}`;
				if (pattern) return electric(color, `/${pattern}/`);
				if (path) return electric(color, path);
			}
			if (name === "codegraph_node") {
				const sym = typeof obj.name === "string" ? obj.name : "";
				const file = typeof obj.file === "string" ? abbreviateHome(obj.file) : "";
				if (sym && file) return mutedText(theme, `${sym} (${file})`);
				if (sym) return mutedText(theme, sym);
			}
			if (name === "codegraph_explore" || name === "codegraph_impact") {
				const target = typeof obj.query === "string" ? obj.query : typeof obj.symbol === "string" ? obj.symbol : "";
				if (target) return mutedText(theme, singleLine(target));
			}
			if (name === "memory_search" || name === "web_search" || name === "tool_search") {
				if (typeof obj.query === "string" && obj.query.trim()) return mutedText(theme, singleLine(obj.query));
			}
			if (name === "memory_get" && typeof obj.id === "number") {
				return mutedText(theme, `#${obj.id}`);
			}
			if (name === "subagent_run") {
				const parts = [obj.agent, obj.display_name || obj.action].filter((v): v is string => typeof v === "string" && v.trim() !== "");
				if (parts.length > 0) return mutedText(theme, parts.join(" "));
			}
			if (name === "workflow_check" || name === "workflow_record") {
				const parts = [
					typeof obj.phase === "string" ? obj.phase : typeof obj.action === "string" ? obj.action : "",
					typeof obj.change_dir === "string" ? abbreviateHome(obj.change_dir) : "",
				].filter(Boolean);
				if (parts.length > 0) return mutedText(theme, parts.join(" "));
			}
			const summary = summarizeArgs(obj, 3, 60);
			return summary ? mutedText(theme, summary) : "";
		}
	} catch {
		// Fall through to safe partial field extraction when Pi truncated JSON at 200 chars.
	}
	if (name === "read" || name === "write" || name === "edit" || name === "ls") {
		const pathField = extractJsonStringField(trimmed, "path") ?? extractJsonStringField(trimmed, "file_path");
		if (pathField?.value) return electric(color, abbreviateHome(pathField.value));
	}
	if (name === "grep" || name === "find") {
		const pattern = extractJsonStringField(trimmed, "pattern")?.value ?? "";
		const path = extractJsonStringField(trimmed, "path")?.value ?? "";
		if (pattern && path) return `${electric(color, `/${pattern}/`)} ${electric(DIM, `in ${abbreviateHome(path)}`)}`;
		if (pattern) return electric(color, `/${pattern}/`);
	}
	if (name === "memory_search" || name === "web_search" || name === "tool_search" || name === "codegraph_explore") {
		const query = extractJsonStringField(trimmed, "query")?.value;
		if (query) return mutedText(theme, singleLine(query));
	}
	return mutedText(theme, abbreviateHome(singleLine(trimmed)));
}

function parseScriptResult(rawText: string): { output: string; wallTime?: string; scriptError?: string } {
	const match = rawText.match(SCRIPT_HEADER_RE);
	const wallTime = match ? formatDuration(Number(match[2]) * 1000) : undefined;
	const output = match ? rawText.slice(match[0].length) : rawText;
	const errIdx = output.lastIndexOf("Script error:");
	const scriptError = errIdx >= 0 ? firstLine(output.slice(errIdx + "Script error:".length)) : undefined;
	return { output, wallTime, scriptError };
}

function formatNestedCallLines(call: CodemodeNestedCall, theme: Theme, codeLiterals: string[]): string[] {
	const metaParts = [formatCallDuration(call.durationMs), formatCallCost(call.cost)].filter(Boolean);
	const meta = metaParts.length > 0 ? electric(DIM, metaParts.join(" · ")) : "";

	if (call.name === "bash" || call.name === "powershell") {
		const prompt = call.name === "bash" ? "$" : "PS>";
		const recovered = recoverFullShellCommand(call.args, codeLiterals);
		const command = recovered ? (recovered.truncated ? `${recovered.command}...` : recovered.command) : "";
		const rawCmdLines = command ? command.replace(/\r/g, "").split("\n") : [""];
		const lines: string[] = [];
		for (let i = 0; i < rawCmdLines.length; i++) {
			const isFirst = i === 0;
			const isLast = i === rawCmdLines.length - 1;
			const visual = rawCmdLines[i].includes("\t") ? rawCmdLines[i].replace(/\t/g, "   ") : rawCmdLines[i];
			if (isFirst) {
				const cmdPart = visual ? electric(ORANGE, `${prompt} ${visual}`) : electric(ORANGE, prompt);
				const parts = [electric(DIM, "↳"), callStatusIcon(call.status, call.name), cmdPart, isLast ? meta : ""].filter(Boolean);
				lines.push(parts.join(" "));
			} else {
				const cmdPart = visual ? electric(ORANGE, visual) : "";
				const parts = [electric(DIM, "·"), cmdPart, isLast ? meta : ""].filter(Boolean);
				lines.push(parts.join(" "));
			}
		}
		return lines;
	}

	const color = toolColor(call.name);
	const target = formatStyledCallTarget(call.name, call.args, theme);
	const parts = [
		electric(DIM, "↳"),
		callStatusIcon(call.status, call.name),
		electric(color, call.name),
		target,
		meta,
	].filter(Boolean);
	return [parts.join(" ")];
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
					const codeLiterals = calls.some((c) => c.name === "bash" || c.name === "powershell")
						? extractCodeStringLiterals(code)
						: [];
					for (const call of calls) {
						lines.push(...formatNestedCallLines(call, theme, codeLiterals));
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
