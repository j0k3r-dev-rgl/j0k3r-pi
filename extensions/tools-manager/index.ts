import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { ToolsManagerModal, type ModalResult } from "./src/modal.ts";
import { SessionLauncherModal, type LauncherAction } from "./src/launcher.ts";

export const SESSION_MODE_ENV = "PI_TOOLS_MANAGER_SESSION_MODE";
export type EphemeralSessionMode = "minimal" | "full";

export function getEphemeralSessionMode(env: NodeJS.ProcessEnv = process.env): EphemeralSessionMode | undefined {
	const raw = env[SESSION_MODE_ENV];
	return raw === "minimal" || raw === "full" ? raw : undefined;
}

export function setEphemeralSessionMode(mode: EphemeralSessionMode | undefined, env: NodeJS.ProcessEnv = process.env): void {
	if (mode) {
		env[SESSION_MODE_ENV] = mode;
	} else {
		delete env[SESSION_MODE_ENV];
	}
}

export function isSupervisorHandoverSession(pi: any, ctx: any): boolean {
	try {
		const entries = ctx?.sessionManager?.getEntries?.();
		if (Array.isArray(entries) && entries.some((e: any) => e?.type === "custom" && e?.customType === "supervisor-checkpoint")) {
			return true;
		}
	} catch {
		// Ignore inspection error
	}
	return shouldDeferReload(pi, ctx?.cwd ?? process.cwd()).defer;
}

export function syncModeStatus(ctx: ExtensionContext | ExtensionCommandContext): void {
	const mode = getEphemeralSessionMode();
	if (mode === "minimal") {
		ctx.ui?.setStatus?.("tools-manager", "mode: minimal (session)");
	} else if (mode === "full") {
		ctx.ui?.setStatus?.("tools-manager", "mode: full (session)");
	} else {
		ctx.ui?.setStatus?.("tools-manager", undefined);
	}
}

function scheduleReload(ctx: ExtensionContext | ExtensionCommandContext, pi: ExtensionAPI): void {
	if ("reload" in ctx && typeof (ctx as ExtensionCommandContext).reload === "function") {
		void (ctx as ExtensionCommandContext).reload();
	} else {
		setTimeout(() => {
			pi.sendUserMessage("/tools-manager-reload", { expandPromptTemplates: true });
		}, 0);
	}
}

export function checkActiveSubagents(cwd: string): { hasActive: boolean; count: number } {
	try {
		const dbPath = process.env.PI_SUBAGENTS_HISTORY_DB_PATH ||
			(process.env.PI_SUBAGENTS_HISTORY_HOME ? join(process.env.PI_SUBAGENTS_HISTORY_HOME, "subagents-history.sqlite") :
			(process.env.XDG_DATA_HOME ? join(process.env.XDG_DATA_HOME, "pi", "subagents", "subagents-history.sqlite") :
			join(homedir(), ".local", "share", "pi", "subagents", "subagents-history.sqlite")));

		if (!existsSync(dbPath)) {
			return { hasActive: false, count: 0 };
		}

		const db = new DatabaseSync(dbPath, { readOnly: true });
		try {
			const rows = db.prepare(
				"SELECT count(*) as count FROM subagent_tasks WHERE cwd = ? AND status IN ('queued', 'running', 'stopping')"
			).all(cwd) as Array<{ count: number }>;
			const count = Number(rows[0]?.count ?? 0);
			return { hasActive: count > 0, count };
		} finally {
			db.close();
		}
	} catch {
		return { hasActive: false, count: 0 };
	}
}

export function shouldDeferReload(pi: any, cwd: string): { defer: boolean; reason?: string } {
	let deferResult: { defer: boolean; reason?: string } = { defer: false };

	if (pi?.events && typeof pi.events.emit === "function") {
		pi.events.emit("supervisor:reload-guard:v1", {
			cwd,
			defer: (reason: string) => {
				deferResult = { defer: true, reason };
			},
		});
	}

	if (deferResult.defer) {
		return deferResult;
	}

	const subagentsCheck = checkActiveSubagents(cwd);
	if (subagentsCheck.hasActive) {
		return {
			defer: true,
			reason: `Hay ${subagentsCheck.count} subagente(s) en ejecución`,
		};
	}

	return { defer: false };
}

async function openToolsManager(ctx: ExtensionContext | ExtensionCommandContext, pi: ExtensionAPI): Promise<"saved" | "cancelled"> {
	if (ctx.mode !== "tui") {
		ctx.ui.notify("Tools Manager requiere el modo interactivo TUI de Pi", "warning");
		return "cancelled";
	}

	const result = await ctx.ui.custom<ModalResult>(
		(_tui, theme, _keybindings, done) => new ToolsManagerModal(ctx.cwd, theme, done),
		{
			overlay: true,
			overlayOptions: {
				anchor: "center",
			},
		},
	);

	if (result && result.action === "save") {
		setEphemeralSessionMode(undefined);
		syncModeStatus(ctx);

		const activeList = Object.entries(result.selected || {})
			.filter(([_, active]) => active)
			.map(([id]) => id);

		const summary = activeList.length > 0 ? activeList.join(", ") : "ninguna (modo limpio)";
		const deferCheck = shouldDeferReload(pi, ctx.cwd);

		if (deferCheck.defer) {
			ctx.ui.notify(
				`Configuración guardada (${summary}). Recarga pospuesta: ${deferCheck.reason ?? "tareas activas en curso"}.`,
				"info",
			);
			return "saved";
		}

		ctx.ui.notify(`Configuración guardada (${summary}). Recargando Pi...`, "info");
		scheduleReload(ctx, pi);
		return "saved";
	}

	return "cancelled";
}

async function openSessionLauncher(ctx: ExtensionContext | ExtensionCommandContext, pi: ExtensionAPI): Promise<void> {
	if (ctx.mode !== "tui") return;

	while (true) {
		const action = await ctx.ui.custom<LauncherAction>(
			(_tui, theme, _keybindings, done) => new SessionLauncherModal(ctx.cwd, theme, done),
			{
				overlay: true,
				overlayOptions: {
					anchor: "center",
				},
			},
		);

		if (action === "edit") {
			const outcome = await openToolsManager(ctx, pi);
			if (outcome === "saved") return;
			continue;
		}

		if (action === "minimal" || action === "full") {
			const previous = getEphemeralSessionMode();
			setEphemeralSessionMode(action);
			syncModeStatus(ctx);
			if (previous !== action) {
				const deferCheck = shouldDeferReload(pi, ctx.cwd);
				if (deferCheck.defer) {
					ctx.ui.notify(
						`Modo ${action} pendiente. Recarga pospuesta: ${deferCheck.reason ?? "tareas activas en curso"}.`,
						"info",
					);
					return;
				}
				const label = action === "minimal" ? "core + memoria/subagentes + websearch" : "todas las extensiones (deferred)";
				ctx.ui.notify(`Modo ${action} (solo esta sesión): ${label}. Recargando Pi...`, "info");
				scheduleReload(ctx, pi);
			}
			return;
		}

		// action === "open" (or dismissed via Esc/q) -> persisted .pi/extensions.json
		const previous = getEphemeralSessionMode();
		if (previous !== undefined) {
			setEphemeralSessionMode(undefined);
			syncModeStatus(ctx);
			const deferCheck = shouldDeferReload(pi, ctx.cwd);
			if (!deferCheck.defer) {
				ctx.ui.notify("Restaurando configuración persistida (.pi/extensions.json). Recargando Pi...", "info");
				scheduleReload(ctx, pi);
			}
		} else {
			syncModeStatus(ctx);
		}
		return;
	}
}

export default function toolsManagerExtension(pi: ExtensionAPI): void {
	pi.on("session_start", async (event, ctx) => {
		syncModeStatus(ctx);
		if (ctx.mode !== "tui") return;
		if (process.env.PI_TOOLS_MANAGER_SKIP_LAUNCHER === "1") return;
		if (event.reason !== "startup" && event.reason !== "new") return;
		if (isSupervisorHandoverSession(pi, ctx)) return;
		await openSessionLauncher(ctx, pi);
	});

	// Comando puente interno para ejecutar reload con permisos de comando
	pi.registerCommand("tools-manager-reload", {
		description: "Recarga interna para Tools Manager",
		handler: async (_args, cmdCtx) => {
			const deferCheck = shouldDeferReload(pi, cmdCtx.cwd);
			if (deferCheck.defer) {
				cmdCtx.ui?.notify(
					`Recarga pospuesta: ${deferCheck.reason ?? "tareas activas en curso"}.`,
					"info",
				);
				return;
			}
			await cmdCtx.reload();
		},
	});

	// Registrar comando principal /extension y alias /tools-manager
	pi.registerCommand("extension", {
		description: "Abrir selector interactivo de extensiones opt-in",
		handler: async (_args, ctx) => { await openToolsManager(ctx, pi); },
	});

	pi.registerCommand("tools-manager", {
		description: "Abrir selector interactivo de extensiones opt-in",
		handler: async (_args, ctx) => { await openToolsManager(ctx, pi); },
	});

	pi.registerCommand("launcher", {
		description: "Abrir selector de modo de sesión (Open Pi / minimal / full / edit)",
		handler: async (_args, ctx) => { await openSessionLauncher(ctx, pi); },
	});

	// Registrar atajo de teclado alt+e
	pi.registerShortcut("alt+e", {
		description: "Abrir selector interactivo de extensiones",
		handler: async (ctx) => { await openToolsManager(ctx, pi); },
	});
}
