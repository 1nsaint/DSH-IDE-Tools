/**
 * dsh-lite-tools — opt-in lazy tool schemas for small-GPU prefills.
 *
 * Lite on: the model request only carries list_tools / expand_tool / invoke_tool.
 * Real tools stay registered (approvals, guards) but a guard rejects direct calls.
 * expand_tool returns the schema; invoke_tool validates and runs it.
 * Lite off: assembly.tools is unchanged.
 *
 * The suite catalog is always injected so the model knows which local plugins exist.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { AsyncLocalStorage } from "node:async_hooks";
import { registerRpcChannel, ok, transportError } from "../../dsh-ide-shared/register-rpc-channel.js";
import { SUITE_LINES } from "./suite.js";

export const name = "dsh-lite-tools";
export const inject = ["tools", "systemPrompt", "connection", "webServer"];

const PLUGIN = "dsh-lite-tools";
const GATES = new Set(["list_tools", "expand_tool", "invoke_tool"]);
const als = new AsyncLocalStorage();

/** @type {boolean} */
let enabled = false;

/** @type {Map<string, Map<string, { name: string, description: string, parameters: unknown }>>} */
const schemasByAgent = new Map();
/** @type {Map<string, Set<string>>} */
const expandedBySession = new Map();

function storePath() {
	const home = process.env.DSH_HOME || join(homedir(), ".dsh");
	return join(home, "plugins-data", "dsh-lite-tools.json");
}

function envLock() {
	const value = process.env.LITE_TOOLS;
	if (value === "1" || value === "true") return true;
	if (value === "0" || value === "false") return false;
	return null;
}

async function loadEnabled() {
	const locked = envLock();
	if (locked !== null) return locked;
	try {
		const raw = JSON.parse(await readFile(storePath(), "utf8"));
		return raw?.enabled === true;
	} catch {
		return false;
	}
}

function oneLine(description) {
	const text = String(description || "").replace(/\s+/g, " ").trim();
	if (text.length <= 140) return text;
	return `${text.slice(0, 137)}…`;
}

function indexLines(schemas) {
	return [...schemas.values()]
		.filter((tool) => !GATES.has(tool.name))
		.map((tool) => `- ${tool.name} — ${oneLine(tool.description) || "(no description)"}`)
		.join("\n");
}

function sessionKey(agent) {
	return agent?.session?.id || agent?.id || "global";
}

function agentKey(agent) {
	return agent?.id || sessionKey(agent);
}

function schemaMapFor(agent) {
	return schemasByAgent.get(agentKey(agent));
}

function expandedSet(agent) {
	const key = sessionKey(agent);
	let set = expandedBySession.get(key);
	if (!set) {
		set = new Set();
		expandedBySession.set(key, set);
	}
	return set;
}

function gateSchemas() {
	return [
		{
			name: "list_tools",
			description: "List available tools as name + one line. Does not execute anything. Schemas are not included.",
			parameters: { type: "object", properties: {}, additionalProperties: false },
		},
		{
			name: "expand_tool",
			description: "Return the full JSON schema and usage for one tool. No side effects. Required before invoke_tool.",
			parameters: {
				type: "object",
				properties: {
					name: { type: "string", description: "Tool name from the index." },
				},
				required: ["name"],
				additionalProperties: false,
			},
		},
		{
			name: "invoke_tool",
			description: "Validate arguments and run a tool that was expand_tool'd earlier in this session. Rejects unknown tools and calls that were not expanded.",
			parameters: {
				type: "object",
				properties: {
					name: { type: "string", description: "Tool name previously passed to expand_tool." },
					arguments: {
						type: "object",
						description: "Arguments matching the expanded schema.",
						additionalProperties: true,
					},
				},
				required: ["name"],
				additionalProperties: false,
			},
		},
	];
}

function textResult(text) {
	return { text: String(text) };
}

async function importDefineTool() {
	const candidates = [
		"/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js",
	];
	for (const path of candidates) {
		try {
			const mod = await import(path);
			if (typeof mod.defineTool === "function") return mod.defineTool;
		} catch {
			/* next */
		}
	}
	throw new Error(`${PLUGIN}: defineTool import failed`);
}

function flattenResult(result) {
	if (result == null) return "";
	if (typeof result === "string") return result;
	const content = result.content ?? result.value?.content;
	if (Array.isArray(content)) {
		const text = content
			.map((block) => (typeof block?.text === "string" ? block.text : ""))
			.filter(Boolean)
			.join("\n");
		if (text) return text;
	}
	if (typeof result.text === "string") return result.text;
	try {
		return JSON.stringify(result, null, 2);
	} catch {
		return String(result);
	}
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
	ctx.inject(["tools", "systemPrompt"], (scope) => {
		const tools = scope.tools;
		const systemPrompt = scope.systemPrompt;

		void loadEnabled().then((value) => {
			enabled = value;
			console.log(`[${PLUGIN}] ${enabled ? "enabled" : "disabled"}`);
		});

		systemPrompt.context({
			name: "lite-tools:suite",
			order: 14,
			interpolate: false,
			text: () => {
				const lines = [
					"Local plugin suite (homelab, not stock DeepSeek cloud tools):",
					...SUITE_LINES,
				];
				if (!enabled) return lines.join("\n");
				lines.push(
					"",
					"Lite tools is ON. Do not call real tools by name.",
					"1. Pick a name from the tool index below (or list_tools).",
					"2. expand_tool({ name }) — returns the schema, does not run it.",
					"3. invoke_tool({ name, arguments }) — runs it. invoke without expand is rejected.",
				);
				return lines.join("\n");
			},
		});

		scope.on("system-prompt/assemble", async (assembly, context, next) => {
			const built = typeof next === "function" ? await next() : assembly;
			if (!enabled) return built;
			const agent = context?.agent;
			const full = Array.isArray(built?.tools) ? built.tools : [];
			const map = new Map();
			for (const tool of full) {
				if (!tool?.name || GATES.has(tool.name)) continue;
				map.set(tool.name, {
					name: tool.name,
					description: String(tool.description || ""),
					parameters: tool.parameters,
				});
			}
			if (agent) schemasByAgent.set(agentKey(agent), map);
			const gates = gateSchemas();
			const fullChars = JSON.stringify(full).length;
			const gateChars = JSON.stringify(gates).length;
			console.log(
				`[${PLUGIN}] tool payload ${full.length} schemas ~${fullChars} chars → ${gates.length} gates ~${gateChars} chars`,
			);
			const index = indexLines(map);
			const contexts = Array.isArray(built.contexts)
				? built.contexts.map((entry) => (
					entry?.name === "lite-tools:suite"
						? { ...entry, text: `${entry.text}\n\nTool index:\n${index || "(none)"}` }
						: entry
				))
				: built.contexts;
			return { ...built, tools: gates, contexts };
		});

		tools.guard((exec) => {
			if (!enabled || GATES.has(exec.name)) return undefined;
			const store = als.getStore();
			if (store?.name === exec.name) return undefined;
			return (
				`Lite tools: "${exec.name}" is not directly callable. ` +
				`Call expand_tool({ name: "${exec.name}" }) then invoke_tool with arguments. ` +
				`Direct calls are rejected and do not run.`
			);
		});

		void importDefineTool().then((defineTool) => {
			const output = {
				schema: { type: "json" },
				render: (_args, value) => [{
					type: "text",
					text: typeof value?.text === "string" ? value.text : JSON.stringify(value, null, 2),
				}],
			};

			const register = (spec) => {
				try {
					tools.register(defineTool({ ...spec, output }));
					console.log(`[${PLUGIN}] registered ${spec.name}`);
				} catch (error) {
					console.warn(
						`[${PLUGIN}] register ${spec.name} failed: ${error instanceof Error ? error.message : error}`,
					);
				}
			};

			register({
				name: "list_tools",
				description: "List available tools as name + one line. Does not execute anything.",
				parameters: {},
				execute: async (_args, exec) => {
					const map = schemaMapFor(exec.agent) ?? new Map();
					const body = indexLines(map) || "(no tools visible)";
					return textResult(body);
				},
			});

			register({
				name: "expand_tool",
				description: "Return the full JSON schema for one tool. Does not execute it.",
				parameters: {
					name: { type: "string", required: true, description: "Tool name from the index." },
				},
				execute: async (args, exec) => {
					const toolName = String(args.name || "").trim();
					const map = schemaMapFor(exec.agent);
					const schema = map?.get(toolName);
					if (!schema) {
						throw new Error(`Unknown tool "${toolName}". Call list_tools and use an exact name.`);
					}
					expandedSet(exec.agent).add(toolName);
					return textResult(JSON.stringify({
						name: schema.name,
						description: schema.description,
						parameters: schema.parameters,
						next: "Call invoke_tool with this name and arguments matching parameters. Nothing has run yet.",
					}, null, 2));
				},
			});

			register({
				name: "invoke_tool",
				description: "Run a tool previously returned by expand_tool. Validates arguments, then executes.",
				parameters: {
					name: { type: "string", required: true, description: "Expanded tool name." },
					arguments: { type: "json", description: "Arguments object matching the expanded schema. Omit for tools with no parameters." },
				},
				execute: async (args, exec) => {
					const toolName = String(args.name || "").trim();
					const map = schemaMapFor(exec.agent);
					if (!map?.has(toolName)) {
						throw new Error(`Unknown tool "${toolName}". Expand a name from list_tools first.`);
					}
					if (!expandedSet(exec.agent).has(toolName)) {
						throw new Error(
							`invoke_tool refused "${toolName}": expand_tool was not called for it in this session. No action was taken.`,
						);
					}
					const toolArgs = args.arguments && typeof args.arguments === "object" ? args.arguments : {};
					const callId = `lite-${toolName}-${Date.now()}`;
					const signal = exec.signal ?? new AbortController().signal;
					const result = await als.run({ name: toolName }, () => tools.execute({
						name: toolName,
						arguments: toolArgs,
						agent: exec.agent,
						callId,
						signal,
					}));
					if (result?.isError) {
						throw new Error(flattenResult(result) || `Tool "${toolName}" failed`);
					}
					return textResult(flattenResult(result));
				},
			});
		}).catch((error) => {
			scope.logger?.warn?.(`[${PLUGIN}] ${error instanceof Error ? error.message : error}`);
		});

		scope.on("agent/disposed", (payload) => {
			const agent = payload?.agent;
			if (!agent) return;
			schemasByAgent.delete(agentKey(agent));
		});
	});

	ctx.inject(["connection", "webServer"], (scope) => {
		scope.effect(() => registerRpcChannel(scope, "/lite-tools", async (endpoint, payload) => {
			try {
				if (endpoint === "get") {
					return ok({ enabled, locked: envLock() !== null });
				}
				if (endpoint === "set") {
					if (envLock() !== null) {
						return transportError(new Error("LITE_TOOLS is set in the environment, so the Settings switch cannot change it."));
					}
					await setEnabled(payload?.enabled === true);
					console.log(`[${PLUGIN}] ${enabled ? "enabled" : "disabled"} (settings)`);
					return ok({ enabled, locked: false });
				}
				return transportError(new Error(`unknown endpoint: ${endpoint}`));
			} catch (error) {
				return transportError(error);
			}
		}), `${PLUGIN}: rpc`);
	});
}

export async function setEnabled(value) {
	const path = storePath();
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, `${JSON.stringify({ enabled: Boolean(value) }, null, 2)}\n`, "utf8");
	enabled = Boolean(value);
}
