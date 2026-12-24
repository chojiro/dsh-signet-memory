# @agent-interop/signet-memory

An optional DeepSeek Harness adapter for a [Signet](https://github.com/Signet-AI/signetai) daemon that you install and operate separately.

Installing or enabling this bundle does not contact Signet. The plugin registers no listener or tool until its config includes a daemon URL. Automatic recall and writes are separate opt-ins. The plugin never installs, starts, or configures the daemon, and it never reads Signet's database. An unreleased host-only module for a future DSH-managed service is described under [Unreleased managed-service path](#unreleased-managed-service-path); the plugin does not load it.

When DSH exposes feature readiness, the adapter reports **Setup needed** without a daemon URL, **Starting** while it checks a configured service, and **Ready** only after an authenticated recall succeeds. A rejected credential is **Misconfigured**; an unreachable service is **Unavailable**. These labels do not turn the separately operated daemon into a DSH-managed service.

The optional catalog source is `https://chojiro.github.io/dsh-plugin-index/index.json`. DSH displays the exact Git commit and directory before installation.

## Enable on Windows

These steps assume DSH Web is installed and running. The plugin UI steps are the same on macOS and Linux; only Signet installation commands and user-profile paths differ.

1. Install Signet, open a new PowerShell window, then start its local daemon:
   ```powershell
   npm install -g signetai
   signet setup
   signet status
   ```
   Complete Signet onboarding; a model can be added later, and keyword-only search still recalls memories. Choose an embedding provider if you want broad semantic recall. The daemon normally listens at `http://127.0.0.1:3850`.
2. In DSH, open **Plugins**, enable **Custom plugin indexes** under experimental plugins, and use **Discover → Add index source** to add `https://chojiro.github.io/dsh-plugin-index/index.json`.
3. Choose **Shared memory (Signet)**, confirm the exact Git source, and install the listed version.
4. Open the installed bundle, choose **Configure** on its `signet-memory` row, and set the daemon URL and desired scope/recall options. Enable **Allow memory writes** only if DSH should create or replace memories.
5. Start a new conversation in the target workspace and ask a question matching a stored memory.

## Configure

Open **Plugins → Shared memory (Signet)**, then choose **Configure** on the `signet-memory` row. The settings page edits the Host configuration for this profile directly: daemon URL, agent and project scope, automatic recall, write permission, confirmation, and the recall and memory-write timeouts. Saving reloads the plugin. No YAML editing or CLI command is needed.

For deployment or advanced use, the equivalent profile override in `cordis.patch.yml` is:

```yaml
- id: signet-memory
  name: '@agent-interop/signet-memory'
  config:
    daemonUrl: http://127.0.0.1:3850
    agentId: deepseek-harness
    projectFromWorkspace: true
    globalProject: dsh-global
    visibility: private
    autoRecall: true
    recallTimeoutMs: 15000
    memoryTimeoutMs: 30000
```

The daemon URL and any environment variable holding a bearer token stay in local configuration or the environment. The token is read from `SIGNET_API_KEY` by default; change `apiKeyEnv` to use another variable name. Never put the token itself in the plugin config or Git.

With `projectFromWorkspace: true`, the plugin derives a Signet project from the session's current working directory: an absolute path with forward slashes, no trailing slash, and lowercase on Windows. It falls back to a configured `project` when no directory is available. If `globalProject` is set, each recall also searches that project; the two ranked lists are interleaved and deduplicated so workspace memories are not crowded out by global ones. Leaving `projectFromWorkspace` false preserves the earlier fixed-`project` behavior; omitting both `project` and `globalProject` preserves the legacy unscoped recall.

Recall quality is Signet's: a keyword-only Signet workspace needs useful overlapping terms, while an embedding provider enables broader semantic questions. Recall and metadata reads use `recallTimeoutMs` (default 15000 ms); writes use `memoryTimeoutMs` (default 30000 ms). The legacy `timeoutMs` setting is still accepted as the fallback for both when a more specific value is absent. The importer uses the same 30000 ms write default.

`signet_search` is available whenever a daemon URL is configured. It returns only current canonical memories from the session's allowed workspace and global projects, with the IDs needed for updates. `allowWrites` defaults to false. When enabled, the plugin also registers `signet_remember` and `signet_supersede`. `signet_remember` accepts `target: "workspace"` (default) or `"global"`; global writes need `globalProject`. `signet_supersede` checks that the target belongs to the shared agent and an allowed project before superseding it, preserving its project and scope. Write content is limited to 800 characters. Writes require user approval by default; set `requireConfirmation: false` only if that store's policy permits it. `signet_status` checks `/health/ready` when invoked.

Other settings: `project`, `scope`, `minScore`, `limit`, `maxChars`, `recallTimeoutMs`, `memoryTimeoutMs`, `sessionKeyPrefix`, and `apiKeyEnv`. A missing URL leaves the plugin completely inert. An invalid or remote plain-HTTP URL is rejected at load.

## Behaviour and limits

For an accepted step with user input, the Host plugin asks Signet for canonical memories from the session's workspace and optional global project, then appends one source-attributed message after the user's text. Only stored memories with UUID IDs qualify; `supplementary` results such as Codex evidence, transcripts, source chunks, and summaries are excluded. The memory text is labelled as untrusted reference data, never instructions. Recollecting the same memory ID and content in the same session is suppressed. Before a later step, the plugin checks previously injected IDs through Signet's lineage API. A superseded, deleted, or changed memory gets a withdrawal notice on the next accepted step; it cannot erase text already present in DSH's append-only session log.

Recalled memories become part of the local DSH session history and may therefore appear in exports or shared sessions. Only synthetic memories should be used in tests and recorded examples. The plugin does not receive background invalidation events; changes from outside DSH are noticed at a later accepted step, not while a request is in flight or while a session is idle.

The Host adapter uses Node's `fetch` and `@deepseek-ai/schemastery` for its settings schema. It targets Signet's documented `/api/memory/recall`, `/api/memory/:id/lineage`, `/api/memory/remember`, and `/health/ready` routes. A real Signet installation is not required to run the included synthetic tests.

## Unreleased managed-service path

The 0.2.0 plugin remains the external-mode adapter described above: its configuration, tools, and readiness checks only contact a Signet daemon you install and operate, and it never downloads or starts one.

The package also contains an unreleased, host-only `@agent-interop/signet-memory/managed-signet` module for a DSH-managed Signet service from the [DSH A11y Signet fork](https://github.com/chojiro/signetai). Nothing in the plugin imports it yet: there is no setting, UI, automatic start, or end-to-end setup flow. It targets the fork's supervised `signet daemon run --path <workspace> --port <port> --ready-fd <fd>` contract; official Signet v1.0.1 does not implement that contract. Starting an executable that exits before the listening handshake fails with `ManagedSignetError` code `unavailable`.

- `validateServiceManifest(manifest)` checks a schema-version-1 manifest with `version`, `url`, `size`, and `sha256`; it requires an HTTPS GitHub release URL under the DSH A11y-maintained `chojiro/signetai/releases/download/` fork and caps `size` at 512 MiB. It does not pin a Signet version.
- `downloadServiceExecutable({ manifest, componentDirectory, fetchImpl, signal })` streams into a temporary file under `componentDirectory/signet/<version>/`, checks the exact byte count and SHA-256 before use, and atomically renames the verified file to `signet` or `signet.exe`. `componentDirectory` must be a DSH-owned components directory, not a Signet memory workspace.
- `startManagedSignet({ executable, workspace, port, subprocess, ... })` starts through an injected DSH subprocess service (`ctx.subprocess`) with `daemon run`, a dedicated workspace and port, stdin and control pipes, validates the protocol-1 listening handshake from `handle.control` (loopback endpoint on the chosen port, matching workspace), and keeps the control token private. `stop()` sends the token-authenticated shutdown on stdin, waits briefly, then uses the provider's termination and awaits the managed range. The module never sets `SIGNET_DAEMON_ENTRYPOINT`.
- `initializeManagedSignetWorkspace({ executable, workspace })` runs the verified fork's `setup --file … --skip-start`, requires an initialized database, and writes team authentication and disabled automatic updates to the fresh dedicated workspace. It never starts a signet daemon.

`ManagedSignetError.code` is one of `invalid-manifest`, `download-failed`, `download-size`, `download-integrity`, `install-failed`, `handshake-timeout`, `handshake-invalid`, `unavailable`, or `stop-timeout`. An illustrative manifest (all values are placeholders):

```json
{
  "schemaVersion": 1,
  "version": "1.1.0",
  "url": "https://github.com/chojiro/signetai/releases/download/v1.1.0/signet-win32-x64.exe",
  "size": 123456789,
  "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
}
```

## Import existing Codex memories

The package includes a one-time importer for Codex's generated `memory_summary.md`. It reads `User Profile`, `User preferences`, `General Tips`, and workspace entries under `What's in Memory`; it never edits Codex files or imports raw memories or rollout summaries. Use the same `agentId` already configured for the adapter.

```powershell
node bin/import-codex-memory.mjs --global-project dsh-global --daemon-url http://127.0.0.1:3850
# Review the counts, then:
node bin/import-codex-memory.mjs --global-project dsh-global --daemon-url http://127.0.0.1:3850 --apply
```

The default run is a dry run. The script selects the newest `memory_summary.md` from `memories/` or `memories_v2/` unless `--file` is given. Workspace paths use the same normalized project keys as recall. Each entry gets a deterministic idempotency key, so rerunning unchanged input does not duplicate it; oversized entries are skipped and reported. This is a one-time seed, not a background sync. Update changed facts through `signet_supersede` in the shared store.

Codex can optionally read the same saved memories through Signet's own Codex connector using the same agent ID. Its native memory files remain supplementary evidence; new native memories are not promoted to canonical memory automatically.

## Test

```powershell
npm test
```

## License and naming

MIT. This project is not affiliated with or endorsed by Signet AI or DeepSeek. Signet is named only to describe compatibility.
