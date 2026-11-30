import type { Component, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, visibleWidth, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { SUPPORTED_EXTENSIONS } from "./modal.ts";

export type LauncherAction = "open" | "minimal" | "full" | "edit";

export interface LauncherOption {
	action: LauncherAction;
	key: string;
	label: string;
	description: string;
}

export const LAUNCHER_OPTIONS: LauncherOption[] = [
	{
		action: "open",
		key: "1",
		label: "Open Pi",
		description: "Usa .pi/extensions.json del proyecto (persistente)",
	},
	{
		action: "minimal",
		key: "2",
		label: "Open minimal",
		description: "Solo esta sesión: core + memoria/subagentes + websearch",
	},
	{
		action: "full",
		key: "3",
		label: "Open full",
		description: "Solo esta sesión: todas las extensiones (deferred)",
	},
	{
		action: "edit",
		key: "4",
		label: "Edit extensions",
		description: "Editar .pi/extensions.json de este proyecto",
	},
];

interface LauncherLayout {
	lines: string[];
	itemSpans: Array<{ itemIndex: number; startY: number; endY: number }>;
}

const ANSI_SGR = /\x1b\[[0-9;]*m/;

function wrapAnsi(text: string, width: number): string[] {
	if (width <= 0) return [];
	if (visibleWidth(text) <= width) return [text];
	const out: string[] = [];
	let current = "";
	let currentWidth = 0;
	let active = "";
	const flush = () => {
		out.push(active && !current.endsWith("\x1b[0m") ? `${current}\x1b[0m` : current);
		current = active;
		currentWidth = 0;
	};
	for (const part of text.split(/(\x1b\[[0-9;]*m)/)) {
		if (!part) continue;
		if (ANSI_SGR.test(part) && part.startsWith("\x1b[")) {
			current += part;
			active = part === "\x1b[0m" ? "" : `${active}${part}`;
			continue;
		}
		for (const grapheme of Array.from(part)) {
			const w = visibleWidth(grapheme);
			if (w > width) continue;
			if (currentWidth + w > width && currentWidth > 0) flush();
			current += grapheme;
			currentWidth += w;
		}
	}
	if (current !== active || out.length === 0) flush();
	return out.length > 0 ? out : [""];
}

export function readProjectEnabledExtensions(cwd: string): string[] {
	const configPath = join(cwd, ".pi", "extensions.json");
	if (!existsSync(configPath)) return [];
	try {
		const raw = JSON.parse(readFileSync(configPath, "utf8"));
		if (!raw || typeof raw !== "object") return [];
		return SUPPORTED_EXTENSIONS.filter((item) => raw[item.id] === true).map((item) => item.id);
	} catch {
		return [];
	}
}

export class SessionLauncherModal implements Component {
	private readonly width = 66;
	private readonly cwd: string;
	private readonly theme: Theme;
	private readonly done: (action: LauncherAction) => void;
	private readonly enabledExtensions: string[];
	private selectedIndex = 0;
	private layout: LauncherLayout;

	constructor(cwd: string, theme: Theme, done: (action: LauncherAction) => void) {
		this.cwd = cwd;
		this.theme = theme;
		this.done = done;
		this.enabledExtensions = readProjectEnabledExtensions(cwd);
		this.layout = this.computeLayout(this.width);
	}

	handleInput(data: string): void {
		if (data === "q" || matchesKey(data, "escape")) {
			this.done("open");
			return;
		}

		const byKey = LAUNCHER_OPTIONS.find((opt) => opt.key === data);
		if (byKey) {
			this.done(byKey.action);
			return;
		}

		if (matchesKey(data, "up") || data === "k") {
			this.selectedIndex = (this.selectedIndex - 1 + LAUNCHER_OPTIONS.length) % LAUNCHER_OPTIONS.length;
			return;
		}

		if (matchesKey(data, "down") || data === "j" || matchesKey(data, "tab")) {
			this.selectedIndex = (this.selectedIndex + 1) % LAUNCHER_OPTIONS.length;
			return;
		}

		if (matchesKey(data, "shift+tab") || matchesKey(data, "backtab")) {
			this.selectedIndex = (this.selectedIndex - 1 + LAUNCHER_OPTIONS.length) % LAUNCHER_OPTIONS.length;
			return;
		}

		if (matchesKey(data, "return") || matchesKey(data, "space")) {
			const selected = LAUNCHER_OPTIONS[this.selectedIndex];
			this.done(selected ? selected.action : "open");
		}
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.button !== "left") return undefined;
		if (event.type !== "press" && event.type !== "click") return undefined;

		const span = this.layout.itemSpans.find((candidate) => event.y >= candidate.startY && event.y <= candidate.endY);
		if (span) {
			this.selectedIndex = span.itemIndex;
			if (event.type === "click") {
				const selected = LAUNCHER_OPTIONS[span.itemIndex];
				if (selected) this.done(selected.action);
			}
			return { handled: true, render: true };
		}
		return { handled: true };
	}

	render(width: number): string[] {
		this.layout = this.computeLayout(width);
		return this.layout.lines;
	}

	private computeLayout(width: number): LauncherLayout {
		const requested = Number.isFinite(width) ? Math.floor(width) : this.width;
		const w = Math.max(24, Math.min(this.width, requested));
		const th = this.theme;
		const innerW = w - 2;
		const lines: string[] = [];

		const pad = (s: string, len: number) => {
			const vis = visibleWidth(s);
			return s + " ".repeat(Math.max(0, len - vis));
		};

		const rowLines = (content: string) => {
			for (const segment of wrapAnsi(content, innerW)) {
				lines.push(th.fg("border", "│") + pad(segment, innerW) + th.fg("border", "│"));
			}
		};

		const projectName = basename(this.cwd) || this.cwd;
		const activeCount = this.enabledExtensions.length;
		const totalCount = SUPPORTED_EXTENSIONS.length;
		const activeSummary = activeCount > 0 ? this.enabledExtensions.join(", ") : "ninguna";

		lines.push(th.fg("border", `┌${"─".repeat(innerW)}┐`));
		rowLines("");
		rowLines(`  ${th.fg("accent", "⚙  PI SESSION LAUNCHER")}`);
		rowLines(`  ${th.fg("dim", `Proyecto: ${projectName}`)}`);
		rowLines(`  ${th.fg("dim", `Config (${activeCount}/${totalCount}): ${activeSummary}`)}`);
		rowLines("");

		const itemSpans: LauncherLayout["itemSpans"] = [];
		for (let i = 0; i < LAUNCHER_OPTIONS.length; i++) {
			const option = LAUNCHER_OPTIONS[i]!;
			const isFocused = i === this.selectedIndex;
			const pointer = isFocused ? th.fg("accent", "▶ ") : "  ";
			const badge = isFocused ? th.bold(th.fg("accent", `[${option.key}] ${option.label}`)) : th.fg("text", `[${option.key}] ${option.label}`);

			const startY = lines.length;
			rowLines(`${pointer}${badge}`);
			rowLines(`      ${th.fg("dim", option.description)}`);
			itemSpans.push({ itemIndex: i, startY, endY: lines.length - 1 });
		}

		rowLines("");
		rowLines(`  ${th.fg("border", "─".repeat(Math.max(0, innerW - 4)))}`);
		rowLines(`  ${th.fg("dim", "1-4 / ↑↓ / Enter: Elegir • Esc/q: Open Pi")}`);
		rowLines("");
		lines.push(th.fg("border", `└${"─".repeat(innerW)}┘`));

		return { lines, itemSpans };
	}

	invalidate(): void {}
}
