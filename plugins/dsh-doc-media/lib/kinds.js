/** Shared extension → kind map (host + client keep in sync). */

export const MAX_BYTES = 32 * 1024 * 1024;
export const MAX_OCR_PAGES = 5;
export const MAX_EXTRACT_CHARS = 120_000;

export const OPEN_EVENT = "dsh-open-media-file";
export const TAB_LABEL = "Media";

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "tif", "tiff"]);
const VIDEO = new Set(["mp4", "webm", "ogg", "ogv", "mov", "m4v"]);
const SHEET = new Set(["xlsx", "xls", "xlsm", "csv", "tsv", "ods"]);
const DOC = new Set(["docx"]);
const ODT = new Set(["odt"]);
const PDF = new Set(["pdf"]);
const SLIDE = new Set(["pptx"]);
const MODEL3D = new Set(["glb", "gltf", "obj"]);

export function extOf(filePath) {
	const base = String(filePath || "").split(/[\\/]/).pop() || "";
	const i = base.lastIndexOf(".");
	return i >= 0 ? base.slice(i + 1).toLowerCase() : "";
}

export function kindOfPath(filePath) {
	const e = extOf(filePath);
	if (PDF.has(e)) return "pdf";
	if (SHEET.has(e)) return "sheet";
	if (DOC.has(e)) return "docx";
	if (ODT.has(e)) return "odt";
	if (SLIDE.has(e)) return "pptx";
	if (IMAGE.has(e)) return "image";
	if (VIDEO.has(e)) return "video";
	if (MODEL3D.has(e)) return "model3d";
	return null;
}

/** Extensions that should open in Media instead of Code. */
export function isMediaExt(filePath) {
	return kindOfPath(filePath) !== null;
}

export function mimeForExt(ext) {
	const e = String(ext || "").toLowerCase();
	const map = {
		pdf: "application/pdf",
		png: "image/png",
		jpg: "image/jpeg",
		jpeg: "image/jpeg",
		gif: "image/gif",
		webp: "image/webp",
		svg: "image/svg+xml",
		bmp: "image/bmp",
		tif: "image/tiff",
		tiff: "image/tiff",
		mp4: "video/mp4",
		webm: "video/webm",
		ogg: "video/ogg",
		ogv: "video/ogg",
		mov: "video/quicktime",
		m4v: "video/mp4",
		glb: "model/gltf-binary",
		gltf: "model/gltf+json",
		obj: "text/plain",
		xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		xls: "application/vnd.ms-excel",
		csv: "text/csv",
		docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	};
	return map[e] || "application/octet-stream";
}
