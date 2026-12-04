/**
 * Homelab plugin suite the model otherwise never sees (UI plugins have no tool schema).
 * Keep this short — it is injected into every prompt while the plugin is loaded.
 */
export const SUITE_LINES = [
	"dsh-ide-tools — ProDesk suite (this install). UI plugins are not agent tools.",
	"dsh-local-agent — Jetson/lite presets: truncate tool results, KV cache on llama.cpp :8100.",
	"dsh-lite-tools — this plugin: lazy tool schemas (expand_tool / invoke_tool) when enabled.",
	"dsh-web-search-router — web_search via free providers (SerpApi, Brave, …), not DeepSeek search.",
	"web fetchProvider http — web_fetch is local HTTP, not deepseek-fetch-api.",
	"dsh-doc-media — extract_document / ocr_image + Media tab (PDF, Office, images, video, glTF).",
	"dsh-browser — in-app browser_* (Remote Chromium for Cloudflare).",
	"dsh-files / dsh-code-tab / dsh-sidebar-files — workspace files + Code tab.",
	"dsh-git — Git tab. dsh-containers — Docker tab. dsh-database — DB tab. dsh-terminal — terminal.",
	"dsh-cron — scheduled tasks. dsh-torrent — aria2 downloads. dsh-ssh-workspace — SSH workspaces.",
	"dsh-ai-metrics — Jetson RAM widget + Strata/switcher health labels.",
	"LLM: llama switcher http://192.168.0.146:8100/v1 or Strata http://192.168.0.146:8090/v1 (swift-1.5-iq2_xs). One engine at a time.",
];
