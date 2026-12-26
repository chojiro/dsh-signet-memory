# @agent-interop/signet-memory

Optional local memory for DeepSeek Harness, backed by [Signet](https://github.com/Signet-AI/signetai). On Windows x64, DSH can install and supervise a pinned Signet service. You can also connect it to a Signet daemon you run yourself.

A fresh install does nothing until you configure it. Open **Plugins → Shared memory (Signet) → Configure**. With no `daemonUrl`, choose **Download, set up, and start Signet**. DSH verifies the pinned Signet `1.0.1-dsh.2` executable, prepares `$DSH_HOME/signet-memory/workspace`, stores a scoped key in DSH credentials, and starts a loopback service. Disabling the plugin or quitting DSH stops the service and keeps the memories. Version, size, SHA-256, source, and paths are under **Technical details** on the settings page.

Memories are stored on this computer. Memory text added to a request can be sent to your configured model provider. Automatic recall and memory writes are off by default.

## Settings

**Memory options** on the same page edit this profile's settings and apply immediately. Changing the agent ID after managed setup requires **Set up again**.

The page covers automatic recall, memory writes and confirmation, project scope (workspace-derived, fixed, and optional global project), visibility, timeout values, result limit, and session-key prefix.

## Managed setup

Managed setup is available only on Windows x64 and needs DSH's `subprocess` and `credentials` services. It stores a scoped Signet key only in DSH credentials, under `DSH_SIGNET_API_KEY`. The service listens only on `127.0.0.1`.

If the service exits, DSH retries with bounded backoff and reports the result on the settings page and in the plugin list. **Set up again** repeats setup while reusing the verified executable and the existing workspace. There is no delete or reset button; removing the managed workspace deletes its memories.

## External daemon (legacy)

Set `daemonUrl` in the plugin settings to connect to a separately operated Signet daemon. DSH then does not download, start, or supervise it. The daemon normally listens at `http://127.0.0.1:3850`; use HTTPS for a remote daemon.

For a bearer token, set the environment variable named by `apiKeyEnv` (default `SIGNET_API_KEY`). Keep the token out of the plugin settings and Git.

## What the tools do

`signet_search` searches current canonical memories in the session's workspace and optional global project. When **Allow memory writes** is enabled, `signet_remember` and `signet_supersede` store or replace memories. Writes ask for approval unless **Require confirmation for each write** is turned off. `signet_status` checks that Signet is ready.

With automatic recall enabled, an accepted user turn may add one source-attributed message containing relevant memories. The text is labelled as untrusted reference data. Already recalled memories are not repeated, and a later turn receives a notice when a previously recalled memory changed, was deleted, or was superseded. Recalled text stays in the local DSH session history and may appear in exports or shared sessions.

Only memories with UUID identifiers are used. Signet's supplementary results, such as evidence, transcripts, chunks, and summaries, are excluded. Recall quality follows the Signet workspace's retrieval configuration; a keyword-only workspace needs overlapping terms, while an embedding provider supports broader semantic questions.

## Import Codex memories

The package includes a one-time, dry-run-first importer for Codex's generated `memory_summary.md`:

```powershell
node bin/import-codex-memory.mjs --global-project dsh-global --daemon-url http://127.0.0.1:3850
node bin/import-codex-memory.mjs --global-project dsh-global --daemon-url http://127.0.0.1:3850 --apply
```

The importer recognizes both current workspace headings and workspaces grouped under `Older Memory Topics`, and assigns every entry to the actual absolute workspace path recorded in its heading. It preserves the summary text; group labels and dates are never used as project names. Entries beneath an unrecognized group heading are reported as skipped until a workspace heading appears.

To recall workspace-imported memories, enable **Use the current workspace as the Signet project** in the plugin settings. If you import global sections with `--global-project`, set **Global project** to the same value. Imported entries are canonical memories, not synchronized copies of Signet's raw memory artifacts.

Applying the import again is idempotent. Entries previously imported under the incorrect `Older Memory Topics` project by older importer versions have different keys and must be removed separately if they exist.

It does not edit Codex files or continuously synchronize native Codex memories.

## Test

```powershell
npm test
```

## License and naming

MIT. This project is not affiliated with or endorsed by Signet AI or DeepSeek. Signet is named only to describe compatibility.
