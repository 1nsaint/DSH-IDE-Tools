import { createRequire } from "node:module";
import { extOf, kindOfPath, MAX_EXTRACT_CHARS, MAX_OCR_PAGES } from "./kinds.js";
import { ocrBuffer } from "./ocr.js";

const require = createRequire(import.meta.url);

function clip(text, max = MAX_EXTRACT_CHARS) {
	const s = String(text || "");
	if (s.length <= max) return { text: s, truncated: false };
	return {
		text: `${s.slice(0, max)}\n\n… [truncated ${s.length - max} more characters]`,
		truncated: true,
	};
}

function parsePageRange(spec, pageCount) {
	if (spec == null || spec === "") {
		return Array.from({ length: pageCount }, (_, i) => i + 1);
	}
	const out = new Set();
	for (const part of String(spec).split(",")) {
		const p = part.trim();
		if (!p) continue;
		const m = /^(\d+)\s*-\s*(\d+)$/.exec(p);
		if (m) {
			let a = Number(m[1]);
			let b = Number(m[2]);
			if (a > b) [a, b] = [b, a];
			for (let i = a; i <= b; i++) if (i >= 1 && i <= pageCount) out.add(i);
			continue;
		}
		const n = Number(p);
		if (Number.isInteger(n) && n >= 1 && n <= pageCount) out.add(n);
	}
	return [...out].sort((a, b) => a - b);
}

async function loadPdfJs() {
	const mod = await import("pdfjs-dist/legacy/build/pdf.mjs");
	return mod;
}

/**
 * @param {Buffer} buf
 * @param {{ pages?: string, ocr?: boolean, lang?: string }} opts
 */
export async function extractPdf(buf, opts = {}) {
	const pdfjs = await loadPdfJs();
	const data = new Uint8Array(buf);
	const doc = await pdfjs.getDocument({
		data,
		useSystemFonts: true,
		disableWorker: true,
		verbosity: 0,
	}).promise;
	const pageCount = doc.numPages;
	const pages = parsePageRange(opts.pages, pageCount);
	const parts = [];
	let textChars = 0;

	for (const pageNum of pages) {
		const page = await doc.getPage(pageNum);
		const content = await page.getTextContent();
		const line = (content.items || [])
			.map((it) => (typeof it?.str === "string" ? it.str : ""))
			.join(" ")
			.replace(/[ \t]+/g, " ")
			.trim();
		parts.push(`## Page ${pageNum}\n\n${line || "_(no extractable text on this page)_"}`);
		textChars += line.length;
	}

	const avg = pages.length ? textChars / pages.length : 0;
	// Very short pages (a few glyphs) are normal for title slides; treat near-empty as scan.
	const likelyScanned = pages.length > 0 && avg < 8;
	let ocrNote = null;
	let ocrText = "";

	if (opts.ocr && likelyScanned) {
		const ocrPages = pages.slice(0, MAX_OCR_PAGES);
		const images = await extractPdfImages(doc, ocrPages, pdfjs);
		if (images.length === 0) {
			ocrNote = "Page text is sparse (likely scan) but no embedded images were found to OCR. Export pages as PNG and use ocr_image.";
		} else {
			const chunks = [];
			for (const img of images.slice(0, MAX_OCR_PAGES)) {
				try {
					const r = await ocrBuffer(img.buf, { lang: opts.lang });
					chunks.push(`## OCR page ${img.page}\n\n${r.text}`);
				} catch (e) {
					chunks.push(`## OCR page ${img.page}\n\n_(OCR failed: ${e instanceof Error ? e.message : e})_`);
				}
			}
			ocrText = chunks.join("\n\n");
			ocrNote = `Ran OCR on ${Math.min(images.length, MAX_OCR_PAGES)} embedded image(s).`;
		}
	} else if (likelyScanned) {
		ocrNote = "Little text extracted — PDF may be scanned. Re-call extract_document with ocr:true or use ocr_image on page exports.";
	}

	const body = parts.join("\n\n");
	const merged = ocrText ? `${body}\n\n---\n\n# OCR\n\n${ocrText}` : body;
	const clipped = clip(merged);
	return {
		format: "pdf",
		pageCount,
		pagesSelected: pages,
		likelyScanned,
		ocrNote,
		...clipped,
	};
}

/**
 * Pull embedded image XObjects from selected pages (common for scanned PDFs).
 */
async function extractPdfImages(doc, pageNums, pdfjs) {
	const out = [];
	for (const pageNum of pageNums) {
		const page = await doc.getPage(pageNum);
		const ops = await page.getOperatorList();
		const fns = pdfjs.OPS || {};
		const paintJpeg = fns.paintImageXObject ?? fns.paintJpegXObject;
		const names = new Set();
		if (paintJpeg != null) {
			for (let i = 0; i < ops.fnArray.length; i++) {
				if (ops.fnArray[i] === paintJpeg || ops.fnArray[i] === fns.paintImageXObject) {
					const args = ops.argsArray[i];
					const name = args?.[0];
					if (typeof name === "string") names.add(name);
				}
			}
		}
		for (const name of names) {
			try {
				page.objs.get(name, (img) => {
					/* sync callback style in some builds */
					void img;
				});
			} catch { /* ignore */ }
			try {
				const img = await new Promise((resolve, reject) => {
					try {
						page.objs.get(name, (v) => resolve(v));
					} catch (e) {
						reject(e);
					}
				});
				const raw = img?.data;
				if (raw && (raw instanceof Uint8Array || Buffer.isBuffer(raw))) {
					// Often RGB bitmap without headers — skip non-encoded blobs
					const buf = Buffer.from(raw);
					if (looksLikeEncodedImage(buf)) out.push({ page: pageNum, buf });
				}
				if (img?.bitmap) {
					/* browser-only */
				}
			} catch { /* ignore */ }
		}
		// Fallback: try common resource keys via getAnnotations / objs
		try {
			const objs = page.objs;
			if (objs?._objs) {
				for (const [key, val] of Object.entries(objs._objs)) {
					if (!String(key).startsWith("img_")) continue;
					const data = val?.data;
					if (data && looksLikeEncodedImage(Buffer.from(data))) {
						out.push({ page: pageNum, buf: Buffer.from(data) });
					}
				}
			}
		} catch { /* ignore */ }
	}
	return out;
}

function looksLikeEncodedImage(buf) {
	if (!buf || buf.length < 4) return false;
	// JPEG
	if (buf[0] === 0xff && buf[1] === 0xd8) return true;
	// PNG
	if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
	// GIF
	if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return true;
	// WebP
	if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return true;
	return false;
}

/**
 * @param {Buffer} buf
 * @param {{ sheet?: string }} opts
 */
export async function extractSheet(buf, opts = {}) {
	const XLSX = require("xlsx");
	const wb = XLSX.read(buf, { type: "buffer", cellDates: true });
	const names = wb.SheetNames || [];
	if (!names.length) return { format: "sheet", sheets: [], text: "", truncated: false };

	let target = names;
	if (opts.sheet) {
		const want = String(opts.sheet);
		if (!names.includes(want)) {
			throw new Error(`sheet "${want}" not found; available: ${names.join(", ")}`);
		}
		target = [want];
	}

	const parts = [];
	for (const name of target) {
		const sheet = wb.Sheets[name];
		const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
		const md = csvToMarkdownTable(csv);
		parts.push(`## Sheet: ${name}\n\n${md || "_(empty)_"}`);
	}
	const clipped = clip(parts.join("\n\n"));
	return { format: "sheet", sheets: names, sheetsSelected: target, ...clipped };
}

function csvToMarkdownTable(csv) {
	const lines = String(csv || "").split(/\r?\n/).filter((l) => l.length);
	if (!lines.length) return "";
	const rows = lines.map((l) => l.split(",").map((c) => c.replace(/^"|"$/g, "").replace(/\|/g, "\\|")));
	const header = rows[0];
	const sep = header.map(() => "---");
	const body = rows.slice(1);
	return [
		`| ${header.join(" | ")} |`,
		`| ${sep.join(" | ")} |`,
		...body.slice(0, 500).map((r) => `| ${r.join(" | ")} |`),
		body.length > 500 ? `\n_(${body.length - 500} more rows truncated)_` : "",
	].filter(Boolean).join("\n");
}

/**
 * @param {Buffer} buf
 */
export async function extractDocx(buf) {
	const mammoth = await import("mammoth");
	const result = await mammoth.convertToMarkdown({ buffer: buf });
	const clipped = clip(result.value || "");
	return {
		format: "docx",
		warnings: (result.messages || []).map((m) => m.message).slice(0, 20),
		...clipped,
	};
}

/**
 * Lightweight ODT: unzip content.xml and strip tags.
 * @param {Buffer} buf
 */
export async function extractOdt(buf) {
	const JSZip = (await import("jszip")).default;
	const zip = await JSZip.loadAsync(buf);
	const entry = zip.file("content.xml");
	if (!entry) throw new Error("ODT missing content.xml");
	const xml = await entry.async("string");
	const text = xml
		.replace(/<text:p[^>]*>/g, "\n")
		.replace(/<text:h[^>]*>/g, "\n# ")
		.replace(/<[^>]+>/g, "")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&")
		.replace(/&quot;/g, '"')
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return { format: "odt", ...clip(text) };
}

/**
 * @param {Buffer} buf
 */
export async function extractPptx(buf) {
	const JSZip = (await import("jszip")).default;
	const zip = await JSZip.loadAsync(buf);
	const slideFiles = Object.keys(zip.files)
		.filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
		.sort((a, b) => {
			const na = Number(/slide(\d+)/i.exec(a)?.[1] || 0);
			const nb = Number(/slide(\d+)/i.exec(b)?.[1] || 0);
			return na - nb;
		});
	const parts = [];
	for (const name of slideFiles) {
		const xml = await zip.files[name].async("string");
		const texts = [...xml.matchAll(/<a:t[^>]*>([^<]*)<\/a:t>/g)].map((m) => m[1]);
		const n = Number(/slide(\d+)/i.exec(name)?.[1] || parts.length + 1);
		parts.push(`## Slide ${n}\n\n${texts.join(" ").replace(/\s+/g, " ").trim() || "_(no text)_"}`);
	}
	const clipped = clip(parts.join("\n\n"));
	return { format: "pptx", slideCount: slideFiles.length, ...clipped };
}

/**
 * @param {Buffer} buf
 * @param {string} filePath
 * @param {{ pages?: string, sheet?: string, ocr?: boolean, lang?: string, offset?: number, limit?: number }} opts
 */
export async function extractDocument(buf, filePath, opts = {}) {
	const kind = kindOfPath(filePath);
	const e = extOf(filePath);
	let result;
	switch (kind) {
		case "pdf":
			result = await extractPdf(buf, opts);
			break;
		case "sheet":
			if (e === "csv" || e === "tsv") {
				const text = buf.toString("utf8");
				const delim = e === "tsv" ? "\t" : ",";
				const md = csvToMarkdownTable(text.split(/\r?\n/).map((l) => l.split(delim).map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\n"));
				result = { format: e, sheets: ["csv"], ...clip(md) };
			} else {
				result = await extractSheet(buf, opts);
			}
			break;
		case "docx":
			result = await extractDocx(buf);
			break;
		case "odt":
			result = await extractOdt(buf);
			break;
		case "pptx":
			result = await extractPptx(buf);
			break;
		case "image":
			if (opts.ocr !== false) {
				const ocr = await ocrBuffer(buf, { lang: opts.lang });
				result = { format: "image", ocr: true, ...clip(ocr.text) };
			} else {
				result = { format: "image", text: "(image file — pass ocr:true or use ocr_image)", truncated: false };
			}
			break;
		default:
			throw new Error(`unsupported document type for extract_document: .${e || "unknown"}`);
	}

	if (opts.offset || opts.limit) {
		const lines = String(result.text || "").split("\n");
		const offset = Math.max(1, Number(opts.offset) || 1);
		const limit = Math.max(1, Number(opts.limit) || lines.length);
		const slice = lines.slice(offset - 1, offset - 1 + limit);
		result = {
			...result,
			text: slice.join("\n"),
			lineOffset: offset,
			lineCount: lines.length,
			truncated: result.truncated || offset - 1 + limit < lines.length,
		};
	}
	return { path: filePath, ...result };
}
