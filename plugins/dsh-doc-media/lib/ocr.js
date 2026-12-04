import { createWorker } from "tesseract.js";
import { MAX_EXTRACT_CHARS } from "./kinds.js";

/** @type {import('tesseract.js').Worker | null} */
let worker = null;
/** @type {string | null} */
let workerLang = null;
/** @type {Promise<import('tesseract.js').Worker> | null} */
let starting = null;

async function getWorker(lang = "eng") {
	const want = String(lang || "eng");
	if (worker && workerLang === want) return worker;
	if (starting) {
		await starting;
		if (worker && workerLang === want) return worker;
	}
	starting = (async () => {
		if (worker) {
			try { await worker.terminate(); } catch { /* ignore */ }
			worker = null;
			workerLang = null;
		}
		const w = await createWorker(want, 1, {
			logger: () => {},
		});
		worker = w;
		workerLang = want;
		return w;
	})();
	try {
		return await starting;
	} finally {
		starting = null;
	}
}

function looksLikeImage(buf) {
	const b = Buffer.from(buf);
	if (b.length < 8) return false;
	if (b[0] === 0xff && b[1] === 0xd8) return true; // jpeg
	if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true; // png
	if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return true; // gif
	if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) return true; // webp/riff
	if ((b[0] === 0x49 && b[1] === 0x49) || (b[0] === 0x4d && b[1] === 0x4d)) return true; // tiff
	if (b[0] === 0x42 && b[1] === 0x4d) return true; // bmp
	return false;
}

/**
 * @param {Buffer|Uint8Array} buf
 * @param {{ lang?: string }} [opts]
 */
export async function ocrBuffer(buf, opts = {}) {
	const raw = Buffer.from(buf);
	if (!looksLikeImage(raw)) {
		throw new Error("OCR input is not a recognized image format (png/jpeg/gif/webp/tiff/bmp)");
	}
	const lang = opts.lang || "eng";
	const w = await getWorker(lang);
	let data;
	try {
		({ data } = await w.recognize(raw));
	} catch (err) {
		// Corrupt images can abort the wasm worker — recycle it for the next call.
		try { await disposeOcr(); } catch { /* ignore */ }
		throw new Error(`OCR failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	let text = String(data?.text || "").trim();
	let truncated = false;
	if (text.length > MAX_EXTRACT_CHARS) {
		text = `${text.slice(0, MAX_EXTRACT_CHARS)}\n\n… [truncated]`;
		truncated = true;
	}
	return {
		text,
		truncated,
		confidence: typeof data?.confidence === "number" ? data.confidence : null,
		lang,
	};
}

export async function disposeOcr() {
	if (worker) {
		try { await worker.terminate(); } catch { /* ignore */ }
		worker = null;
		workerLang = null;
	}
}
