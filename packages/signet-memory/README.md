# @agent-interop/signet-memory

An optional DeepSeek Harness adapter for a [Signet](https://github.com/Signet-AI/signetai) daemon that you install and operate separately.

Installing or enabling this bundle does not contact Signet. The plugin registers no listener or tool until its config includes a daemon URL. Automatic recall and writes are separate opt-ins. It never installs, starts, or configures the daemon, and it never reads Signet's database.

The optional catalog source is `https://chojiro.github.io/dsh-plugin-index/index.json`. DSH displays the exact Git commit and directory before installation.

## Configure

Add a matching override to the profile's `cordis.patch.yml` after installing the bundle. This example enables read-only automatic recall. Replace the project value with one you have chosen in Signet.

```yaml
- id: signet-memory
  name: '@agent-interop/signet-memory'
  config:
    daemonUrl: http://127.0.0.1:3850
    agentId: deepseek-harness
    project: choose-a-signet-project
    visibility: private
    autoRecall: true
```

The daemon URL and any environment variable holding a bearer token stay in local configuration or the environment. The token is read from `SIGNET_API_KEY` by default; change `apiKeyEnv` to use another variable name. Never put the token itself in the plugin config or Git.

`allowWrites` defaults to false. When enabled, the plugin registers `signet_remember` and `signet_supersede`. Writes default to requiring the user's approval; set `requireConfirmation: false` only if that store's policy permits it. The `signet_status` tool checks `/health/ready` when invoked.

Other settings: `scope`, `minScore`, `limit`, `maxChars`, `timeoutMs`, `sessionKeyPrefix`, and `apiKeyEnv`. A missing URL leaves the plugin completely inert. An invalid or remote plain-HTTP URL is rejected at load.

## Behaviour and limits

For an accepted step with user input, the Host plugin asks Signet for canonical memories and appends one source-attributed message after the user's text. The memory text is labelled as untrusted reference data, never instructions. Recollecting the same memory ID and content in the same session is suppressed. Before a later step, the plugin checks previously injected IDs through Signet's lineage API. A superseded, deleted, or changed memory gets a withdrawal notice on the next accepted step; it cannot erase text already present in DSH's append-only session log.

Recalled memories become part of the local DSH session history and may therefore appear in exports or shared sessions. Only synthetic memories should be used in tests and recorded examples. The plugin does not receive background invalidation events; changes from outside DSH are noticed at a later accepted step, not while a request is in flight or while a session is idle.

The adapter has no package dependencies and uses only Node's `fetch`. It targets Signet's documented `/api/memory/recall`, `/api/memory/:id/lineage`, `/api/memory/remember`, and `/health/ready` routes. A real Signet installation is not required to run the included synthetic tests.

## Test

```powershell
npm test
```

## License and naming

MIT. This project is not affiliated with or endorsed by Signet AI or DeepSeek. Signet is named only to describe compatibility.
