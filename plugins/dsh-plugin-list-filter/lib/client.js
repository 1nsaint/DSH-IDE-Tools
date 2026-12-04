// dsh-plugin-list-filter — filter + descriptions for Settings → Plugins → Plugin list,
// plus Settings → IDE Tools (suite update via host RPC / stock pluginManager).
window.__ModuleLoader__.load({
	id: "dsh-plugin-list-filter",
	factory: (require) => {
		const React = require("react");
		const PLUGIN = "dsh-plugin-list-filter";
		const RPC_CHANNEL = "/plugin-list-filter";
		const MODE_KEY = "dsh-plugin-list-filter.mode";
		const SUITE_SPEC = "https://github.com/1nsaint/DSH-IDE-Tools";

		const css = [
			".dplf_row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:0 2px}",
			".dplf_label{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;white-space:nowrap}",
			".dplf_group{display:inline-flex;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-layer-1)}",
			".dplf_btn{font:inherit;cursor:pointer;border:0;background:transparent;color:var(--dsw-alias-label-secondary);min-height:28px;padding:0 12px;font-size:12px;line-height:28px}",
			".dplf_btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
			".dplf_btn[data-active=true]{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font-weight:600}",
			".dplf_btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}",
			".dplf_detailsDesc{color:var(--dsw-alias-label-secondary);margin:0 0 10px;font-size:12px;line-height:18px}",
			".dplf_form{display:flex;flex-direction:column;gap:10px;max-width:640px}",
			".dplf_form .dplf_hint{font-size:12px;line-height:1.45;color:var(--dsw-alias-label-tertiary);margin:0}",
			".dplf_form .dplf_status{font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary);min-height:18px}",
			".dplf_form .dplf_status[data-tone=err]{color:var(--dsw-alias-state-error-primary)}",
			".dplf_form .dplf_status[data-tone=ok]{color:var(--dsw-alias-state-success-primary,#3d9a5f)}",
			".dplf_form .dplf_updateBtn{align-self:flex-start;height:32px;padding:0 12px;border-radius:8px;border:2px solid var(--dsw-alias-state-business-primary);cursor:pointer;background:transparent;color:var(--dsw-alias-state-business-primary);font:inherit;font-size:12px}",
			".dplf_form .dplf_updateBtn:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent)}",
			".dplf_form .dplf_updateBtn:disabled{opacity:.55;cursor:default}",
		].join("");

		function ensureStyles() {
			if (typeof document === "undefined") return;
			let tag = document.getElementById("dsh-plugin-list-filter-css");
			if (!tag) {
				tag = document.createElement("style");
				tag.id = "dsh-plugin-list-filter-css";
				document.head.appendChild(tag);
			}
			tag.textContent = css;
		}

		async function callRpc(connection, endpoint, payload) {
			const result = await connection.rpc.call(RPC_CHANNEL, endpoint, payload ?? {});
			if (!result.ok) throw new Error(result.error?.message || `${endpoint} failed`);
			return result.value;
		}

		function loadMode() {
			try {
				const v = localStorage.getItem(MODE_KEY);
				if (v === "preinstalled" || v === "custom" || v === "all") return v;
			} catch { /* ignore */ }
			return "all";
		}

		function saveMode(mode) {
			try { localStorage.setItem(MODE_KEY, mode); } catch { /* ignore */ }
		}

		function moduleShortName(moduleName) {
			return String(moduleName || "")
				.replace(/^@deepseek-ai\//, "")
				.replace(/^cordis:/, "")
				.replace(/^cordis-plugin-/, "")
				.replace(/^dsh-(?:host-|client-)?/, "");
		}

		function resolveDescription(entryId, moduleName, descriptions) {
			/** @type {string[]} */
			const keys = [];
			const id = String(entryId || "").trim();
			if (id) {
				keys.push(id);
				if (id.includes(":")) keys.push(id.slice(id.lastIndexOf(":") + 1));
			}
			if (moduleName) {
				keys.push(moduleName, moduleShortName(moduleName), moduleName.split("/").pop());
			}
			for (const key of keys) {
				const hit = descriptions[String(key || "").trim()];
				if (hit) return hit;
			}
			return "";
		}

		function cleanupButtonDescription(card) {
			card.removeAttribute("data-dplf-desc");
			const btn = card.querySelector(".qSYn7G_cardContent");
			if (!(btn instanceof HTMLElement)) return;
			btn.querySelector(".dplf_desc")?.remove();
			const wrap = btn.querySelector(".dplf_main");
			const title = btn.querySelector(".qSYn7G_cardTitle");
			if (wrap instanceof HTMLElement && title instanceof HTMLElement && title.parentElement === wrap) {
				wrap.replaceWith(title);
			}
		}

		function isCustomEntry(entryId, customIds) {
			const id = String(entryId || "").trim();
			if (!id) return false;
			if (customIds.has(id)) return true;
			if (id.startsWith("dsh-")) return true;
			for (const customId of customIds) {
				if (id.endsWith(`/${customId}`) || id.includes(customId)) return true;
			}
			return false;
		}

		function SuiteUpdateSettings(props) {
			const connection = props.connection || props.get?.("connection");
			const [busy, setBusy] = React.useState(false);
			const [status, setStatus] = React.useState("");
			const [tone, setTone] = React.useState("");
			const [modeInfo, setModeInfo] = React.useState(null);
			const pollRef = React.useRef(0);

			const refresh = React.useCallback(async () => {
				if (!connection?.rpc?.call) return;
				try {
					const res = await callRpc(connection, "suiteStatus");
					setModeInfo(res?.mode || null);
					const st = res?.status;
					if (st?.phase === "error") {
						setStatus(st.error || "Update failed");
						setTone("err");
					} else if (st?.phase === "done") {
						setStatus("Update finished — reload if the UI looks stale.");
						setTone("ok");
					} else if (st?.phase && st.phase !== "idle") {
						setStatus(`Update in progress: ${st.phase}…`);
						setTone("");
					}
				} catch (err) {
					setModeInfo({
						mode: "unknown",
						detail: err instanceof Error ? err.message : String(err),
					});
				}
			}, [connection]);

			React.useEffect(() => {
				ensureStyles();
				void refresh();
				return () => { window.clearInterval(pollRef.current); };
			}, [refresh]);

			const canUpdate = modeInfo?.mode === "suite";

			return React.createElement("div", { className: "dplf_form" },
				React.createElement("p", { className: "dplf_hint" },
					"For GitHub installs of ",
					React.createElement("code", null, "dsh-ide-tools"),
					": one click uninstalls + reinstalls from ",
					React.createElement("code", null, SUITE_SPEC),
					". Settings / plugins-data are kept. The host uses stock pluginManager so the install can finish after the suite unloads.",
				),
				React.createElement("p", { className: "dplf_hint" },
					"ProDesk DIY (",
					React.createElement("code", null, "link:"),
					" plugins) keeps Update disabled — pull/reload the plugins folder instead.",
				),
				modeInfo && React.createElement("p", { className: "dplf_hint" }, modeInfo.detail),
				React.createElement("button", {
					type: "button",
					className: "dplf_updateBtn",
					disabled: busy || !canUpdate || !connection,
					title: canUpdate ? "Reinstall suite from GitHub" : "Only for GitHub suite installs",
					onClick: () => {
						if (busy || !canUpdate || !connection) return;
						if (!window.confirm(
							"Update DSH IDE Tools from GitHub?\n\n"
							+ `Uninstall dsh-ide-tools, then install:\n${SUITE_SPEC}\n\n`
							+ "Leave this tab open until it finishes.",
						)) return;
						setBusy(true);
						setStatus("Queued…");
						setTone("");
						callRpc(connection, "suiteUpdate")
							.then(() => {
								setStatus("Running on host (remove → install)…");
								window.clearInterval(pollRef.current);
								pollRef.current = window.setInterval(() => { void refresh(); }, 1500);
								window.setTimeout(() => { void refresh(); }, 500);
							})
							.catch((err) => {
								setStatus(err instanceof Error ? err.message : String(err));
								setTone("err");
							})
							.finally(() => setBusy(false));
					},
				}, busy ? "Updating…" : "Update suite from GitHub"),
				React.createElement("div", {
					className: "dplf_status",
					"data-tone": tone || undefined,
					"aria-live": "polite",
				}, status),
			);
		}

		const inject = ["slots", "connection"];

		function apply(ctx) {
			ensureStyles();
			try {
				document.documentElement.setAttribute("data-dsh-plugin-list-filter", "0.1.4");
			} catch { /* ignore */ }

			const connection = ctx.get("connection");

			try {
				ctx.slots.inject("settings.section", () => ctx.slots.register({
					name: "settings.section",
					id: "ide-tools-suite",
					order: 198,
					label: () => "IDE Tools",
					inject: () => ({ connection: ctx.get("connection") || connection }),
				}, SuiteUpdateSettings), `${PLUGIN}: suite-update-settings`);
			} catch (err) {
				console.warn(`[${PLUGIN}] settings inject failed`, err);
			}

			ctx.inject(["connection"], (scope) => {
				const conn = scope.connection || scope.get?.("connection");
				if (!conn?.rpc?.call) {
					console.warn(`[${PLUGIN}] connection unavailable`);
					return;
				}

				/** @type {Set<string>} */
				let customIds = new Set();
				/** @type {Record<string, string>} */
				let descriptions = {};
				let mode = loadMode();
				let catalog = null;
				let toolbar = null;

				const fetchCatalogMeta = async () => {
					try {
						const res = await callRpc(conn, "catalogMeta");
						customIds = new Set(res?.ids || []);
						descriptions = res?.descriptions || {};
					} catch (err) {
						console.warn(`[${PLUGIN}] catalogMeta failed`, err);
					}
				};

				const applyDescriptions = () => {
					if (!(catalog instanceof Element)) return;
					for (const card of catalog.querySelectorAll("li.qSYn7G_card")) {
						cleanupButtonDescription(card);

						const title = card.querySelector(".qSYn7G_cardTitle");
						const details = card.querySelector(".qSYn7G_cardDetails");
						if (!(title instanceof HTMLElement)) continue;

						const entryId = card.getAttribute("data-plugin-entry") || "";
						const moduleName = title.getAttribute("title") || "";
						const desc = resolveDescription(entryId, moduleName, descriptions);
						const existing = details instanceof HTMLElement
							? details.querySelector(".dplf_detailsDesc")
							: null;

						if (!(details instanceof HTMLElement)) {
							existing?.remove();
							continue;
						}

						if (!desc) {
							existing?.remove();
							continue;
						}

						let descEl = existing;
						if (!(descEl instanceof HTMLElement)) {
							descEl = document.createElement("p");
							descEl.className = "dplf_detailsDesc";
							details.prepend(descEl);
						}
						if (descEl.textContent !== desc) descEl.textContent = desc;
					}
				};

				const applyFilter = () => {
					if (!(catalog instanceof Element)) return;
					const cards = catalog.querySelectorAll("li.qSYn7G_card");
					let visible = 0;
					for (const card of cards) {
						const entryId = card.getAttribute("data-plugin-entry") || "";
						const custom = isCustomEntry(entryId, customIds);
						const show = mode === "all"
							|| (mode === "custom" && custom)
							|| (mode === "preinstalled" && !custom);
						card.style.display = show ? "" : "none";
						if (show) visible += 1;
					}
					const countEl = catalog.querySelector("[data-plugin-count]");
					if (countEl) countEl.textContent = String(visible);
				};

				const syncToolbar = () => {
					if (!(toolbar instanceof Element)) return;
					for (const btn of toolbar.querySelectorAll(".dplf_btn")) {
						btn.setAttribute("data-active", btn.dataset.mode === mode ? "true" : "false");
					}
				};

				const ensureToolbar = (root) => {
					if (!(root instanceof Element)) return;
					if (root.querySelector(".dplf_row")) {
						toolbar = root.querySelector(".dplf_row");
						syncToolbar();
						return;
					}
					const heading = root.querySelector(".qSYn7G_catalogHeading");
					const row = document.createElement("div");
					row.className = "dplf_row";
					row.innerHTML = [
						'<span class="dplf_label">Show</span>',
						'<div class="dplf_group" role="group" aria-label="Plugin origin filter">',
						'<button type="button" class="dplf_btn" data-mode="all">All</button>',
						'<button type="button" class="dplf_btn" data-mode="preinstalled">Preinstalled</button>',
						'<button type="button" class="dplf_btn" data-mode="custom">Custom</button>',
						"</div>",
					].join("");
					row.addEventListener("click", (event) => {
						const btn = event.target instanceof Element
							? event.target.closest(".dplf_btn")
							: null;
						if (!(btn instanceof HTMLButtonElement)) return;
						const next = btn.dataset.mode;
						if (next !== "all" && next !== "preinstalled" && next !== "custom") return;
						mode = next;
						saveMode(mode);
						syncToolbar();
						applyFilter();
					});
					if (heading) heading.before(row);
					else root.prepend(row);
					toolbar = row;
					syncToolbar();
				};

				const wireCatalog = (root) => {
					if (!(root instanceof Element)) return;
					catalog = root;
					ensureToolbar(root);
					applyDescriptions();
					applyFilter();
				};

				let debounce = 0;
				const schedule = () => {
					clearTimeout(debounce);
					debounce = window.setTimeout(() => {
						const section = document.querySelector(".pbvGtq_section .qSYn7G_catalog")
							|| document.querySelector('[class*="_section"] [class*="_catalog"]');
						if (section instanceof Element) wireCatalog(section);
					}, 30);
				};

				scope.effect(() => {
					void fetchCatalogMeta().then(schedule);

					const observer = new MutationObserver(schedule);
					observer.observe(document.body, { childList: true, subtree: true });
					schedule();

					return () => {
						clearTimeout(debounce);
						observer.disconnect();
					};
				}, `${PLUGIN}: plugin list filter`);
			});
		}

		return { apply, inject };
	},
});
