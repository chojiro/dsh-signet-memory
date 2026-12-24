# @agent-interop/signet-memory

An optional DeepSeek Harness adapter for a local [Signet](https://github.com/Signet-AI/signetai) memory service. It can either set up and supervise a pinned DSH-managed service or connect to a legacy external daemon that you install and operate separately.

A fresh installation is inert: no Signet download, service, listener, or tool exists until you complete the explicit managed setup or configure a legacy `daemonUrl`. The first managed setup runs only after you choose its setup button in the plugin settings; later plugin loads resume the service that setup enabled. The legacy path stays inert until its config includes `daemonUrl`. Automatic recall and writes are separate opt-ins. The plugin never reads Signet's database.

When DSH exposes feature readiness, the adapter reports **Setup needed** before managed setup or without a daemon URL, **Starting** while it prepares or starts a service, and **Ready** only after an authenticated recall succeeds. A rejected credential is **Misconfigured**; an unreachable service is **Unavailable**. Feature readiness comes from `pluginManager.registerFeatureReadiness`; the installed DSH build must provide that API for the Plugins page to show these states. The plugin's own settings page reads the same live setup snapshot without it.

The optional catalog source is `https://chojiro.github.io/dsh-plugin-index/index.json`. DSH displays the exact Git commit and directory before installation.

## Managed Signet setup (Windows x64)

Open **Plugins → Shared memory (Signet) → Configure** on the `signet-memory` row. With no `daemonUrl` configured, the page shows **Local Signet memory** and the exact pinned service it would install: Signet `1.0.1-dsh.2` from the DSH A11y fork, its exact byte size, SHA-256, Apache-2.0 licence, source repository, release URL, memory workspace, and component directory. The page explains that memory is stored locally and that recalled memory text may be sent to the configured model provider when DSH uses it. No Signet URL field is offered for this path.

Nothing is downloaded, initialized, or started until you choose **Download, set up, and start Signet**. That action:

1. Downloads the pinned executable into the DSH-owned `$DSH_HOME/components/signet/1.0.1-dsh.2/` directory through a temporary file and accepts it only after the exact byte count and SHA-256 match the manifest. A download or verification error is shown on the page and nothing is installed or started.
2. Allocates a loopback port and initializes the dedicated `$DSH_HOME/signet-memory/workspace` with the fork's `setup --skip-start` path. It uses no manual URL.
3. Starts the service once under team authentication, creates a scoped `agent` key for the configured `agentId` with recall and remember permissions, and stops that bootstrap service. The raw key goes only into the DSH credential store under the reference `DSH_SIGNET_API_KEY`; it is not written to plugin settings, managed state, logs, or the process environment.
4. Starts the installed service under DSH supervision on a loopback port, confirms an authenticated recall, and records the enabled state in `$DSH_HOME/signet-memory/managed.json`. It then keeps the service running while the plugin is loaded. Automatic recall and memory writes still follow the separate `autoRecall` and `allowWrites` settings.

After setup, memory tools work through the existing `SignetClient` with the scoped key. Disabling the plugin or quitting DSH stops the service; the workspace and managed state remain, so the next plugin load starts the service again and keeps the memories. If the child exits, DSH retries with a bounded backoff (three restarts) and reports **Starting** during retries and **Unavailable** when retries are exhausted. A rejected key reports **Misconfigured**. Choosing **Set up again** on the page repeats setup, reusing the verified executable and the workspace.

The managed path is currently published only for Windows x64 because the pinned service manifest is `signet-service-win32-x64.json`; the page reports that limitation on other platforms. Changing the configured `agentId` after setup requires choosing **Set up again** (the page reports the mismatch as misconfigured). The page offers no delete or reset action for the workspace; remove the managed files yourself if you intend to erase the memory store. Only the DSH-visible readiness and errors are reported here; the full service logs are not surfaced by this plugin.

The plugin uses DSH's optional `subprocess` and `credentials` services for managed setup. If either is missing, setup reports an explicit error instead of falling back to a shell, environment variable, or plaintext key file. Two hosts that share one DSH home coordinate through `$DSH_HOME/signet-memory/owner.json`; a second owner reports unavailable instead of starting a duplicate service.

## Legacy external daemon mode (Windows)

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
4. Open the installed bundle, choose **Configure** on its `signet-memory` row. The page labels this configuration **External Signet daemon (legacy)** and shows the external daemon URL and desired scope/recall options. Enable **Allow memory writes** only if DSH should create or replace memories.
5. Start a new conversation in the target workspace and ask a question matching a stored memory.

## Configure

Open **Plugins → Shared memory (Signet)**, then choose **Configure** on the `signet-memory` row. Without a daemon URL the page offers the managed setup above. Once `daemonUrl` is present, the page labels the configuration **External Signet daemon (legacy)** and edits the Host configuration for this profile directly: daemon URL, agent and project scope, automatic recall, write permission, confirmation, and the recall and memory-write timeouts. Saving reloads the plugin. No YAML editing or CLI command is needed.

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

In legacy external mode, the daemon URL and any environment variable holding a bearer token stay in local configuration or the environment. The token is read from `SIGNET_API_KEY` by default; change `apiKeyEnv` to use another variable name. Never put the token itself in the plugin config or Git. In managed mode the scoped key is stored only in the DSH credential store under `DSH_SIGNET_API_KEY`.

With `projectFromWorkspace: true`, the plugin derives a Signet project from the session's current working directory: an absolute path with forward slashes, no trailing slash, and lowercase on Windows. It falls back to a configured `project` when no directory is available. If `globalProject` is set, each recall also searches that project; the two ranked lists are interleaved and deduplicated so workspace memories are not crowded out by global ones. Leaving `projectFromWorkspace` false preserves the earlier fixed-`project` behavior; omitting both `project` and `globalProject` preserves the legacy unscoped recall.

Recall quality is Signet's: a keyword-only Signet workspace needs useful overlapping terms, while an embedding provider enables broader semantic questions. Recall and metadata reads use `recallTimeoutMs` (default 15000 ms); writes use `memoryTimeoutMs` (default 30000 ms). The legacy `timeoutMs` setting is still accepted as the fallback for both when a more specific value is absent. The importer uses the same 30000 ms write default.

`signet_search` is available when a daemon URL is configured or the managed service is ready. It returns only current canonical memories from the session's allowed workspace and global projects, with the IDs needed for updates. `allowWrites` defaults to false. When enabled, the plugin also registers `signet_remember` and `signet_supersede`. `signet_remember` accepts `target: "workspace"` (default) or `"global"`; global writes need `globalProject`. `signet_supersede` checks that the target belongs to the shared agent and an allowed project before superseding it, preserving its project and scope. Write content is limited to 800 characters. Writes require user approval by default; set `requireConfirmation: false` only if that store's policy permits it. `signet_status` checks `/health/ready` when invoked.

Other settings: `project`, `scope`, `minScore`, `limit`, `maxChars`, `recallTimeoutMs`, `memoryTimeoutMs`, `sessionKeyPrefix`, and `apiKeyEnv`. A missing URL selects the managed path; that path remains inert until you choose setup. An invalid or remote plain-HTTP URL is rejected at load.

## Behaviour and limits

For an accepted step with user input, the Host plugin asks Signet for canonical memories from the session's workspace and optional global project, then appends one source-attributed message after the user's text. Only stored memories with UUID IDs qualify; `supplementary` results such as Codex evidence, transcripts, source chunks, and summaries are excluded. The memory text is labelled as untrusted reference data, never instructions. Recollecting the same memory ID and content in the same session is suppressed. Before a later step, the plugin checks previously injected IDs through Signet's lineage API. A superseded, deleted, or changed memory gets a withdrawal notice on the next accepted step; it cannot erase text already present in DSH's append-only session log.

Recalled memories become part of the local DSH session history and may therefore appear in exports or shared sessions. Only synthetic memories should be used in tests and recorded examples. The plugin does not receive background invalidation events; changes from outside DSH are noticed at a later accepted step, not while a request is in flight or while a session is idle.

The Host adapter uses Node's `fetch` and `@deepseek-ai/schemastery` for its settings schema. It targets Signet's documented `/api/memory/recall`, `/api/memory/:id/lineage`, `/api/memory/remember`, and `/health/ready` routes. A real Signet installation is not required to run the included synthetic tests.

## Managed Signet service module

The package exports its host-only helpers under `@agent-interop/signet-memory/managed-signet`; the plugin's host controller lives in `lib/managed-service.js` and is wired into the managed setup path described above. These helpers target the [DSH A11y Signet fork](https://github.com/chojiro/signetai)'s supervised `signet daemon run --path <workspace> --port <port> --ready-fd <fd>` contract; official Signet v1.0.1 does not implement it. Starting an executable that exits before the listening handshake fails with `ManagedSignetError` code `unavailable`.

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
