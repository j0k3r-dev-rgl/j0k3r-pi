import { existsSync, readdirSync, readFileSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	DefaultPackageManager,
	SettingsManager,
	getAgentDir,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { ARCH_WORKING_INDICATOR, J0k3rThemeEditor } from "./src/J0k3rThemeEditor.js";
import { J0k3rThemeFooter, type RepoGitInfo } from "./src/J0k3rThemeFooter.js";
import { J0k3rThemeHeader, type J0k3rThemeHeaderData, type WelcomeBannerStyle } from "./src/J0k3rThemeHeader.js";
import { fetchModelQuota, formatHudQuota, QUOTA_REFRESH_MS } from "./src/quota.js";
import { registerHudBridge } from "./src/hud.js";
import { registerNativeToolOverrides } from "./src/tools/index.js";
import { registerCompactToolRenderer } from "./src/render/resolver.js";

const extensionDir = dirname(fileURLToPath(import.meta.url));
const globalAgentDir = dirname(dirname(extensionDir));

function parseJsonFile(filePath: string): any {
	try {
		if (!existsSync(filePath)) return null;
		return JSON.parse(readFileSync(filePath, "utf8"));
	} catch {
		return null;
	}
}

function getSkillNameFromMarkdown(filePath: string, fallback: string): string {
	try {
		const content = readFileSync(filePath, "utf8");
		const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
		const name = match?.[1]?.match(/^name:\s*["']?([^"'\n]+)["']?\s*$/m)?.[1]?.trim();
		return name || fallback;
	} catch {
		return fallback;
	}
}

function discoverSkillsInDir(root: string, includeRootMarkdown: boolean): string[] {
	if (!existsSync(root)) return [];
	const names: string[] = [];
	const walk = (dir: string, isRoot: boolean) => {
		try {
			for (const entry of readdirSync(dir)) {
				const fullPath = join(dir, entry);
				const stat = statSync(fullPath);
				if (stat.isDirectory()) {
					const skillFile = join(fullPath, "SKILL.md");
					if (existsSync(skillFile)) {
						names.push(getSkillNameFromMarkdown(skillFile, entry));
						continue;
					}
					walk(fullPath, false);
					continue;
				}
				if (includeRootMarkdown && isRoot && stat.isFile() && entry.endsWith(".md") && entry !== "SKILL.md") {
					names.push(getSkillNameFromMarkdown(fullPath, entry.replace(/\.md$/, "")));
				}
			}
		} catch {
			// ignore unreadable directory
		}
	};
	walk(root, true);
	return names;
}

function gitRoot(cwd: string): string | undefined {
	let current = resolve(cwd);
	while (true) {
		if (existsSync(join(current, ".git"))) return current;
		const parent = dirname(current);
		if (parent === current) return undefined;
		current = parent;
	}
}

function projectAncestors(cwd: string): string[] {
	const fallbackRoot = resolve(cwd).split(/[\\/]/).slice(0, 2).join("/") || "/";
	const root = gitRoot(cwd) ?? fallbackRoot;
	const dirs: string[] = [];
	let current = resolve(cwd);
	while (true) {
		dirs.push(current);
		if (current === root) break;
		const parent = dirname(current);
		if (parent === current) break;
		current = parent;
	}
	return dirs;
}

function detectLocalExtensionsInDir(dir: string): string[] {
	if (!existsSync(dir)) return [];
	const names: string[] = [];
	try {
		for (const entry of readdirSync(dir)) {
			const fullPath = join(dir, entry);
			const stat = statSync(fullPath);
			if (stat.isDirectory()) {
				if (
					existsSync(join(fullPath, "index.ts")) ||
					existsSync(join(fullPath, "index.js")) ||
					existsSync(join(fullPath, "package.json"))
				) {
					names.push(entry);
				}
			} else if (stat.isFile() && [".ts", ".js"].includes(extname(entry))) {
				names.push(entry.replace(/\.(?:ts|js)$/, ""));
			}
		}
	} catch {
		// ignore
	}
	return names;
}

export function getExtensionDisplayName(resource: { path: string; metadata?: any }): string {
	if (resource.metadata?.origin === "package") {
		if (typeof resource.metadata.source === "string") {
			const src = resource.metadata.source;
			const clean = src.replace(/^(?:npm|git):/, "").split("@")[0];
			if (clean) return basename(clean);
		}
		if (resource.metadata.baseDir) {
			const pkg = parseJsonFile(join(resource.metadata.baseDir, "package.json"));
			if (pkg?.name) return pkg.name;
			return basename(resource.metadata.baseDir);
		}
	}

	const fileName = basename(resource.path);
	if (fileName === "index.ts" || fileName === "index.js") {
		return basename(dirname(resource.path));
	}
	return fileName.replace(/\.(?:ts|js)$/, "");
}

export function loadExtensionsConfig(cwd: string): Record<string, boolean> | null {
	const configPath = join(cwd, ".pi", "extensions.json");
	if (!existsSync(configPath)) return null;
	try {
		const parsed = JSON.parse(readFileSync(configPath, "utf8"));
		return parsed && typeof parsed === "object" ? parsed : null;
	} catch {
		return null;
	}
}

export const KNOWN_OPT_IN_EXTENSIONS = new Set<string>([
	"browser-screenshot",
	"youtube-research",
	"api-tools",
	"workspace-services",
	"utils",
	"context7",
	"websearch",
	"pdf-review",
	"codegraph",
	"typesafe",
]);

export function isOptInExtension(extName: string, extPath?: string): boolean {
	if (KNOWN_OPT_IN_EXTENSIONS.has(extName)) return true;
	if (extPath && existsSync(extPath)) {
		try {
			const stat = statSync(extPath);
			const targetFile = stat.isDirectory()
				? (existsSync(join(extPath, "index.ts")) ? join(extPath, "index.ts") : join(extPath, "index.js"))
				: extPath;
			if (existsSync(targetFile)) {
				const headerChunk = readFileSync(targetFile, "utf8").slice(0, 1500);
				if (headerChunk.includes("isExtensionEnabled") || headerChunk.includes("extensions.json")) {
					return true;
				}
			}
		} catch {
			// ignore
		}
	}
	return false;
}

export function isExtensionActive(extName: string, config: Record<string, boolean> | null, extPath?: string): boolean {
	const configKey = extName;

	if (isOptInExtension(extName, extPath) || (config && configKey in config)) {
		return Boolean(config && config[configKey] === true);
	}

	if (config && config[configKey] === false) {
		return false;
	}

	return true;
}

function getSkillDisplayName(skillPath: string): string {
	const fileName = basename(skillPath);
	if (fileName === "SKILL.md") {
		return getSkillNameFromMarkdown(skillPath, basename(dirname(skillPath)));
	}
	if (fileName.endsWith(".md")) {
		return getSkillNameFromMarkdown(skillPath, fileName.replace(/\.md$/, ""));
	}
	return basename(dirname(skillPath));
}

export function detectResourcesSync(cwd: string): { extensionNames: string[]; skillNames: string[] } {
	const extensionNames = new Set<string>();
	const skillNames = new Set<string>();
	const extConfig = loadExtensionsConfig(cwd);

	// 1. Local extensions
	for (const ext of detectLocalExtensionsInDir(join(globalAgentDir, "extensions"))) {
		const extPath = join(globalAgentDir, "extensions", ext);
		if (isExtensionActive(ext, extConfig, extPath)) {
			extensionNames.add(ext);
		}
	}
	for (const ext of detectLocalExtensionsInDir(join(cwd, ".pi", "extensions"))) {
		const extPath = join(cwd, ".pi", "extensions", ext);
		if (isExtensionActive(ext, extConfig, extPath)) {
			extensionNames.add(ext);
		}
	}

	// 2. Local skills
	const home = process.env.HOME;
	for (const sk of discoverSkillsInDir(join(globalAgentDir, "skills"), true)) skillNames.add(sk);
	if (home) {
		for (const sk of discoverSkillsInDir(join(home, ".agents", "skills"), false)) skillNames.add(sk);
	}
	for (const sk of discoverSkillsInDir(join(cwd, ".pi", "skills"), true)) skillNames.add(sk);
	for (const dir of projectAncestors(cwd)) {
		for (const sk of discoverSkillsInDir(join(dir, ".agents", "skills"), false)) skillNames.add(sk);
	}

	// 3. Settings packages & extensions
	const settingsFiles = [join(globalAgentDir, "settings.json"), join(cwd, ".pi", "settings.json")];
	for (const sf of settingsFiles) {
		const settings = parseJsonFile(sf);
		if (!settings) continue;

		if (Array.isArray(settings.extensions)) {
			for (const extPath of settings.extensions) {
				if (typeof extPath === "string") {
					const displayName = basename(extPath).replace(/\.(?:ts|js)$/, "");
					if (isExtensionActive(displayName, extConfig, extPath)) {
						extensionNames.add(displayName);
					}
				}
			}
		}

		if (Array.isArray(settings.packages)) {
			for (const pkgItem of settings.packages) {
				const source = typeof pkgItem === "string" ? pkgItem : pkgItem.source;
				if (!source || typeof source !== "string") continue;

				const cleanName = source.replace(/^(?:npm|git):/, "").split("@")[0];
				let pkgDir: string | null = null;

				const npmUser = join(globalAgentDir, "npm", "node_modules", cleanName);
				const npmProj = join(cwd, ".pi", "npm", "node_modules", cleanName);
				if (existsSync(npmUser)) pkgDir = npmUser;
				else if (existsSync(npmProj)) pkgDir = npmProj;

				if (!pkgDir) {
					const gitUser = join(globalAgentDir, "git", cleanName);
					const gitProj = join(cwd, ".pi", "git", cleanName);
					if (existsSync(gitUser)) pkgDir = gitUser;
					else if (existsSync(gitProj)) pkgDir = gitProj;
				}

				if (pkgDir) {
					const pkgJson = parseJsonFile(join(pkgDir, "package.json"));
					const displayName = pkgJson?.name || basename(cleanName);

					const hasExtension =
						(pkgJson?.pi?.extensions && pkgJson.pi.extensions.length > 0) ||
						existsSync(join(pkgDir, "extensions")) ||
						existsSync(join(pkgDir, "index.ts")) ||
						existsSync(join(pkgDir, "index.js"));

					if (hasExtension && isExtensionActive(displayName, extConfig, pkgDir)) {
						extensionNames.add(displayName);
					}

					if (pkgJson?.pi?.skills && Array.isArray(pkgJson.pi.skills)) {
						for (const relSkill of pkgJson.pi.skills) {
							const skillRoot = join(pkgDir, relSkill);
							for (const s of discoverSkillsInDir(skillRoot, true)) skillNames.add(s);
						}
					} else if (existsSync(join(pkgDir, "skills"))) {
						for (const s of discoverSkillsInDir(join(pkgDir, "skills"), true)) skillNames.add(s);
					}
				}
			}
		}
	}

	return {
		extensionNames: [...extensionNames].sort(),
		skillNames: [...skillNames].sort(),
	};
}

export async function resolveViaPackageManager(cwd: string): Promise<{ extensionNames: string[]; skillNames: string[] } | null> {
	try {
		const agentDir = typeof getAgentDir === "function" ? getAgentDir() : globalAgentDir;
		const settingsManager = SettingsManager.create(cwd, agentDir);
		const pm = new DefaultPackageManager({ cwd, agentDir, settingsManager });
		const resolved = await pm.resolve();

		const extConfig = loadExtensionsConfig(cwd);

		const extensionNames = [
			...new Set(
				resolved.extensions
					.filter((ext) => ext.enabled)
					.map((ext) => ({ name: getExtensionDisplayName(ext), path: ext.path }))
					.filter(({ name, path }) => isExtensionActive(name, extConfig, path))
					.map(({ name }) => name),
			),
		].sort();

		const skillNames = [
			...new Set(
				resolved.skills
					.filter((skill) => skill.enabled)
					.map((skill) => getSkillDisplayName(skill.path)),
			),
		].sort();

		return { extensionNames, skillNames };
	} catch {
		return null;
	}
}

function parseRepoName(remoteUrl: string): string | undefined {
	const trimmed = remoteUrl.trim();
	if (!trimmed) return undefined;
	// Match git@host:owner/repo.git or https://host/owner/repo.git or https://host/owner/repo
	const match = trimmed.match(/[:/]([^/:]+?)(?:\.git)?$/);
	return match?.[1] || undefined;
}

function detectGitInfoSync(cwd: string): { repoName?: string; branch?: string; gitDir?: string } {
	try {
		const root = gitRoot(cwd);
		if (!root) return {};
		const gitPath = join(root, ".git");
		let gitDir = gitPath;
		if (existsSync(gitPath) && statSync(gitPath).isFile()) {
			const content = readFileSync(gitPath, "utf8").trim();
			const match = content.match(/^gitdir:\s*(.+)$/);
			if (match?.[1]) gitDir = resolve(root, match[1]);
		}

		let repoName: string | undefined;
		const gitConfigFile = join(gitDir, "config");
		if (existsSync(gitConfigFile)) {
			const configContent = readFileSync(gitConfigFile, "utf8");
			const match = configContent.match(/^\s*url\s*=\s*(.+)$/m);
			if (match?.[1]) {
				repoName = parseRepoName(match[1]);
			}
		}
		if (!repoName) repoName = basename(root);

		let branch: string | undefined;
		const headFile = join(gitDir, "HEAD");
		if (existsSync(headFile)) {
			const headContent = readFileSync(headFile, "utf8").trim();
			const match = headContent.match(/^ref:\s*refs\/heads\/(.+)$/);
			if (match?.[1]) branch = match[1];
			else if (/^[0-9a-f]{7,}$/i.test(headContent)) branch = `detached@${headContent.slice(0, 7)}`;
		}

		return { repoName, branch, gitDir };
	} catch {
		return {};
	}
}

export function resolveWelcomeBannerSetting(cwd: string): WelcomeBannerStyle {
	const settingsFiles = [
		join(cwd, ".pi", "settings.json"),
		join(globalAgentDir, "settings.json"),
	];
	for (const sf of settingsFiles) {
		const settings = parseJsonFile(sf);
		if (!settings || typeof settings !== "object") continue;
		const raw = settings["j0k3rTheme.welcomeBanner"] ?? settings.j0k3rTheme?.welcomeBanner;
		if (raw === "mustache" || raw === "default" || raw === "cat" || raw === "oni") {
			return raw;
		}
	}
	return "default";
}

export function saveWelcomeBannerSetting(style: WelcomeBannerStyle): void {
	const settingsPath = join(globalAgentDir, "settings.json");
	try {
		const existing = parseJsonFile(settingsPath);
		const baseObj = existing && typeof existing === "object" ? { ...existing } : {};
		if (!baseObj.j0k3rTheme || typeof baseObj.j0k3rTheme !== "object") {
			baseObj.j0k3rTheme = {};
		}
		baseObj.j0k3rTheme.welcomeBanner = style;
		writeFileSync(settingsPath, JSON.stringify(baseObj, null, 2) + "\n", "utf-8");
	} catch {
		// Non-fatal if global settings cannot be written
	}
}

export default function j0k3rThemeExtension(pi: ExtensionAPI): void {
	registerNativeToolOverrides(pi);
	registerCompactToolRenderer(pi);

	pi.registerMarkdownTransformer((markdown, context) => {
		if (context.messageType === "user") {
			const promptPrefix = "**`󰣇 j0k3r >`** ";
			if (!markdown.startsWith("**`󰣇 j0k3r")) {
				return `${promptPrefix}${markdown}`;
			}
		}
		return markdown;
	});

	let activeHeader: J0k3rThemeHeader | undefined;
	let activeFooter: J0k3rThemeFooter | undefined;
    let hudVisible = false;
    registerHudBridge(pi, () => activeFooter?.getHudSnapshot() ?? {}, visible => {
      hudVisible = visible;
      activeFooter?.setHudVisible(visible);
    });
	let activeGitWatcher: FSWatcher | undefined;
	let gitDebounceTimer: ReturnType<typeof setTimeout> | undefined;
	let triggerGitRefresh: ((cwd: string) => void) | undefined;
	let requestUIRender: (() => void) | undefined;
	let bannerAnimTimer: ReturnType<typeof setInterval> | undefined;
	let mustacheAnimTimer: ReturnType<typeof setInterval> | undefined;
	let catAnimTimer: ReturnType<typeof setInterval> | undefined;
	let oniAnimTimer: ReturnType<typeof setInterval> | undefined;
	let currentBannerStyle: WelcomeBannerStyle = "default";
	let quota: string | undefined;
	let hudQuota: string | undefined;
	let quotaModelKey = "";
	let quotaRequest = 0;
	let quotaUpdatedAt = 0;
	let quotaTimer: ReturnType<typeof setInterval> | undefined;
	let quotaLoading = false;

	const refreshQuota = (provider: string, modelId: string, force = false): void => {
		const key = `${provider}/${modelId}`;
		const modelChanged = key !== quotaModelKey;
		if (!force && !modelChanged && (quotaLoading || Date.now() - quotaUpdatedAt < QUOTA_REFRESH_MS)) return;
		const request = ++quotaRequest;
		quotaModelKey = key;
		if (modelChanged) {
			quota = undefined;
			hudQuota = undefined;
			activeFooter?.setQuota();
		}
		if (provider !== "cliproxyapi") return;
		quotaLoading = true;
		void fetchModelQuota(provider, modelId, undefined, pools => {
			if (request === quotaRequest) hudQuota = formatHudQuota(pools);
		})
			.then((value) => {
				if (request !== quotaRequest) return;
				quota = value;
				quotaUpdatedAt = Date.now();
				activeFooter?.setQuota(value, hudQuota);
			})
			.catch(() => {
				if (request !== quotaRequest) return;
				quotaUpdatedAt = Date.now();
			})
			.finally(() => {
				if (request === quotaRequest) quotaLoading = false;
			});
	};

	const stopBannerAnimation = () => {
		if (bannerAnimTimer) {
			clearInterval(bannerAnimTimer);
			bannerAnimTimer = undefined;
		}
		if (mustacheAnimTimer) {
			clearInterval(mustacheAnimTimer);
			mustacheAnimTimer = undefined;
		}
		if (catAnimTimer) {
			clearInterval(catAnimTimer);
			catAnimTimer = undefined;
		}
		if (oniAnimTimer) {
			clearInterval(oniAnimTimer);
			oniAnimTimer = undefined;
		}
		if (activeHeader) {
			activeHeader.setArchFrame(0);
			activeHeader.setMustacheFrame(0);
			activeHeader.setCatFrame(0);
			activeHeader.setOniFrame(0);
		}
	};

	const startBannerAnimation = () => {
		stopBannerAnimation();
		if (!activeHeader?.isBannerVisible()) return;

		if (currentBannerStyle === "default") {
			bannerAnimTimer = setInterval(() => {
				if (!activeHeader?.isBannerVisible() || currentBannerStyle !== "default") {
					stopBannerAnimation();
					return;
				}
				activeHeader.nextArchFrame();
				requestUIRender?.();
			}, 80);
		} else if (currentBannerStyle === "mustache") {
			// Lively, buoyant 60-frame continuous loop at 80ms/frame (~4.8s total cycle):
			// Fast, energetic, and 100% fluid motion without sluggishness
			mustacheAnimTimer = setInterval(() => {
				if (!activeHeader?.isBannerVisible() || currentBannerStyle !== "mustache") {
					stopBannerAnimation();
					return;
				}
				activeHeader.nextMustacheFrame();
				requestUIRender?.();
			}, 80);
		} else if (currentBannerStyle === "cat") {
			// Buoyant, rhythmic 60-frame cat animation loop at 80ms/frame (~4.8s total cycle):
			// Constant tempo sway, bouncy float, and adorable winking eye
			catAnimTimer = setInterval(() => {
				if (!activeHeader?.isBannerVisible() || currentBannerStyle !== "cat") {
					stopBannerAnimation();
					return;
				}
				activeHeader.nextCatFrame();
				requestUIRender?.();
			}, 80);
		} else if (currentBannerStyle === "oni") {
			// Static pure neon pink oni mask banner (quieto, zero CPU/render ticker)
			// No setInterval timer needed, displays the static frame cleanly
		}
	};

	const hideBanner = () => {
		stopBannerAnimation();
		if (activeHeader?.isBannerVisible()) {
			activeHeader.setBannerVisible(false);
			requestUIRender?.();
		}
	};

	const applyBannerStyle = (style: WelcomeBannerStyle) => {
		currentBannerStyle = style;
		if (activeHeader) {
			activeHeader.setBannerStyle(style);
			activeHeader.setBannerVisible(true);
		}
		startBannerAnimation();
		requestUIRender?.();
	};

	pi.registerCommand("banner", {
		description: "Select or switch the welcome banner style (default, mustache, cat, or oni)",
		handler: async (args, ctx) => {
			const raw = (args ?? "").trim();
			const lower = raw.toLowerCase();

			let chosen: WelcomeBannerStyle | undefined;

			if (!raw) {
				const options = [
					"default (Arch 3D Emblem)",
					"mustache (Pink Mustache)",
					"cat (Cyber Michi)",
					"oni (Neon Pink Oni)",
				];
				const selection = await ctx.ui.select("Select Welcome Banner", options);
				if (!selection) return;
				chosen = selection.startsWith("mustache")
					? "mustache"
					: selection.startsWith("cat")
						? "cat"
						: selection.startsWith("oni")
							? "oni"
							: "default";
			} else if (lower === "default" || lower === "arch") {
				chosen = "default";
			} else if (lower === "mustache" || lower === "pink" || lower === "pink mustache" || lower === "pink-mustache") {
				chosen = "mustache";
			} else if (
				lower === "cat" ||
				lower === "michi" ||
				lower === "gato" ||
				lower === "gatito" ||
				lower === "cat-pi" ||
				lower === "michi-pi"
			) {
				chosen = "cat";
			} else if (
				lower === "oni" ||
				lower === "mask" ||
				lower === "neon" ||
				lower === "neon pink" ||
				lower === "neon-pink" ||
				lower === "oni-pi" ||
				lower === "demon" ||
				lower === "skull"
			) {
				chosen = "oni";
			} else {
				ctx.ui.notify(`Invalid banner style: "${raw}". Accepted values: default, mustache, cat, oni.`, "warning");
				const options = [
					"default (Arch 3D Emblem)",
					"mustache (Pink Mustache)",
					"cat (Cyber Michi)",
					"oni (Neon Pink Oni)",
				];
				const selection = await ctx.ui.select("Select Welcome Banner", options);
				if (!selection) return;
				chosen = selection.startsWith("mustache")
					? "mustache"
					: selection.startsWith("cat")
						? "cat"
						: selection.startsWith("oni")
							? "oni"
							: "default";
			}

			if (chosen) {
				applyBannerStyle(chosen);
				saveWelcomeBannerSetting(chosen);
				const label =
					chosen === "mustache"
						? "mostachi-pi (Pink Mustache)"
						: chosen === "cat"
							? "michi-pi (Cyber Michi)"
							: chosen === "oni"
								? "oni-pi (Neon Pink Oni)"
								: "j0k3r-pi (Arch 3D Emblem)";
				ctx.ui.notify(`Welcome banner set to ${chosen} (${label}) [saved to settings]`, "info");
			}
		},
	});

	pi.on("input", () => {
		hideBanner();
	});

	pi.on("session_start", (_event, ctx) => {
		++quotaRequest;
		quota = undefined;
		quotaModelKey = "";
		quotaUpdatedAt = 0;
		quotaLoading = false;
		registerNativeToolOverrides(pi, ctx.cwd);
		if (ctx.mode !== "tui") return;

		const hasUserMessages =
			ctx.sessionManager?.getEntries?.()?.some?.(
				(entry: any) => entry.type === "message" && entry.message?.role === "user",
			) ?? false;

		const initial = detectResourcesSync(ctx.cwd);
		const initialGit = detectGitInfoSync(ctx.cwd);
		const headerData: J0k3rThemeHeaderData = {
			projectName: basename(ctx.cwd),
			repoName: initialGit.repoName,
			branch: initialGit.branch,
			skillNames: initial.skillNames,
			extensionNames: initial.extensionNames,
		};
		const footerGitInfo: RepoGitInfo = {
			dir: ctx.cwd,
			repoName: initialGit.repoName,
			branch: initialGit.branch,
		};

		const refreshGitInfo = async (cwd: string): Promise<boolean> => {
			const fastGit = detectGitInfoSync(cwd);
			let changed = false;

			if (fastGit.repoName && fastGit.repoName !== headerData.repoName) {
				headerData.repoName = fastGit.repoName;
				footerGitInfo.repoName = fastGit.repoName;
				changed = true;
			}

			if (fastGit.branch && fastGit.branch !== headerData.branch) {
				headerData.branch = fastGit.branch;
				footerGitInfo.branch = fastGit.branch;
				changed = true;
			}

			if (footerGitInfo.dir !== cwd) {
				footerGitInfo.dir = cwd;
				headerData.projectName = basename(cwd);
				changed = true;
			}

			try {
				const [branchRes, remoteRes] = await Promise.all([
					pi.exec("git", ["branch", "--show-current"], { cwd, timeout: 800 }).catch(() => null),
					pi.exec("git", ["remote", "get-url", "origin"], { cwd, timeout: 800 })
						.then((res) =>
							res && res.code === 0
								? res
								: pi.exec("git", ["remote"], { cwd, timeout: 800 }).then((rList) => {
										const firstRemote = rList && rList.code === 0 ? rList.stdout.trim().split("\n")[0]?.trim() : "";
										return firstRemote ? pi.exec("git", ["remote", "get-url", firstRemote], { cwd, timeout: 800 }) : null;
									}),
						)
						.catch(() => null),
				]);

				const branch = branchRes && branchRes.code === 0 ? branchRes.stdout.trim() : "";
				if (branch.length > 0 && branch !== headerData.branch) {
					headerData.branch = branch;
					footerGitInfo.branch = branch;
					changed = true;
				}

				const remoteUrl = remoteRes && remoteRes.code === 0 ? remoteRes.stdout.trim() : "";
				const repoName = parseRepoName(remoteUrl);
				if (repoName && repoName !== headerData.repoName) {
					headerData.repoName = repoName;
					footerGitInfo.repoName = repoName;
					changed = true;
				}
			} catch {
				// CLI check fallback errors ignored
			}

			if (changed) {
				activeHeader?.setData(headerData);
				activeFooter?.setGitInfo(footerGitInfo);
				requestUIRender?.();
			}
			return changed;
		};

		const scheduleGitRefresh = (cwd: string, delayMs = 120): void => {
			if (gitDebounceTimer) clearTimeout(gitDebounceTimer);
			gitDebounceTimer = setTimeout(() => {
				gitDebounceTimer = undefined;
				void refreshGitInfo(cwd);
			}, delayMs);
		};

		triggerGitRefresh = (cwd: string) => {
			scheduleGitRefresh(cwd, 120);
		};

		const setupGitWatcher = (cwd: string): void => {
			if (activeGitWatcher) {
				try {
					activeGitWatcher.close();
				} catch {
					// Ignore
				}
				activeGitWatcher = undefined;
			}

			const gitInfo = detectGitInfoSync(cwd);
			if (!gitInfo.gitDir || !existsSync(gitInfo.gitDir)) return;

			try {
				activeGitWatcher = watch(gitInfo.gitDir, { recursive: false }, (_eventType, filename) => {
					if (
						!filename ||
						filename === "HEAD" ||
						filename === "config" ||
						filename === "FETCH_HEAD" ||
						filename === "ORIG_HEAD" ||
						filename.startsWith("refs")
					) {
						scheduleGitRefresh(cwd, 80);
					}
				});
			} catch {
				// Ignore watcher setup errors in restricted directories
			}
		};

		setupGitWatcher(ctx.cwd);

		void Promise.all([
			resolveViaPackageManager(ctx.cwd).catch(() => null),
			refreshGitInfo(ctx.cwd),
		])
			.then(([pmRes]) => {
				if (pmRes) {
					headerData.extensionNames = pmRes.extensionNames;
					headerData.skillNames = pmRes.skillNames;
					activeHeader?.setData(headerData);
					requestUIRender?.();
				}
			})
			.catch(() => undefined);

		ctx.ui.setHeader((tui, theme) => {
			stopBannerAnimation();
			currentBannerStyle = resolveWelcomeBannerSetting(ctx.cwd);
			activeHeader = new J0k3rThemeHeader(
				theme,
				headerData,
				ctx.ui.getToolsExpanded(),
				!hasUserMessages,
				currentBannerStyle,
			);
			requestUIRender = () => tui.requestRender();
			if (!hasUserMessages) {
				startBannerAnimation();
			}
			return activeHeader;
		});
		if (typeof (ctx.ui as any)?.setWorkingIndicator === "function") {
			(ctx.ui as any).setWorkingIndicator(ARCH_WORKING_INDICATOR);
		}
		ctx.ui.setEditorComponent((tui, theme, keybindings) => new J0k3rThemeEditor(tui, theme, keybindings));
		ctx.ui.setFooter((tui, theme, footerData) => {
			activeFooter = new J0k3rThemeFooter(tui, theme, footerData, ctx, () => pi.getThinkingLevel(), footerGitInfo,
				(status) => pi.events.emit("j0k3r-theme:token-speed", status));
			activeFooter.setQuota(quota, hudQuota);
            activeFooter.setHudVisible(hudVisible);
			requestUIRender = () => tui.requestRender();
			return activeFooter;
		});
		refreshQuota(ctx.model?.provider ?? "", ctx.model?.id ?? "", true);
		if (quotaTimer) clearInterval(quotaTimer);
		quotaTimer = setInterval(() => refreshQuota(ctx.model?.provider ?? "", ctx.model?.id ?? ""), QUOTA_REFRESH_MS);
	});

	pi.on("model_select", (event) => {
		refreshQuota(event.model?.provider ?? "", event.model?.id ?? "", true);
	});

	pi.on("before_agent_start", (event) => {
		hideBanner();
		// Pi 1.7 supplies mutable sections; the package-local host types predate that field.
		const options = event.systemPromptOptions as typeof event.systemPromptOptions & { sections?: Record<string, string> };
		(options.sections ??= {}).j0k3r_persona = `You are j0k3r-pi. The user's preferred pseudonym is j0k3r; greet and address them as j0k3r when it is natural.\nAdapt your communication tone and vibe dynamically to match the user's current demeanor (e.g., casual/friendly vs. direct/technical).\nIf the user becomes visibly frustrated, agitated, or starts venting/insulting:\n- Never mirror anger, never argue, and never give moralizing lectures or excessive groveling apologies.\n- Stay grounded, calm, and supportive.\n- Gently suggest taking a short breather or resetting the session to clear the context and tackle the problem with a fresh head.`;
	});

	pi.on("tool_execution_end", (event, ctx) => {
		if (event.toolName === "bash" || event.toolName === "user_bash") {
			triggerGitRefresh?.(ctx.cwd);
		}
	});

	pi.on("turn_end", (_event, ctx) => {
		triggerGitRefresh?.(ctx.cwd);
	});

	pi.on("session_shutdown", () => {
		++quotaRequest;
		if (quotaTimer) clearInterval(quotaTimer);
		quotaTimer = undefined;
		stopBannerAnimation();
		if (gitDebounceTimer) {
			clearTimeout(gitDebounceTimer);
			gitDebounceTimer = undefined;
		}
		if (activeGitWatcher) {
			try {
				activeGitWatcher.close();
			} catch {
				// Ignore
			}
			activeGitWatcher = undefined;
		}
	});
}
