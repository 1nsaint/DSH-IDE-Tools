# dsh-lite-tools

Opt-in lazy tool schemas for DeepSeek Harness on small GPUs (Jetson + Strata).

Cold prefills were ~12–16k tokens because every tool JSON schema was in the request. With this plugin **on**, the model only receives three tools:

1. `list_tools` — name + one line (also injected as a short index)
2. `expand_tool({ name })` — full schema, **no side effects**
3. `invoke_tool({ name, arguments })` — validate + run, **only if expanded in this session**

Direct calls to real tools are rejected and never execute. Lite **off** leaves the full schema dump unchanged.

The same plugin always adds a short **local suite catalog** (which homelab plugins exist: web search router, doc media, browser, files, git, containers, …) so the model is not limited to stock DeepSeek tool names.

## Enable

Settings → **Lite mode** → **Lazy tool schemas** → “Load tool instructions on demand”.

Or `plugins-data/dsh-lite-tools.json`:

```json
{ "enabled": true }
```

Or env `LITE_TOOLS=1`. Disable with `{ "enabled": false }` or `LITE_TOOLS=0`. Restart Harness (`./scripts/dsh-reload.sh`) after changing it.

Install: list `dsh-lite-tools` in the profile `dsh.profile.bundles` (and a `link:` dependency). The bundle `cordis.patch.yml` inserts the plugin. Do not also insert that id in the profile patch.

## Example

```
list_tools
expand_tool { "name": "read" }
invoke_tool { "name": "read", "arguments": { "path": "README.md" } }
```

`invoke_tool` before `expand_tool` returns an error and does not touch the filesystem or shell.

## Logs

Each step logs approximate schema size, for example:

`tool payload 40 schemas ~48000 chars → 3 gates ~900 chars`
