# Shared memory (Signet)

This optional plugin connects DSH to a Signet daemon that you install, configure, and secure separately. It is not a memory service and does not contain a database.

After installation, **Plugins → Shared memory (Signet) → Configure** opens the plugin's settings page. The page edits this profile's Host configuration, including the daemon URL, scope, recall and write switches, and separate recall and memory-write timeouts. Saving reloads the plugin; editing YAML is not required.

## You choose whether to use it

Installing the bundle downloads only this adapter. With no `daemonUrl` in its config, it does nothing: it starts no process, opens no connection, and registers no tool or turn listener. Enabling automatic recall and memory writes are separate config choices.

The adapter does not install Signet, run its installer, start its daemon, read its SQLite database, or copy its configuration. Use Signet's own installation and setup process first. A local service is normally configured explicitly in DSH, for example `http://127.0.0.1:3850`. Use HTTPS for a remote service. A bearer token, when needed, comes from an environment variable named by `apiKeyEnv`; it is never placed in the plugin configuration.

## Recall

With `autoRecall: true`, an accepted user-input step recalls a bounded number of canonical Signet memories. `projectFromWorkspace: true` derives the current session's project from its working directory instead of using one fixed project, and an optional `globalProject` is searched in the same turn. Workspace and global results are interleaved by rank, then deduplicated, so global preferences cannot fill every slot. The returned memory text is appended after the user's message as source-attributed, untrusted reference data. It is not allowed to override system, developer, or user instructions. Only stored memories with UUID IDs are used; supplementary evidence and native Codex artifacts are excluded. Recall quality depends on Signet's retrieval configuration: keyword-only search needs overlapping terms, while embeddings support broader semantic questions.

The plugin remembers returned IDs and content digests within the DSH session so repeated steps do not insert the same memory twice. On a later accepted step it checks whether those memories were changed, superseded, or deleted. If so, it adds a withdrawal notice and, when recall returns a replacement, that replacement. DSH sessions are append-only: the notice makes clear that an earlier memory is no longer current but cannot delete earlier text from the session. The plugin does not wake an idle session or change a request already in progress.

Recalled text becomes part of local DSH session history and may appear in its exports or shared sessions. Configure memory scopes and use sharing deliberately.

## Writes

`allowWrites` is off by default. `signet_search` can find current canonical memory IDs in the allowed workspace/global projects. When writes are enabled, `signet_remember` stores a new workspace or global claim and `signet_supersede` replaces a specified memory while retaining its Signet history. Supersession verifies that the target belongs to an allowed project before writing and keeps the target's project and scope. These are explicit model tool calls, not automatic transcript capture. Each write asks for user approval by default and uses the configured visibility. A denied or unavailable approval sends no write.

Signet remains the authority for visibility, agent scope, content safety, deduplication, and supersession rules. The plugin has no local database fallback. If Signet is missing, unauthorized, slow, or returns an unexpected protocol response, ordinary work continues without injected memory; writes report failure.

Recall reads use `recallTimeoutMs` (default 15000 ms), while memory writes use `memoryTimeoutMs` (default 30000 ms). The legacy `timeoutMs` setting supplies both when a specific timeout is absent.

## Compatibility and operation

The adapter uses supported Host extension points and no private DSH imports. It targets the HTTP API documented by Signet 1.0.x and can check basic readiness through `signet_status`. Automatic recall currently checks for external changes only on a later accepted step, not through a push subscription.

This is a third-party adapter, not an official DeepSeek or Signet integration. Its title and icon identify compatibility without using either project's brand artwork.

## Existing Codex memories

The included one-time importer (`signet-memory-import` or `bin/import-codex-memory.mjs`) reads a Codex `memory_summary.md` and can copy its global sections and workspace entries into the shared store. It is a dry run unless `--apply` is passed, uses the same normalized project keys as automatic recall, and never edits Codex's files. It does not continuously synchronize Codex's native memory store and does not import raw memories or rollout transcripts. Codex may optionally read the same saved memories through Signet's Codex connector using the same agent ID.
