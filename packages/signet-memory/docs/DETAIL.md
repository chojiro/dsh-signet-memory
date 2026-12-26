# Shared memory (Signet)

Adds optional, local memory to DeepSeek Harness through [Signet](https://github.com/Signet-AI/signetai).

Open **Plugins → Shared memory (Signet) → Configure**. With no `daemonUrl`, the **Local Signet memory** page offers one button: **Download, set up, and start Signet**. It downloads and verifies the pinned Signet service, prepares a workspace under `$DSH_HOME/signet-memory/workspace`, creates a scoped key in DSH credentials, and starts a loopback service. Nothing is downloaded or started before you choose that button. On later plugin loads the saved setup starts again; disabling the plugin stops the service without deleting memories.

The page shows the current status, and **Technical details** lists the exact service version, size, SHA-256, source, and local paths. **Memory options** lets you choose whether to use automatic recall, allow memory writes (with confirmation), and how to scope results. Changes apply immediately. Changing the agent ID after setup requires **Set up again**.

Memories stay on this computer. When DSH uses memory, relevant text is added to the request and can be sent to your configured model provider. Recalled text becomes part of the local DSH session history.

To use a separately operated Signet daemon instead, set `daemonUrl` in the plugin settings. DSH does not install or supervise that daemon. Put a bearer token in the environment variable named by `apiKeyEnv` (default `SIGNET_API_KEY`), never in the plugin settings.

With writes enabled, `signet_remember` and `signet_supersede` store or replace memories and require approval by default. `signet_search` and `signet_status` are always available once Signet is configured. Recall and write timeouts, project scope, result limits, and other options are on the same settings page.

Managed setup requires Windows x64 and DSH's `subprocess` and `credentials` services. The managed service listens only on `127.0.0.1`. A missing or rejected credential is reported as misconfigured. Service logs stay in the memory workspace.

This is a third-party adapter. Its title and icon identify compatibility without using DeepSeek or Signet brand artwork. MIT license.
