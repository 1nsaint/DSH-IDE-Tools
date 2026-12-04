/**
 * dsh-plugin-list-filter — host half.
 *
 * Returns custom plugin ids and short descriptions for the Settings plugin list.
 * Also: fire-and-forget suite reinstall via stock pluginManager (survives self-unload).
 */
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { registerRpcChannel } from "dsh-ide-shared/register-rpc-channel.js";

const name = "dsh-plugin-list-filter";
const inject = ["connection", "webServer", "pluginManager"];
const RPC_CHANNEL = "/plugin-list-filter";
const DSH_HOME = process.env.DSH_HOME || "/home/node/.dsh";
const PLUGINS_DIR = path.join(DSH_HOME, "plugins");
const PROFILE_PATCH = path.join(DSH_HOME, "profiles/web/cordis.patch.yml");
const UPSTREAM_NM = "/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules";
const SUITE_NAME = "dsh-ide-tools";
const SUITE_SPEC = process.env.DSH_IDE_TOOLS_SPEC || "https://github.com/1nsaint/DSH-IDE-Tools";
const STATUS_PATH = path.join(DSH_HOME, "plugins-data", "dsh-suite-update.json");

function ok(value) {
	return { ok: true, value };
}

function transportError(error) {
	return {
		ok: false,
		error: {
			code: "internal",
			message: error instanceof Error ? error.message : String(error),
			details: {},
		},
	};
}

function moduleShortName(moduleName) {
	return String(moduleName || "")
		.replace(/^@deepseek-ai\//, "")
		.replace(/^cordis:/, "")
		.replace(/^cordis-plugin-/, "")
		.replace(/^dsh-(?:host-|client-)?/, "");
}

async function idsFromPatch(file) {
	/** @type {Set<string>} */
	const ids = new Set();
	let text;
	try {
		text = await readFile(file, "utf8");
	} catch {
		return ids;
	}
	for (const m of text.matchAll(/^\s*-\s+id:\s*(\S+)/gm)) {
		ids.add(m[1].replace(/^['"]|['"]$/g, ""));
	}
	for (const m of text.matchAll(/^\s*name:\s*(dsh-[^\s#]+)/gm)) {
		ids.add(m[1].replace(/^['"]|['"]$/g, ""));
	}
	for (const m of text.matchAll(/^\s*-\s+name:\s*(dsh-[^\s#]+)/gm)) {
		ids.add(m[1].replace(/^['"]|['"]$/g, ""));
	}
	return ids;
}

async function readPackageMeta(pkgPath) {
	try {
		const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
		const description = typeof pkg.description === "string" ? pkg.description.trim() : "";
		const pkgName = typeof pkg.name === "string" ? pkg.name.trim() : "";
		return { description, name: pkgName };
	} catch {
		return { description: "", name: "" };
	}
}

function putDesc(map, key, description) {
	const k = String(key || "").trim();
	const d = String(description || "").trim();
	if (!k || !d || map[k]) return;
	map[k] = d;
}

function indexPackageName(map, pkgName, description) {
	if (!pkgName || !description) return;
	putDesc(map, pkgName, description);
	putDesc(map, moduleShortName(pkgName), description);
	const base = pkgName.includes("/") ? pkgName.slice(pkgName.lastIndexOf("/") + 1) : pkgName;
	putDesc(map, base, description);
}

async function indexPackagesInDir(root, map) {
	let ents;
	try {
		ents = await readdir(root, { withFileTypes: true });
	} catch {
		return;
	}
	for (const ent of ents) {
		if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
		const { description, name: pkgName } = await readPackageMeta(path.join(root, ent.name, "package.json"));
		if (!description) continue;
		indexPackageName(map, pkgName || ent.name, description);
		putDesc(map, ent.name, description);
	}
}

async function collectCustomIds() {
	/** @type {Set<string>} */
	const ids = new Set();
	try {
		const ents = await readdir(PLUGINS_DIR, { withFileTypes: true });
		for (const ent of ents) {
			if (ent.isDirectory() && ent.name && !ent.name.startsWith(".")) ids.add(ent.name);
		}
	} catch (err) {
		console.warn(`[${name}] readdir ${PLUGINS_DIR} failed:`, err instanceof Error ? err.message : err);
	}
	for (const id of await idsFromPatch(PROFILE_PATCH)) ids.add(id);
	return [...ids].sort((a, b) => a.localeCompare(b));
}

async function collectDescriptions() {
	/** @type {Record<string, string>} */
	const map = {};

	await indexPackagesInDir(PLUGINS_DIR, map);
	await indexPackagesInDir(path.join(UPSTREAM_NM, "@deepseek-ai"), map);
	await indexPackagesInDir(UPSTREAM_NM, map);

	try {
		const text = await readFile(PROFILE_PATCH, "utf8");
		const blocks = text.split(/^\s*-\s+id:/gm).slice(1);
		for (const block of blocks) {
			const idMatch = block.match(/^(\S+)/);
			const nameMatch = block.match(/^\s*name:\s*(dsh-[^\s#]+)/m);
			if (!idMatch || !nameMatch) continue;
			const id = idMatch[1].replace(/^['"]|['"]$/g, "");
			const folder = nameMatch[1].replace(/^['"]|['"]$/g, "");
			if (map[folder] && !map[id]) map[id] = map[folder];
		}
	} catch { /* ignore */ }

	return map;
}

async function writeStatus(payload) {
	try {
		await mkdir(path.dirname(STATUS_PATH), { recursive: true });
		await writeFile(STATUS_PATH, `${JSON.stringify({ ...payload, t: Date.now() }, null, 2)}\n`, "utf8");
	} catch (err) {
		console.warn(`[${name}] status write failed:`, err instanceof Error ? err.message : err);
	}
}

async function readStatus() {
	try {
		return JSON.parse(await readFile(STATUS_PATH, "utf8"));
	} catch {
		return null;
	}
}

function managementMessage(result) {
	if (!result) return "no response";
	if (result.ok === false) {
		return result.error?.message || result.error?.code || "failed";
	}
	const err = result.value?.error;
	if (err?.code) return err.message || err.code;
	return "";
}

/**
 * @param {any} pluginManager
 */
async function detectInstallMode(pluginManager) {
	if (!pluginManager?.listBundles) {
		return {
			mode: "unknown",
			detail: "pluginManager unavailable",
		};
	}
	try {
		const bundles = await pluginManager.listBundles();
		const suite = Array.isArray(bundles)
			? bundles.find((b) => b?.name === SUITE_NAME)
			: null;
		if (!suite) {
			return {
				mode: "diy",
				detail: "No dsh-ide-tools package — DIY link-mounted plugins. Pull/reload the plugins folder instead of Update.",
			};
		}
		const source = String(suite.source || suite.installTarget?.spec || "");
		if (/^(?:link|file):/i.test(source)) {
			return {
				mode: "diy",
				source,
				detail: `Suite is a local ${source.split(":")[0]}: mount. Edit/pull that folder instead of Update.`,
			};
		}
		return {
			mode: "suite",
			source,
			detail: `Installed from ${source || "GitHub / registry"}.`,
			spec: SUITE_SPEC,
		};
	} catch (err) {
		return {
			mode: "unknown",
			detail: err instanceof Error ? err.message : String(err),
		};
	}
}

/**
 * Runs outside the plugin fiber so removeBundle can unload this package
 * without cancelling the install half.
 * @param {any} pluginManager
 */
function queueSuiteReinstall(pluginManager) {
	const pm = pluginManager;
	setImmediate(() => {
		(async () => {
			try {
				await writeStatus({ phase: "removing", spec: SUITE_SPEC });
				const removed = await pm.removeBundle(SUITE_NAME);
				const removeErr = managementMessage(removed);
				if (removeErr && removed?.ok === false) {
					await writeStatus({ phase: "error", error: `Uninstall failed: ${removeErr}`, spec: SUITE_SPEC });
					return;
				}
				await writeStatus({ phase: "installing", spec: SUITE_SPEC, removeNote: removeErr || null });
				const installed = await pm.installBundle(SUITE_SPEC, { enabled: true });
				const installErr = managementMessage(installed);
				if (installed?.ok === false || installErr) {
					await writeStatus({
						phase: "error",
						error: `Install failed: ${installErr || "unknown"}`,
						spec: SUITE_SPEC,
					});
					return;
				}
				await writeStatus({ phase: "done", spec: SUITE_SPEC });
			} catch (err) {
				await writeStatus({
					phase: "error",
					error: err instanceof Error ? err.message : String(err),
					spec: SUITE_SPEC,
				});
			}
		})().catch((err) => {
			console.warn(`[${name}] suite reinstall crashed:`, err);
		});
	});
}

/**
 * @param {any} ctx
 */
function registerRpc(ctx) {
	const pluginManager = ctx.get?.("pluginManager") || ctx.pluginManager;
	const dispose = registerRpcChannel(ctx, RPC_CHANNEL, async (endpoint) => {
		try {
			switch (endpoint) {
				case "customIds":
					return ok({
						ids: await collectCustomIds(),
						generatedAt: Date.now(),
					});
				case "catalogMeta":
					return ok({
						ids: await collectCustomIds(),
						descriptions: await collectDescriptions(),
						generatedAt: Date.now(),
					});
				case "suiteStatus": {
					const mode = await detectInstallMode(pluginManager);
					const status = await readStatus();
					return ok({ mode, status, spec: SUITE_SPEC, suiteName: SUITE_NAME });
				}
				case "suiteUpdate": {
					const mode = await detectInstallMode(pluginManager);
					if (mode.mode !== "suite") {
						return transportError(new Error(mode.detail));
					}
					if (!pluginManager?.removeBundle || !pluginManager?.installBundle) {
						return transportError(new Error("pluginManager missing remove/install"));
					}
					await writeStatus({ phase: "queued", spec: SUITE_SPEC });
					queueSuiteReinstall(pluginManager);
					return ok({ started: true, spec: SUITE_SPEC });
				}
				default:
					return transportError(new Error(`dsh-plugin-list-filter unknown endpoint: ${endpoint}`));
			}
		} catch (error) {
			return transportError(error);
		}
	}, { authority: "loopback" });
	return () => dispose();
}

/**
 * @param {any} ctx
 */
function apply(ctx) {
	ctx.inject(["connection", "webServer", "pluginManager"], (connectionCtx) => {
		connectionCtx.effect(() => registerRpc(connectionCtx), `${name}: rpc`);
	});
}

export {
	apply,
	name,
	collectCustomIds,
	collectDescriptions,
	moduleShortName,
	inject,
};
