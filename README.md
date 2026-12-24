# DSH Signet memory

An optional, opt-in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) adapter for a separately operated [Signet](https://github.com/Signet-AI/signetai) daemon.

The repository contains `@agent-interop/signet-memory`. It is not installed or enabled by default. Its optional catalog source is `https://chojiro.github.io/dsh-plugin-index/index.json`; browsing the catalog downloads nothing, and installation requires choosing a version and confirming its exact Git source. With no configured daemon URL, the installed adapter performs no network request and registers no tool or listener. It never installs or starts Signet. An unreleased host-only module for a future DSH-managed path is not loaded by the plugin; see the [package documentation](packages/signet-memory/README.md#unreleased-managed-service-path).

The adapter can scope automatic recall to each DSH session's workspace, merge in an optional global project, search canonical memories by ID, and remember or supersede entries with approval. It also includes an opt-in, dry-run-first importer for existing Codex memory summaries.

## Enable on Windows

These steps assume a current DSH Web UI is running. The plugin UI steps are the same on macOS and Linux; only the Signet install commands and user-profile paths differ.

1. Install Signet and start its local daemon:
   ```powershell
   npm install -g signetai
   # Open a new PowerShell window so the signet command is on PATH.
   signet setup
   signet status
   ```
   In Signet onboarding, choose a model later if you do not have one; saving and recalling memories still works. Choose an embedding provider rather than keyword-only search if you want broad semantic recall. The local daemon is normally at `http://127.0.0.1:3850`.
2. In DSH open **Plugins**, enable **Custom plugin indexes** under experimental plugins, then open **Discover → Add index source** and add:
   `https://chojiro.github.io/dsh-plugin-index/index.json`
3. Choose **Shared memory (Signet)**, confirm the Git source and install version `0.2.0`.
4. Open **Plugins → Shared memory (Signet)**, choose **Configure** on the `signet-memory` row, and save at least:
   - Daemon URL: `http://127.0.0.1:3850`
   - Agent ID: `deepseek-harness`
   - Use the current workspace as the Signet project: on
   - Global project: `dsh-global`
   - Automatically recall memories on new user turns: on
   - Recall timeout: `15000`; memory write timeout: `30000`
   Turn on **Allow memory writes** only if DSH should add or replace memories; leave **Require confirmation for each write** on.
5. Start a new conversation in the workspace and ask a question that matches a stored memory. DSH should include the memory without a separate search request.
6. Optional: to import existing Codex memories, clone this repository and use `packages/signet-memory/bin/import-codex-memory.mjs` as described in the [package documentation](packages/signet-memory/README.md). That import is a one-time seed, not a live sync.

The settings page is part of the installed plugin; do not edit `cordis.patch.yml` unless you are deploying or overriding configuration outside the UI.

See the [package documentation](packages/signet-memory/README.md) for configuration and behaviour.

This is an independent third-party project. It is not affiliated with or endorsed by DeepSeek or Signet AI; those names describe compatibility only.

MIT licensed.
