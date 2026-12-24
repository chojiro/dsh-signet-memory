# Shared memory (Signet)

This optional plugin connects DSH to a local Signet memory service. Without a `daemonUrl` it offers an explicit DSH-managed setup path that downloads and supervises a pinned Signet fork on Windows x64. A configured `daemonUrl` selects the legacy external mode for a daemon you install, configure, and secure separately. The plugin is not itself a memory service and does not contain a database.

After installation, **Plugins → Shared memory (Signet) → Configure** opens the plugin's settings page. With no daemon URL it shows **Local Signet memory**, the exact pinned service size, SHA-256, licence, source, workspace and component directory, and an explicit setup button. The page explains that memories are stored locally and that recalled memory text may be sent to the configured model provider when used. Only that action downloads the verified service into `$DSH_HOME/components`, initializes `$DSH_HOME/signet-memory/workspace` without starting a daemon, creates a scoped key during one supervised team-auth start, stores the raw key in DSH credentials under `DSH_SIGNET_API_KEY`, and starts the supervised loopback service. The key is not written to settings, managed state, logs, or the environment. A download or verification error leaves nothing installed or started.

After the first successful start, the enabled state is kept in `$DSH_HOME/signet-memory/managed.json`. Later plugin loads start the service again automatically; disabling the plugin stops it but keeps the workspace and memories. A child exit is retried with a bounded backoff and then reported unavailable; a rejected key is reported misconfigured. **Set up again** repeats the explicit setup and reuses the verified executable and workspace. The page also edits the non-URL Host settings for scope, automatic recall, writes, confirmation, and the recall and memory-write timeouts. Those options remain stored in this profile, and saving reloads the plugin.

Once `daemonUrl` is present, the page is labelled **External Signet daemon (legacy)** and edits this profile's Host configuration, including the external daemon URL. That mode is not used for fresh setup: DSH only contacts the separately operated daemon and does not download, start, or supervise it.

## You choose whether to use it

Installing the bundle downloads only this adapter. With no `daemonUrl` and before you choose managed setup, it starts no process, opens no connection, and registers no tool or turn listener. Choosing managed setup is explicit; the page discloses the exact service facts and the local/model-privacy effects before the action. Enabling automatic recall and memory writes are separate config choices.

The legacy external path does not install Signet, run its installer, start its daemon, read its SQLite database, or copy its configuration. Use Signet's own installation and setup process first. A local service is normally configured explicitly in DSH, for example `http://127.0.0.1:3850`. Use HTTPS for a remote service. A bearer token, when needed, comes from an environment variable named by `apiKeyEnv`; it is never placed in the plugin configuration.

The managed path is currently Windows x64 only because the packaged manifest pins `signet-service-win32-x64.json`. It uses DSH's optional `subprocess` and `credentials` services; if they are unavailable, setup reports an error rather than using a shell, environment variable, or plaintext key file. Two owners sharing a DSH home coordinate through `$DSH_HOME/signet-memory/owner.json`, and a second owner reports unavailable. The service's own logs are not surfaced by the plugin.

## Recall

With `autoRecall: true`, an accepted user-input step recalls a bounded number of canonical Signet memories. `projectFromWorkspace: true` derives the current session's project from its working directory instead of using one fixed project, and an optional `globalProject` is searched in the same turn. Workspace and global results are interleaved by rank, then deduplicated, so global preferences cannot fill every slot. The returned memory text is appended after the user's message as source-attributed, untrusted reference data. It is not allowed to override system, developer, or user instructions. Only stored memories with UUID IDs are used; supplementary evidence and native Codex artifacts are excluded. Recall quality depends on Signet's retrieval configuration: keyword-only search needs overlapping terms, while embeddings support broader semantic questions.

The plugin remembers returned IDs and content digests within the DSH session so repeated steps do not insert the same memory twice. On a later accepted step it checks whether those memories were changed, superseded, or deleted. If so, it adds a withdrawal notice and, when recall returns a replacement, that replacement. DSH sessions are append-only: the notice makes clear that an earlier memory is no longer current but cannot delete earlier text from the session. The plugin does not wake an idle session or change a request already in progress.

Recalled text becomes part of local DSH session history and may appear in its exports or shared sessions. Configure memory scopes and use sharing deliberately.

## Writes

`allowWrites` is off by default. `signet_search` can find current canonical memory IDs in the allowed workspace/global projects. When writes are enabled, `signet_remember` stores a new workspace or global claim and `signet_supersede` replaces a specified memory while retaining its Signet history. Supersession verifies that the target belongs to an allowed project before writing and keeps the target's project and scope. These are explicit model tool calls, not automatic transcript capture. Each write asks for user approval by default and uses the configured visibility. A denied or unavailable approval sends no write.

Signet remains the authority for visibility, agent scope, content safety, deduplication, and supersession rules. The plugin has no local database fallback. If Signet is missing, unauthorized, slow, or returns an unexpected protocol response, ordinary work continues without injected memory; writes report failure.

Recall reads use `recallTimeoutMs` (default 15000 ms), while memory writes use `memoryTimeoutMs` (default 30000 ms). The legacy `timeoutMs` setting supplies both when a specific timeout is absent.

## Compatibility and operation

The adapter uses supported Host extension points and no private DSH imports. It uses `ctx.subprocess` for supervised starts, the DSH credential service for the managed key, and the Connection route API for the setup page. It exposes managed state through `pluginManager.registerFeatureReadiness` when that API exists; the settings page also reads live state over its route and refreshes on `plugin-manager/changed` when available. It targets the HTTP API documented by Signet 1.0.x and can check basic readiness through `signet_status`. Automatic recall currently checks for external changes only on a later accepted step, not through a push subscription.

This is a third-party adapter, not an official DeepSeek or Signet integration. Its title and icon identify compatibility without using either project's brand artwork.

## Existing Codex memories

The included one-time importer (`signet-memory-import` or `bin/import-codex-memory.mjs`) reads a Codex `memory_summary.md` and can copy its global sections and workspace entries into the shared store. It is a dry run unless `--apply` is passed, uses the same normalized project keys as automatic recall, and never edits Codex's files. It does not continuously synchronize Codex's native memory store and does not import raw memories or rollout transcripts. Codex may optionally read the same saved memories through Signet's Codex connector using the same agent ID.
