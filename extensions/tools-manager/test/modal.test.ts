import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const loaderCode = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@earendil-works/pi-tui") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent(\`
        export function matchesKey(data, key) { return data === key; }
        export function visibleWidth(str) { return str.replace(/\\x1b\\[[0-9;]*m/g, "").length; }
      \`)
    };
  }
  if (specifier === "@earendil-works/pi-coding-agent") {
    return {
      shortCircuit: true,
      url: "data:text/javascript,export default {};"
    };
  }
  return nextResolve(specifier, context);
}
`;

register("data:text/javascript," + encodeURIComponent(loaderCode));

const { SUPPORTED_EXTENSIONS, ToolsManagerModal } = await import("../src/modal.ts");
const { LAUNCHER_OPTIONS, SessionLauncherModal, readProjectEnabledExtensions } = await import("../src/launcher.ts");
const {
	default: toolsManagerExtension,
	shouldDeferReload,
	checkActiveSubagents,
	getEphemeralSessionMode,
	setEphemeralSessionMode,
	isSupervisorHandoverSession,
} = await import("../index.ts");

const mockTheme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
};

const plain = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");

test("MINI-001: SUPPORTED_EXTENSIONS contains the current opt-in items without typesafe", () => {
	assert.equal(SUPPORTED_EXTENSIONS.some((e) => /engram|memory/.test(e.id)), false, "Memory is managed by Pi native resources");
	assert.equal(SUPPORTED_EXTENSIONS.some((e) => e.id === "orchestrator-supervisor"), false, "orchestrator-supervisor is managed via /supervisor panel switch");
	const codegraph = SUPPORTED_EXTENSIONS.find((e) => e.id === "codegraph");
	assert.ok(codegraph, "codegraph must exist in SUPPORTED_EXTENSIONS");
	assert.deepEqual(codegraph, {
		id: "codegraph",
		name: "codegraph",
		description: "CodeGraph semantic exploration & index management",
	});
	assert.ok(SUPPORTED_EXTENSIONS.some((e) => e.id === "skill-registry"), "skill-registry must exist in SUPPORTED_EXTENSIONS");
	assert.ok(SUPPORTED_EXTENSIONS.some((e) => e.id === "workflow-check"), "workflow-check must exist in SUPPORTED_EXTENSIONS");

	assert.equal(SUPPORTED_EXTENSIONS.some((e) => e.id === "typesafe"), false);
	const modal = new ToolsManagerModal(tmpdir(), mockTheme, () => {});
	assert.doesNotMatch(modal.render(80).join("\n"), /typesafe|TypeSafe|Jev/);
});

test("MINI-001: loadCurrentState initializes codegraph to false when config is missing or omits it", () => {
	const tmp = mkdtempSync(join(tmpdir(), "tools-manager-test-"));
	try {
		let doneResult: any;
		const modal = new ToolsManagerModal(tmp, mockTheme, (res) => { doneResult = res; });
		// Saving config without toggling should output all extensions as false
		modal.saveConfig();
		assert.ok(doneResult);
		assert.equal(doneResult.action, "save");
		assert.equal(doneResult.selected?.codegraph, false);
		assert.equal(Object.hasOwn(doneResult.selected, "typesafe"), false);
		const saved = JSON.parse(readFileSync(join(tmp, ".pi", "extensions.json"), "utf8"));
		assert.equal(Object.hasOwn(saved, "typesafe"), false);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("MINI-001: clicking on any extension item row (0 to 8) accurately toggles that item's checked state", () => {
	const tmp = mkdtempSync(join(tmpdir(), "tools-manager-test-"));
	try {
		let doneResult: any;
		const modal = new ToolsManagerModal(tmp, mockTheme, (res) => { doneResult = res; });

		// CodeGraph is row 8, rendered at y = 5 + 2*8 = 21.
		const res = modal.handleMouse({ button: "left", type: "click", x: 10, y: 21 } as any);
		assert.deepEqual(res, { handled: true, render: true });

		modal.saveConfig();
		assert.equal(doneResult.selected?.codegraph, true);

		// Click again to toggle off (description line of the same item).
		modal.handleMouse({ button: "left", type: "click", x: 10, y: 22 } as any);
		modal.saveConfig();
		assert.equal(doneResult.selected?.codegraph, false);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("MINI-001: clicking on the action buttons invokes saveConfig or dismisses", () => {
	const tmp = mkdtempSync(join(tmpdir(), "tools-manager-test-"));
	try {
		let doneResult: any;
		const modal = new ToolsManagerModal(tmp, mockTheme, (res) => { doneResult = res; });

		const buttonRow = 8 + 2 * SUPPORTED_EXTENSIONS.length;
		modal.handleMouse({ button: "left", type: "click", x: 35, y: buttonRow } as any);
		assert.deepEqual(doneResult, { action: "cancel" });

		doneResult = undefined;
		modal.handleMouse({ button: "left", type: "click", x: 15, y: buttonRow } as any);
		assert.ok(doneResult);
		assert.equal(doneResult.action, "save");
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("MINI-001: saveConfig persists codegraph state into .pi/extensions.json preserving unrelated keys", () => {
	const tmp = mkdtempSync(join(tmpdir(), "tools-manager-test-"));
	try {
		const piDir = join(tmp, ".pi");
		const configPath = join(piDir, "extensions.json");
		mkdirSync(piDir, { recursive: true });
		writeFileSync(configPath, JSON.stringify({ "unrelated-key": 42, "codegraph": false }), "utf8");

		let doneResult: any;
		const modal = new ToolsManagerModal(tmp, mockTheme, (res) => { doneResult = res; });

		// Toggle codegraph (index 8).
		modal.handleMouse({ button: "left", type: "click", x: 10, y: 21 } as any);
		modal.saveConfig();

		const saved = JSON.parse(readFileSync(configPath, "utf8"));
		assert.equal(saved["unrelated-key"], 42);
		assert.equal(saved["codegraph"], true);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("Google TTS is off by default and can be enabled and disabled per project", t => {
	const tmp = mkdtempSync(join(tmpdir(), "tools-manager-test-"));
	t.after(() => rmSync(tmp, { recursive: true, force: true }));
	const configPath = join(tmp, ".pi", "extensions.json");
	const readFlag = () => JSON.parse(readFileSync(configPath, "utf8"))["google-tts"];
	const modal = new ToolsManagerModal(tmp, mockTheme, () => {});
	const row = modal.render(80).findIndex(line => line.includes("google-tts"));
	assert.notEqual(row, -1);
	modal.saveConfig();
	assert.equal(readFlag(), false);
	modal.handleMouse({ button: "left", type: "click", x: 10, y: row } as any);
	modal.saveConfig();
	assert.equal(readFlag(), true);
	const reopened = new ToolsManagerModal(tmp, mockTheme, () => {});
	reopened.handleMouse({ button: "left", type: "click", x: 10, y: row } as any);
	reopened.saveConfig();
	assert.equal(readFlag(), false);
});

test("MINI-005: narrow widths wrap extension and help rows without ellipsis while keeping row hit-testing aligned", () => {
	const tmp = mkdtempSync(join(tmpdir(), "tools-manager-test-"));
	try {
		let doneResult: any;
		const modal = new ToolsManagerModal(tmp, mockTheme, (res) => { doneResult = res; });

		const width = 30;
		const lines = modal.render(width).map(plain);
		for (const line of lines) {
			assert.ok(line.length <= width, `line exceeds ${width}: ${JSON.stringify(line)}`);
			assert.doesNotMatch(line, /…/, "wrapping must not clip with an ellipsis");
		}

		// Every extension item still renders its full name and description somewhere.
		const joined = lines.join("").replace(/[│\s]/g, "");
		for (const item of SUPPORTED_EXTENSIONS) {
			assert.ok(joined.includes(item.name), `missing item name ${item.name}`);
			assert.ok(joined.includes(item.description.replace(/\s/g, "")), `missing item description ${item.id}`);
		}

		// CodeGraph's description wraps; clicking its last visual line toggles the item.
		const descriptionLines = lines
			.map((line, index) => ({ index, line }))
			.filter((entry) => entry.line.includes("CodeGraph semantic") || entry.line.includes("index management"));
		assert.ok(descriptionLines.length >= 1);
		const lastDescriptionLine = descriptionLines[descriptionLines.length - 1]!;
		const res = modal.handleMouse({ button: "left", type: "click", x: 3, y: lastDescriptionLine.index } as any);
		assert.deepEqual(res, { handled: true, render: true });
		modal.saveConfig();
		assert.equal(doneResult.selected?.codegraph, true);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("MINI-005: wrapped action buttons stay clickable on their rendered line", () => {
	const tmp = mkdtempSync(join(tmpdir(), "tools-manager-test-"));
	try {
		let doneResult: any;
		const modal = new ToolsManagerModal(tmp, mockTheme, (res) => { doneResult = res; });

		const lines = modal.render(22).map(plain);
		for (const line of lines) assert.ok(line.length <= 22, `line exceeds 22: ${JSON.stringify(line)}`);

		const saveRow = lines.findIndex((line) => line.includes("Guardar"));
		assert.ok(saveRow >= 0, "save button must render");
		modal.handleMouse({ button: "left", type: "click", x: 3, y: saveRow } as any);
		assert.ok(doneResult, "clicking the rendered save button saves");
		assert.equal(doneResult.action, "save");

		doneResult = undefined;
		const cancelRow = lines.findIndex((line) => line.includes("Cancelar"));
		assert.ok(cancelRow >= 0, "cancel button must render");
		modal.handleMouse({ button: "left", type: "click", x: 3, y: cancelRow } as any);
		assert.deepEqual(doneResult, { action: "cancel" });
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("MINI-001: shouldDeferReload consults supervisor:reload-guard:v1 on pi.events and defers reload", () => {
	let queried = false;
	const mockPi = {
		events: {
			emit: (channel: string, payload: any) => {
				if (channel === "supervisor:reload-guard:v1") {
					queried = true;
					payload.defer("Unsettled mutating tool in flight");
				}
			},
		},
	};

	const result = shouldDeferReload(mockPi, "/test/path");
	assert.equal(queried, true);
	assert.equal(result.defer, true);
	assert.match(result.reason, /Unsettled mutating tool/);
});

test("MINI-001: shouldDeferReload returns defer false when no guard triggers and no active workers exist", () => {
	const mockPi = {
		events: {
			emit: () => {},
		},
	};

	const result = shouldDeferReload(mockPi, "/nonexistent/path/with/no/tasks");
	assert.equal(result.defer, false);
});

test("LAUNCHER: exposes 4 ordered actions with keyboard shortcuts 1-4, Esc/q fallback, and mouse clicks", () => {
	assert.deepEqual(LAUNCHER_OPTIONS.map((o) => o.action), ["open", "minimal", "full", "edit"]);

	const tmp = mkdtempSync(join(tmpdir(), "tools-launcher-test-"));
	try {
		mkdirSync(join(tmp, ".pi"), { recursive: true });
		writeFileSync(join(tmp, ".pi", "extensions.json"), JSON.stringify({ websearch: true, codegraph: true }), "utf8");
		assert.deepEqual(readProjectEnabledExtensions(tmp), ["websearch", "codegraph"]);

		let picked: string | undefined;
		const modal = new SessionLauncherModal(tmp, mockTheme, (action) => { picked = action; });
		const rendered = modal.render(66).map(plain).join("\n");
		assert.match(rendered, /PI SESSION LAUNCHER/);
		assert.ok(rendered.includes(`2/${SUPPORTED_EXTENSIONS.length}`));
		assert.match(rendered, /websearch, codegraph/);

		// Number shortcut 2 -> minimal
		modal.handleInput("2");
		assert.equal(picked, "minimal");

		// Number shortcut 3 -> full
		modal.handleInput("3");
		assert.equal(picked, "full");

		// Escape -> open (default)
		modal.handleInput("escape");
		assert.equal(picked, "open");

		// Arrow navigation down + Enter -> minimal
		picked = undefined;
		modal.handleInput("down");
		modal.handleInput("return");
		assert.equal(picked, "minimal");

		// Narrow width wrapping stays within bounds without ellipsis and mouse click still works
		const narrowLines = modal.render(28).map(plain);
		for (const line of narrowLines) {
			assert.ok(line.length <= 28, `exceeds 28: ${JSON.stringify(line)}`);
			assert.doesNotMatch(line, /…/);
		}
		const fullRow = narrowLines.findIndex((l) => l.includes("[3] Open full"));
		assert.ok(fullRow >= 0);
		picked = undefined;
		modal.handleMouse({ button: "left", type: "click", x: 5, y: fullRow } as any);
		assert.equal(picked, "full");
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("LAUNCHER: isSupervisorHandoverSession skips launcher on supervisor-checkpoint custom entry or reload guard", () => {
	const mockPi = { events: { emit: () => {} } };
	assert.equal(
		isSupervisorHandoverSession(mockPi, {
			cwd: "/nonexistent",
			sessionManager: { getEntries: () => [{ type: "custom", customType: "supervisor-checkpoint" }] },
		}),
		true,
	);
	assert.equal(
		isSupervisorHandoverSession(mockPi, {
			cwd: "/nonexistent",
			sessionManager: { getEntries: () => [] },
		}),
		false,
	);
});

test("LAUNCHER: ephemeral minimal/full modes do not modify .pi/extensions.json and trigger reload cleanly", async () => {
	const tmp = mkdtempSync(join(tmpdir(), "tools-launcher-session-"));
	const prevMode = getEphemeralSessionMode();
	const prevSkip = process.env.PI_TOOLS_MANAGER_SKIP_LAUNCHER;
	try {
		delete process.env.PI_TOOLS_MANAGER_SKIP_LAUNCHER;
		setEphemeralSessionMode(undefined);
		mkdirSync(join(tmp, ".pi"), { recursive: true });
		const extPath = join(tmp, ".pi", "extensions.json");
		const original = JSON.stringify({ codegraph: true }, null, 2) + "\n";
		writeFileSync(extPath, original, "utf8");

		const handlers = new Map<string, Function>();
		const sentMessages: string[] = [];
		const statuses: Array<string | undefined> = [];
		const mockPi: any = {
			events: { emit: () => {} },
			on: (event: string, fn: Function) => handlers.set(event, fn),
			registerCommand: () => {},
			registerShortcut: () => {},
			sendUserMessage: (msg: string) => sentMessages.push(msg),
		};
		toolsManagerExtension(mockPi);

		const onSessionStart = handlers.get("session_start")!;
		assert.ok(onSessionStart);

		// On reload, launcher must NOT open
		let customCalls = 0;
		await onSessionStart(
			{ reason: "reload" },
			{ mode: "tui", cwd: tmp, ui: { custom: async () => { customCalls++; return "open"; }, setStatus: (_k: string, v: any) => statuses.push(v), notify: () => {} } },
		);
		assert.equal(customCalls, 0);

		// On startup -> pick "minimal": sets env mode, does NOT write .pi/extensions.json, schedules reload
		await onSessionStart(
			{ reason: "startup" },
			{ mode: "tui", cwd: tmp, ui: { custom: async () => { customCalls++; return "minimal"; }, setStatus: (_k: string, v: any) => statuses.push(v), notify: () => {} } },
		);
		assert.equal(customCalls, 1);
		assert.equal(getEphemeralSessionMode(), "minimal");
		assert.equal(readFileSync(extPath, "utf8"), original, ".pi/extensions.json must stay untouched in minimal mode");
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.deepEqual(sentMessages, ["/tools-manager-reload"]);

		// On /new -> pick "open": clears ephemeral mode and schedules reload back to persisted config
		sentMessages.length = 0;
		await onSessionStart(
			{ reason: "new" },
			{ mode: "tui", cwd: tmp, ui: { custom: async () => { customCalls++; return "open"; }, setStatus: (_k: string, v: any) => statuses.push(v), notify: () => {} } },
		);
		assert.equal(getEphemeralSessionMode(), undefined);
		assert.equal(readFileSync(extPath, "utf8"), original);
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.deepEqual(sentMessages, ["/tools-manager-reload"]);
	} finally {
		setEphemeralSessionMode(prevMode);
		if (prevSkip === undefined) delete process.env.PI_TOOLS_MANAGER_SKIP_LAUNCHER;
		else process.env.PI_TOOLS_MANAGER_SKIP_LAUNCHER = prevSkip;
		rmSync(tmp, { recursive: true, force: true });
	}
});
