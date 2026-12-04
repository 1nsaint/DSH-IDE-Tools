/**
 * dsh-doc-media — extract/OCR tools + Media tab RPC.
 */
import { registerRpcChannel } from "dsh-ide-shared/register-rpc-channel.js";
import { extOf, kindOfPath, isMediaExt, MAX_BYTES, MAX_OCR_PAGES } from "./kinds.js";
import { resolveFilePath, readBinary } from "./paths.js";
import { extractDocument } from "./extract.js";
import { ocrBuffer, disposeOcr } from "./ocr.js";

export const name = "dsh-doc-media";
export const inject = ["connection", "webServer", "tools", "agents"];

const PLUGIN = "dsh-doc-media";
const RPC_CHANNEL = "/doc-media";

/** @type {{ path: string, at: number }[]} */
const pendingOpens = [];

let defineTool;
try {
	const mod = await import("../../dsh-cron/node_modules/@deepseek-ai/dsh-tools/lib/index.js");
	defineTool = mod.defineTool;
} catch {
	try {
		const mod = await import("/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js");
		defineTool = mod.defineTool;
	} catch (err) {
		console.warn(`[${PLUGIN}] could not import defineTool:`, err);
	}
}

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

function queueOpen(filePath) {
	const path = String(filePath || "").trim();
	if (!path) throw new Error("path required");
	pendingOpens.push({ path, at: Date.now() });
	while (pendingOpens.length > 20) pendingOpens.shift();
	return { queued: true, path, kind: kindOfPath(path) };
}

/**
 * @param {import('@deepseek-ai/cordis').Context} scope
 */
function registerTools(scope) {
	const tools = scope.tools || scope.get?.("tools");
	if (!tools?.register || !defineTool) return;

	const register = (toolDef) => {
		try {
			return tools.register(defineTool(toolDef));
		} catch (e) {
			console.warn(`[${PLUGIN}] register tool failed:`, toolDef.name, e);
		}
	};

	register({
		name: "extract_document",
		description:
			"Extract readable text/Markdown from PDF, DOCX, XLSX/XLS/CSV/ODS, PPTX, or image files. Prefer this over bash, strings, font/CMap reverse-engineering, or dumping binary. Use pages (e.g. \"1-3,5\") for PDFs, sheet for spreadsheet name, ocr:true when a PDF looks scanned. Cap: text truncated for context size.",
		parameters: {
			path: { type: "string", required: true, description: "Workspace-relative or absolute file path" },
			pages: { type: "string", description: "PDF page range, e.g. 1-5 or 1,3,8" },
			sheet: { type: "string", description: "Spreadsheet sheet name (default: all)" },
			ocr: { type: "boolean", description: "If PDF text is sparse, also OCR embedded images (max pages capped)" },
			lang: { type: "string", description: "OCR language code (default eng)" },
			offset: { type: "number", description: "1-based line offset into extracted text" },
			limit: { type: "number", description: "Max lines to return after offset" },
		},
		output: {
			schema: { type: "json" },
			render: (_args, val) => [{ type: "text", text: typeof val?.text === "string" ? val.text : JSON.stringify(val, null, 2) }],
		},
		execute: async (args, exec) => {
			const abs = resolveFilePath(scope, args.path, exec);
			const { buf, size } = await readBinary(abs);
			const result = await extractDocument(buf, abs, {
				pages: args.pages,
				sheet: args.sheet,
				ocr: Boolean(args.ocr),
				lang: args.lang,
				offset: args.offset,
				limit: args.limit,
			});
			return { ...result, size, absPath: abs };
		},
	});

	register({
		name: "ocr_image",
		description:
			"OCR text from an image file (png/jpg/webp/gif/tiff) or raw image bytes. Use for scans, screenshots, and photos of text. Prefer extract_document for multi-page PDFs with a text layer. Language default eng.",
		parameters: {
			path: { type: "string", description: "Image file path (required unless base64 is set)" },
			base64: { type: "string", description: "Raw image bytes as base64 (optional alternative to path)" },
			lang: { type: "string", description: "Tesseract language, default eng" },
		},
		output: {
			schema: { type: "json" },
			render: (_args, val) => [{ type: "text", text: typeof val?.text === "string" ? val.text : JSON.stringify(val, null, 2) }],
		},
		execute: async (args, exec) => {
			let buf;
			let source = "path";
			if (args.base64) {
				buf = Buffer.from(String(args.base64), "base64");
				source = "base64";
				if (buf.length > MAX_BYTES) throw new Error(`image too large (${buf.length}; max ${MAX_BYTES})`);
			} else {
				const abs = resolveFilePath(scope, args.path, exec);
				({ buf } = await readBinary(abs));
				source = abs;
			}
			const ocr = await ocrBuffer(buf, { lang: args.lang });
			return { ...ocr, source, maxOcrPagesHint: MAX_OCR_PAGES };
		},
	});

	register({
		name: "open_media",
		description:
			"Open a PDF, Office doc, image, video, or 3D model in the Harness Media tab for the user. Use instead of opening binary files in the Code tab.",
		parameters: {
			path: { type: "string", required: true, description: "File path to open in Media" },
		},
		output: {
			schema: { type: "json" },
			render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
		},
		execute: async (args, exec) => {
			const abs = resolveFilePath(scope, args.path, exec);
			const kind = kindOfPath(abs);
			if (!kind) throw new Error(`unsupported media type: ${extOf(abs) || "unknown"}`);
			return queueOpen(abs);
		},
	});
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
function registerRpc(ctx) {
	return registerRpcChannel(ctx, RPC_CHANNEL, async (endpoint, payload) => {
		try {
			switch (endpoint) {
				case "meta": {
					const path = String(payload?.path || "").trim();
					if (!path) throw new Error("path required");
					return ok({
						path,
						ext: extOf(path),
						kind: kindOfPath(path),
						isMedia: isMediaExt(path),
						maxBytes: MAX_BYTES,
					});
				}
				case "extract": {
					const abs = resolveFilePath(ctx, payload?.path);
					const { buf, size } = await readBinary(abs);
					const result = await extractDocument(buf, abs, {
						pages: payload?.pages,
						sheet: payload?.sheet,
						ocr: Boolean(payload?.ocr),
						lang: payload?.lang,
						offset: payload?.offset,
						limit: payload?.limit,
					});
					return ok({ ...result, size, absPath: abs });
				}
				case "ocr": {
					let buf;
					let source;
					if (payload?.base64) {
						buf = Buffer.from(String(payload.base64), "base64");
						if (buf.length > MAX_BYTES) throw new Error(`image too large (${buf.length})`);
						source = "base64";
					} else {
						const abs = resolveFilePath(ctx, payload?.path);
						({ buf } = await readBinary(abs));
						source = abs;
					}
					const ocr = await ocrBuffer(buf, { lang: payload?.lang });
					return ok({ ...ocr, source });
				}
				case "open": {
					const path = String(payload?.path || "").trim();
					if (!path) throw new Error("path required");
					return ok(queueOpen(path));
				}
				case "takePending": {
					const item = pendingOpens.shift() || null;
					return ok({ pending: item });
				}
				case "previewDocx": {
					const abs = resolveFilePath(ctx, payload?.path);
					const { buf } = await readBinary(abs);
					const mammoth = await import("mammoth");
					const result = await mammoth.convertToHtml({ buffer: buf });
					return ok({
						path: abs,
						html: result.value || "",
						warnings: (result.messages || []).map((m) => m.message).slice(0, 20),
					});
				}
				default:
					return transportError(new Error(`unknown endpoint: ${endpoint}`));
			}
		} catch (error) {
			return transportError(error);
		}
	});
}

export function apply(ctx) {
	ctx.inject(["tools", "agents"], (toolsScope) => {
		toolsScope.effect(() => registerTools(toolsScope), `${PLUGIN}: tools`);
	});
	ctx.inject(["connection", "webServer", "agents"], (connScope) => {
		connScope.effect(() => {
			registerRpc(connScope);
			return () => {
				disposeOcr().catch(() => {});
			};
		}, `${PLUGIN}: rpc`);
	});
}
