# DSH Signet memory

An optional, opt-in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) adapter for a separately operated [Signet](https://github.com/Signet-AI/signetai) daemon.

The repository contains `@agent-interop/signet-memory`. It is not installed or enabled by default. Its optional catalog source is `https://chojiro.github.io/dsh-plugin-index/index.json`; browsing the catalog downloads nothing, and installation requires choosing a version and confirming its exact Git source. With no configured daemon URL, the installed adapter performs no network request and registers no tool or listener. It never installs or starts Signet.

See the [package documentation](packages/signet-memory/README.md) for configuration and behaviour.

This is an independent third-party project. It is not affiliated with or endorsed by DeepSeek or Signet AI; those names describe compatibility only.

MIT licensed.
