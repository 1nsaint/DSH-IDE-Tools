// Media tab: PDF / sheets / docx / image / video / 3D + open-event routing.
window.__ModuleLoader__.load({
	id: "dsh-doc-media",
	factory: (require) => {
		const React = require("react");
		const PLUGIN = "dsh-doc-media";
		const RPC = "/doc-media";
		const OPEN_EVENT = "dsh-open-media-file";
		const TAB_LABEL = "Media";
		const MAX_BYTES = 32 * 1024 * 1024;

		const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "tif", "tiff"]);
		const VIDEO = new Set(["mp4", "webm", "ogg", "ogv", "mov", "m4v"]);
		const SHEET = new Set(["xlsx", "xls", "xlsm", "csv", "tsv", "ods"]);
		const DOC = new Set(["docx"]);
		const ODT = new Set(["odt"]);
		const PDF = new Set(["pdf"]);
		const SLIDE = new Set(["pptx"]);
		const MODEL3D = new Set(["glb", "gltf", "obj"]);

		const pending = { path: null, listeners: new Set() };

		function extOf(filePath) {
			const base = String(filePath || "").split(/[\\/]/).pop() || "";
			const i = base.lastIndexOf(".");
			return i >= 0 ? base.slice(i + 1).toLowerCase() : "";
		}

		function kindOfPath(filePath) {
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

		function isMediaPath(filePath) {
			return kindOfPath(filePath) !== null;
		}

		function mimeForExt(ext) {
			const map = {
				pdf: "application/pdf",
				png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
				webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp",
				mp4: "video/mp4", webm: "video/webm", ogg: "video/ogg", ogv: "video/ogg",
				mov: "video/quicktime", m4v: "video/mp4",
				glb: "model/gltf-binary", gltf: "model/gltf+json", obj: "text/plain",
			};
			return map[String(ext || "").toLowerCase()] || "application/octet-stream";
		}

		function basenameOf(p) {
			const s = String(p || "");
			const i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
			return i >= 0 ? s.slice(i + 1) : s;
		}

		function setPendingPath(path) {
			if (typeof path !== "string" || !path) return;
			pending.path = path;
			pending.listeners.forEach((fn) => fn(path));
		}

		function switchToMediaTab() {
			const tabs = document.querySelectorAll('[role="tab"]');
			for (const tab of tabs) {
				if ((tab.textContent || "").trim() === TAB_LABEL) {
					tab.click();
					return;
				}
			}
		}

		function openMediaFile(path) {
			if (!isMediaPath(path)) return false;
			setPendingPath(path);
			window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { path } }));
			switchToMediaTab();
			return true;
		}

		const looksLikePath = (s) => /^[A-Za-z]:[\\/]/.test(s) || /^\\\\/.test(s) || /^\/[^/]/.test(s);

		async function callRemote(method, args) {
			const endpoint = method.slice(5);
			const rpcId = typeof crypto !== "undefined" && crypto.randomUUID
				? crypto.randomUUID()
				: "id-" + Math.random().toString(36).slice(2);
			const res = await fetch("/api/files/" + endpoint, {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					type: "client-request",
					rpcId,
					method: "files/" + endpoint,
					payload: { args: { args } },
				}),
			});
			if (!res.ok) throw new Error("files transport failure: HTTP " + res.status);
			const full = await res.json();
			if (full.rpcId !== rpcId) throw new Error("files transport failure: rpcId mismatch");
			const result = full.result;
			if (!result || result.ok !== true) {
				throw new Error(result?.error?.message || result?.message || "remote " + method + " failed");
			}
			return result.value;
		}

		async function callRpc(connection, endpoint, payload) {
			if (!connection) throw new Error("no connection");
			const result = await connection.rpc.call(RPC, endpoint, payload ?? {});
			if (!result.ok) throw new Error(result.error?.message || `${endpoint} failed`);
			return result.value;
		}

		function b64ToUint8(b64) {
			const bin = atob(b64);
			const out = new Uint8Array(bin.length);
			for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
			return out;
		}

		async function downloadBytes(path, sessionId) {
			const res = await callRemote("file.download", {
				path,
				sessionId: sessionId || undefined,
				maxBytes: MAX_BYTES,
			});
			if (!res?.base64) throw new Error("download returned no data");
			if (typeof res.size === "number" && res.size > MAX_BYTES) {
				throw new Error(`file too large (${res.size} bytes; max ${MAX_BYTES})`);
			}
			return {
				bytes: b64ToUint8(res.base64),
				name: res.name || basenameOf(path),
				size: res.size || 0,
				base64: res.base64,
			};
		}

		function loadScript(src, globalCheck) {
			return new Promise((resolve, reject) => {
				if (globalCheck && globalCheck()) return resolve();
				const existing = document.querySelector(`script[data-dsh-doc="${src}"]`);
				if (existing) {
					existing.addEventListener("load", () => resolve());
					existing.addEventListener("error", () => reject(new Error("failed " + src)));
					return;
				}
				const s = document.createElement("script");
				s.src = src;
				s.async = true;
				s.dataset.dshDoc = src;
				s.onload = () => resolve();
				s.onerror = () => reject(new Error("failed to load " + src));
				document.head.appendChild(s);
			});
		}

		async function ensurePdfJs() {
			if (window.pdfjsLib) return window.pdfjsLib;
			await loadScript("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs", () => false).catch(() => null);
			// module script may not set global — use import via dynamic script type=module bridge
			if (!window.pdfjsLib) {
				await new Promise((resolve, reject) => {
					const id = "dsh-pdfjs-bridge";
					if (document.getElementById(id)) {
						const t = setInterval(() => {
							if (window.pdfjsLib) { clearInterval(t); resolve(); }
						}, 50);
						setTimeout(() => { clearInterval(t); reject(new Error("pdfjs timeout")); }, 15000);
						return;
					}
					const s = document.createElement("script");
					s.id = id;
					s.type = "module";
					s.textContent = `
						import * as pdfjs from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
						pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";
						window.pdfjsLib = pdfjs;
					`;
					s.onerror = () => reject(new Error("pdfjs module failed"));
					document.head.appendChild(s);
					const t = setInterval(() => {
						if (window.pdfjsLib) { clearInterval(t); resolve(); }
					}, 50);
					setTimeout(() => { clearInterval(t); reject(new Error("pdfjs timeout")); }, 15000);
				});
			}
			return window.pdfjsLib;
		}

		async function ensureXlsx() {
			if (window.XLSX) return window.XLSX;
			await loadScript("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js", () => window.XLSX);
			if (!window.XLSX) throw new Error("SheetJS failed to load");
			return window.XLSX;
		}

		async function ensureThree() {
			if (window.THREE) return window.THREE;
			await loadScript("https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.min.js", () => window.THREE);
			if (!window.THREE) throw new Error("three.js failed to load");
			await new Promise((resolve, reject) => {
				if (window.THREE.OrbitControls || window.OrbitControls) return resolve();
				const s = document.createElement("script");
				s.type = "module";
				s.textContent = `
					import { OrbitControls } from "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/controls/OrbitControls.js";
					import { GLTFLoader } from "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/GLTFLoader.js";
					import { OBJLoader } from "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/OBJLoader.js";
					window.__dshThreeExtras = { OrbitControls, GLTFLoader, OBJLoader };
				`;
				document.head.appendChild(s);
				const t = setInterval(() => {
					if (window.__dshThreeExtras) { clearInterval(t); resolve(); }
				}, 50);
				setTimeout(() => { clearInterval(t); reject(new Error("three extras timeout")); }, 15000);
			});
			return window.THREE;
		}

		const css = `
[class*="_scrollBody"]:has(.ddm_root){overflow:hidden!important;display:flex;flex-direction:column;min-height:0}
[class*="_scrollBody"]:has(.ddm_root)>[class*="_viewArea"],
[class*="_viewArea"]:has(.ddm_root){flex:1 1 0!important;min-height:0!important;overflow:hidden!important;position:relative!important;height:auto!important}
[class*="_viewArea"]:has(.ddm_root)>div{height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.ddm_root{display:flex;flex-direction:column;flex:1 1 0;height:100%;min-height:0;overflow:hidden;background:var(--dsw-alias-bg-base)}
.ddm_bar{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l2);flex-wrap:wrap;flex-shrink:0}
.ddm_path{flex:1;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--ds-font-family-code)}
.ddm_btn{height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer}
.ddm_btn:disabled{opacity:.5;cursor:not-allowed}
.ddm_body{flex:1 1 0;min-height:0;overflow:auto;padding:12px 14px;position:relative}
.ddm_err{color:var(--dsw-alias-state-error-primary);padding:8px 14px;font-size:12px;flex-shrink:0;white-space:pre-wrap}
.ddm_empty{color:var(--dsw-alias-label-tertiary);padding:32px;font-size:13px;text-align:center}
.ddm_canvasWrap{display:flex;flex-direction:column;align-items:center;gap:12px}
.ddm_canvasWrap canvas{max-width:100%;height:auto;box-shadow:0 1px 4px rgba(0,0,0,.12)}
.ddm_nav{display:flex;align-items:center;gap:8px;justify-content:center}
.ddm_sheetTabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}
.ddm_sheetTabs button{height:28px;padding:0 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer}
.ddm_sheetTabs button.active{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.ddm_tableWrap{overflow:auto;max-height:100%;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}
.ddm_table{border-collapse:collapse;font-size:12px;font-family:var(--ds-font-family-code);width:max-content;min-width:100%}
.ddm_table th,.ddm_table td{border:1px solid var(--dsw-alias-border-l2);padding:4px 8px;white-space:nowrap;max-width:280px;overflow:hidden;text-overflow:ellipsis}
.ddm_table th{background:var(--dsw-alias-bg-layer-2);position:sticky;top:0;z-index:1}
.ddm_html{font-size:14px;line-height:1.5;color:var(--dsw-alias-label-primary);max-width:900px}
.ddm_html img{max-width:100%}
.ddm_img{max-width:100%;max-height:calc(100vh - 180px);object-fit:contain;display:block;margin:0 auto}
.ddm_video{max-width:100%;max-height:calc(100vh - 180px);display:block;margin:0 auto}
.ddm_3d{width:100%;height:min(70vh,640px);background:#111;border-radius:8px}
.ddm_pre{white-space:pre-wrap;font-family:var(--ds-font-family-code);font-size:12px;line-height:1.45}
`;

		function ensureStyles() {
			if (typeof document === "undefined") return;
			let t = document.getElementById("dsh-doc-media-css");
			if (!t) {
				t = document.createElement("style");
				t.id = "dsh-doc-media-css";
				document.head.appendChild(t);
			}
			t.textContent = css;
		}

		function PdfViewer({ bytes }) {
			const canvasRef = React.useRef(null);
			const [page, setPage] = React.useState(1);
			const [pageCount, setPageCount] = React.useState(0);
			const [error, setError] = React.useState("");
			const docRef = React.useRef(null);

			React.useEffect(() => {
				let alive = true;
				setError("");
				(async () => {
					try {
						const pdfjs = await ensurePdfJs();
						const doc = await pdfjs.getDocument({ data: bytes }).promise;
						if (!alive) return;
						docRef.current = doc;
						setPageCount(doc.numPages);
						setPage(1);
					} catch (e) {
						if (alive) setError(e?.message || String(e));
					}
				})();
				return () => { alive = false; };
			}, [bytes]);

			React.useEffect(() => {
				let alive = true;
				(async () => {
					const doc = docRef.current;
					const canvas = canvasRef.current;
					if (!doc || !canvas || page < 1) return;
					try {
						const p = await doc.getPage(page);
						const viewport = p.getViewport({ scale: 1.25 });
						const ctx = canvas.getContext("2d");
						canvas.height = viewport.height;
						canvas.width = viewport.width;
						await p.render({ canvasContext: ctx, viewport }).promise;
					} catch (e) {
						if (alive) setError(e?.message || String(e));
					}
				})();
				return () => { alive = false; };
			}, [page, pageCount, bytes]);

			if (error) return React.createElement("div", { className: "ddm_err" }, error);
			return React.createElement("div", { className: "ddm_canvasWrap" },
				React.createElement("div", { className: "ddm_nav" },
					React.createElement("button", {
						type: "button", className: "ddm_btn", disabled: page <= 1,
						onClick: () => setPage((p) => Math.max(1, p - 1)),
					}, "Prev"),
					React.createElement("span", { style: { fontSize: 12 } }, `${page} / ${pageCount || "…"}`),
					React.createElement("button", {
						type: "button", className: "ddm_btn", disabled: !pageCount || page >= pageCount,
						onClick: () => setPage((p) => Math.min(pageCount, p + 1)),
					}, "Next"),
				),
				React.createElement("canvas", { ref: canvasRef }),
			);
		}

		function SheetViewer({ bytes, ext }) {
			const [sheets, setSheets] = React.useState([]);
			const [active, setActive] = React.useState("");
			const [rows, setRows] = React.useState([]);
			const [error, setError] = React.useState("");

			React.useEffect(() => {
				let alive = true;
				(async () => {
					try {
						if (ext === "csv" || ext === "tsv") {
							const text = new TextDecoder().decode(bytes);
							const delim = ext === "tsv" ? "\t" : ",";
							const parsed = text.split(/\r?\n/).filter(Boolean).map((l) => l.split(delim));
							if (!alive) return;
							setSheets(["csv"]);
							setActive("csv");
							setRows(parsed.slice(0, 500));
							return;
						}
						const XLSX = await ensureXlsx();
						const wb = XLSX.read(bytes, { type: "array" });
						const names = wb.SheetNames || [];
						if (!alive) return;
						setSheets(names);
						const first = names[0] || "";
						setActive(first);
						if (first) {
							const aoa = XLSX.utils.sheet_to_json(wb.Sheets[first], { header: 1, defval: "" });
							setRows(aoa.slice(0, 500));
						}
						window.__dshSheetWb = wb;
					} catch (e) {
						if (alive) setError(e?.message || String(e));
					}
				})();
				return () => { alive = false; };
			}, [bytes, ext]);

			const onSheet = (name) => {
				setActive(name);
				try {
					const XLSX = window.XLSX;
					const wb = window.__dshSheetWb;
					if (!XLSX || !wb) return;
					const aoa = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: "" });
					setRows(aoa.slice(0, 500));
				} catch (e) {
					setError(e?.message || String(e));
				}
			};

			if (error) return React.createElement("div", { className: "ddm_err" }, error);
			return React.createElement(React.Fragment, null,
				sheets.length > 1 && React.createElement("div", { className: "ddm_sheetTabs" },
					sheets.map((n) => React.createElement("button", {
						key: n, type: "button", className: n === active ? "active" : "",
						onClick: () => onSheet(n),
					}, n)),
				),
				React.createElement("div", { className: "ddm_tableWrap" },
					React.createElement("table", { className: "ddm_table" },
						React.createElement("tbody", null,
							rows.map((r, i) => React.createElement("tr", { key: i },
								(Array.isArray(r) ? r : [r]).map((c, j) =>
									React.createElement(i === 0 ? "th" : "td", { key: j, title: String(c ?? "") }, String(c ?? "")),
								),
							)),
						),
					),
				),
			);
		}

		function DocxViewer({ connection, path }) {
			const [html, setHtml] = React.useState("");
			const [error, setError] = React.useState("");
			React.useEffect(() => {
				let alive = true;
				(async () => {
					try {
						const data = await callRpc(connection, "previewDocx", { path });
						if (!alive) return;
						setHtml(data.html || "");
					} catch (e) {
						if (alive) setError(e?.message || String(e));
					}
				})();
				return () => { alive = false; };
			}, [connection, path]);
			if (error) return React.createElement("div", { className: "ddm_err" }, error);
			return React.createElement("div", {
				className: "ddm_html",
				dangerouslySetInnerHTML: { __html: html || "<p><em>Empty document</em></p>" },
			});
		}

		function ImageViewer({ url, connection, path }) {
			const [ocrText, setOcrText] = React.useState("");
			const [busy, setBusy] = React.useState(false);
			const [err, setErr] = React.useState("");
			const onOcr = async () => {
				if (!connection || !path) return;
				setBusy(true);
				setErr("");
				try {
					const data = await callRpc(connection, "ocr", { path });
					setOcrText(data.text || "");
				} catch (e) {
					setErr(e?.message || String(e));
				} finally {
					setBusy(false);
				}
			};
			return React.createElement(React.Fragment, null,
				React.createElement("div", { style: { marginBottom: 8 } },
					React.createElement("button", {
						type: "button", className: "ddm_btn", disabled: busy || !connection,
						onClick: onOcr,
					}, busy ? "OCR…" : "OCR this"),
				),
				React.createElement("img", { className: "ddm_img", src: url, alt: basenameOf(path) }),
				err && React.createElement("div", { className: "ddm_err" }, err),
				ocrText && React.createElement("pre", { className: "ddm_pre", style: { marginTop: 12 } }, ocrText),
			);
		}

		function ModelViewer({ bytes, ext, url }) {
			const hostRef = React.useRef(null);
			const [error, setError] = React.useState("");
			React.useEffect(() => {
				let alive = true;
				let renderer, anim, controls, scene;
				(async () => {
					try {
						const THREE = await ensureThree();
						const extras = window.__dshThreeExtras;
						const el = hostRef.current;
						if (!el || !alive) return;
						scene = new THREE.Scene();
						scene.background = new THREE.Color(0x111111);
						const camera = new THREE.PerspectiveCamera(50, el.clientWidth / Math.max(1, el.clientHeight), 0.01, 2000);
						camera.position.set(2, 2, 2);
						renderer = new THREE.WebGLRenderer({ antialias: true });
						renderer.setSize(el.clientWidth, el.clientHeight);
						el.innerHTML = "";
						el.appendChild(renderer.domElement);
						controls = new extras.OrbitControls(camera, renderer.domElement);
						controls.enableDamping = true;
						scene.add(new THREE.AmbientLight(0xffffff, 0.7));
						const dir = new THREE.DirectionalLight(0xffffff, 0.8);
						dir.position.set(3, 5, 2);
						scene.add(dir);
						let root;
						if (ext === "obj") {
							const text = new TextDecoder().decode(bytes);
							root = new extras.OBJLoader().parse(text);
						} else {
							root = await new Promise((resolve, reject) => {
								new extras.GLTFLoader().load(url, (g) => resolve(g.scene), undefined, reject);
							});
						}
						scene.add(root);
						const box = new THREE.Box3().setFromObject(root);
						const size = box.getSize(new THREE.Vector3()).length() || 1;
						const center = box.getCenter(new THREE.Vector3());
						controls.target.copy(center);
						camera.position.copy(center).add(new THREE.Vector3(size, size, size).multiplyScalar(0.6));
						camera.near = size / 100;
						camera.far = size * 10;
						camera.updateProjectionMatrix();
						const tick = () => {
							if (!alive) return;
							anim = requestAnimationFrame(tick);
							controls.update();
							renderer.render(scene, camera);
						};
						tick();
					} catch (e) {
						if (alive) setError(e?.message || String(e));
					}
				})();
				return () => {
					alive = false;
					if (anim) cancelAnimationFrame(anim);
					try { renderer?.dispose?.(); } catch { /* ignore */ }
					if (hostRef.current) hostRef.current.innerHTML = "";
				};
			}, [bytes, ext, url]);
			if (error) return React.createElement("div", { className: "ddm_err" }, error);
			return React.createElement("div", { className: "ddm_3d", ref: hostRef });
		}

		function MediaView({ connection, sessionId }) {
			const [path, setPath] = React.useState(() => pending.path);
			const [loading, setLoading] = React.useState(false);
			const [error, setError] = React.useState("");
			const [payload, setPayload] = React.useState(null);
			const urlRef = React.useRef(null);

			React.useEffect(() => {
				ensureStyles();
				const onPending = (next) => setPath(next);
				pending.listeners.add(onPending);
				if (pending.path) setPath(pending.path);
				const onOpen = (event) => {
					const next = event?.detail?.path;
					if (typeof next === "string") {
						setPendingPath(next);
						setPath(next);
					}
				};
				window.addEventListener(OPEN_EVENT, onOpen);
				return () => {
					pending.listeners.delete(onPending);
					window.removeEventListener(OPEN_EVENT, onOpen);
				};
			}, []);

			React.useEffect(() => {
				if (!connection) return;
				let alive = true;
				const poll = async () => {
					try {
						const data = await callRpc(connection, "takePending", {});
						if (!alive) return;
						if (data?.pending?.path) {
							setPendingPath(data.pending.path);
							setPath(data.pending.path);
							switchToMediaTab();
						}
					} catch { /* ignore while booting */ }
				};
				poll();
				const id = setInterval(poll, 2000);
				return () => { alive = false; clearInterval(id); };
			}, [connection]);

			React.useEffect(() => {
				let alive = true;
				if (urlRef.current) {
					URL.revokeObjectURL(urlRef.current);
					urlRef.current = null;
				}
				setPayload(null);
				setError("");
				if (!path) return;
				const kind = kindOfPath(path);
				if (!kind) {
					setError("Unsupported media type");
					return;
				}
				setLoading(true);
				(async () => {
					try {
						if (kind === "docx" || kind === "pptx" || kind === "odt") {
							if (!alive) return;
							setPayload({ kind, path });
							setLoading(false);
							return;
						}
						const dl = await downloadBytes(path, sessionId);
						if (!alive) return;
						const mime = mimeForExt(extOf(path));
						const blob = new Blob([dl.bytes], { type: mime });
						const url = URL.createObjectURL(blob);
						urlRef.current = url;
						setPayload({
							kind,
							path,
							bytes: dl.bytes,
							url,
							ext: extOf(path),
							size: dl.size,
							base64: dl.base64,
						});
					} catch (e) {
						if (alive) setError(e?.message || String(e));
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					if (urlRef.current) {
						URL.revokeObjectURL(urlRef.current);
						urlRef.current = null;
					}
				};
			}, [path, sessionId]);

			let body;
			if (!path) {
				body = React.createElement("div", { className: "ddm_empty" },
					"Open a PDF, spreadsheet, Word doc, image, video, or 3D model from the sidebar — or ask the agent to use open_media / extract_document.",
				);
			} else if (loading) {
				body = React.createElement("div", { className: "ddm_empty" }, "Loading…");
			} else if (error) {
				body = React.createElement("div", { className: "ddm_err" }, error);
			} else if (payload?.kind === "pdf") {
				body = React.createElement(PdfViewer, { bytes: payload.bytes });
			} else if (payload?.kind === "sheet") {
				body = React.createElement(SheetViewer, { bytes: payload.bytes, ext: payload.ext });
			} else if (payload?.kind === "docx") {
				body = React.createElement(DocxViewer, { connection, path: payload.path });
			} else if (payload?.kind === "image") {
				body = React.createElement(ImageViewer, { url: payload.url, connection, path });
			} else if (payload?.kind === "video") {
				body = React.createElement("video", {
					className: "ddm_video", controls: true, src: payload.url,
				});
			} else if (payload?.kind === "model3d") {
				body = React.createElement(ModelViewer, { bytes: payload.bytes, ext: payload.ext, url: payload.url });
			} else if (payload?.kind === "pptx" || payload?.kind === "odt") {
				body = React.createElement("div", null,
					React.createElement("p", { style: { fontSize: 13, marginBottom: 8 } },
						payload.kind === "pptx"
							? "PPTX preview shows extracted slide text (not full slide fidelity)."
							: "ODT preview shows extracted text."),
					React.createElement(ExtractText, { connection, path }),
				);
			} else {
				body = React.createElement("div", { className: "ddm_empty" }, "Nothing to show");
			}

			return React.createElement("div", { className: "ddm_root" },
				React.createElement("div", { className: "ddm_bar" },
					React.createElement("div", { className: "ddm_path", title: path || "" },
						path ? path : "No file open"),
					path && React.createElement("button", {
						type: "button",
						className: "ddm_btn",
						onClick: () => {
							setPath(null);
							pending.path = null;
							setPayload(null);
						},
					}, "Close"),
				),
				React.createElement("div", { className: "ddm_body" }, body),
			);
		}

		function ExtractText({ connection, path }) {
			const [text, setText] = React.useState("");
			const [err, setErr] = React.useState("");
			React.useEffect(() => {
				let alive = true;
				(async () => {
					try {
						const data = await callRpc(connection, "extract", { path });
						if (alive) setText(data.text || "");
					} catch (e) {
						if (alive) setErr(e?.message || String(e));
					}
				})();
				return () => { alive = false; };
			}, [connection, path]);
			if (err) return React.createElement("div", { className: "ddm_err" }, err);
			return React.createElement("pre", { className: "ddm_pre" }, text || "…");
		}

		const inject = ["slots", "connection"];

		function ensureHeroRegistry() {
			window.__dshHeroToolRegistry = window.__dshHeroToolRegistry || {
				_map: new Map(),
				register(id, factory) {
					this._map.set(id, factory);
					return () => this._map.delete(id);
				},
				get(id) {
					return this._map.get(id);
				},
			};
		}

		function apply(ctx) {
			const connection = ctx.get("connection");

			ctx.effect(() => {
				const onOpen = (event) => {
					const next = event?.detail?.path;
					if (typeof next === "string") setPendingPath(next);
				};
				window.addEventListener(OPEN_EVENT, onOpen);
				return () => window.removeEventListener(OPEN_EVENT, onOpen);
			}, `${PLUGIN}: pending path`);

			ctx.effect(() => ctx.slots.inject("conversation.view", () => ctx.slots.register({
				name: "conversation.view",
				id: "doc-media",
				order: 12,
				label: () => TAB_LABEL,
				inject: (sessionId) => ({ connection, sessionId }),
			}, MediaView)), `${PLUGIN}: tab`);

			ctx.effect(() => {
				ensureHeroRegistry();
				return window.__dshHeroToolRegistry.register("doc-media", () =>
					React.createElement(MediaView, { connection, sessionId: null }));
			}, `${PLUGIN}: hero`);

			ctx.effect(() => {
				if (typeof document === "undefined" || !document.addEventListener) return;
				const onDocClick = (event) => {
					const target = event?.target;
					const btn = target?.closest?.("code button[title], [data-produced-files-row] button[title]");
					if (!btn) return;
					const title = btn.getAttribute?.("title");
					if (typeof title !== "string" || !looksLikePath(title)) return;
					if (!isMediaPath(title)) return;
					event.preventDefault();
					event.stopImmediatePropagation();
					openMediaFile(title);
				};
				document.addEventListener("click", onDocClick, true);
				return () => document.removeEventListener("click", onDocClick, true);
			}, `${PLUGIN}: chat file intercept`);

			// Expose for sidebar helper / other plugins
			window.__dshOpenMediaFile = openMediaFile;
			window.__dshIsMediaPath = isMediaPath;
		}

		return { apply, inject };
	},
});
