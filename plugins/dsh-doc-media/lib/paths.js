import { isAbsolute, resolve, normalize } from "node:path";
import { readFile, stat } from "node:fs/promises";
import { MAX_BYTES } from "./kinds.js";

/**
 * Resolve a user/agent path against session cwd when relative.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} filePath
 * @param {import('@deepseek-ai/dsh-tools').ToolExecutionInput | undefined} [exec]
 */
export function resolveFilePath(ctx, filePath, exec) {
	const raw = String(filePath || "").trim();
	if (!raw) throw new Error("path required");
	if (raw.startsWith("dssh://")) throw new Error("remote dssh:// paths are not supported by doc-media yet; copy locally first");
	if (isAbsolute(raw)) return normalize(raw);

	const cwd =
		exec?.agent?.session?.header?.cwd ||
		sessionCwd(ctx) ||
		process.cwd();
	return normalize(resolve(String(cwd), raw));
}

function sessionCwd(ctx) {
	try {
		const agents = ctx.agents ?? ctx.get?.("agents");
		const initiator = agents && typeof agents.currentInitiator === "function" ? agents.currentInitiator() : undefined;
		const c = initiator?.session?.header?.cwd;
		if (typeof c === "string" && c) return c;
	} catch { /* ignore */ }
	try {
		const agents = ctx.agents ?? ctx.get?.("agents");
		const list = agents && typeof agents.list === "function" ? agents.list() : [];
		for (const a of list || []) {
			const c = a?.session?.header?.cwd;
			if (typeof c === "string" && c) return c;
		}
	} catch { /* ignore */ }
	return null;
}

/**
 * @param {string} absPath
 * @param {{ maxBytes?: number }} [opts]
 */
export async function readBinary(absPath, opts = {}) {
	const max = opts.maxBytes ?? MAX_BYTES;
	const st = await stat(absPath);
	if (!st.isFile()) throw new Error(`not a regular file: ${absPath}`);
	if (st.size > max) throw new Error(`file too large (${st.size} bytes; max ${max})`);
	const buf = await readFile(absPath);
	return { buf, size: st.size, mtimeMs: st.mtimeMs };
}
