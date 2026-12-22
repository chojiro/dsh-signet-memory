#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildCodexMemoryImport, applyCodexMemoryImport, MAX_MEMORY_CHARS } from '../lib/codex-memory.js'
import { readConfig, SignetClient } from '../lib/signet.js'

const USAGE = [
  'Usage: signet-memory-import [options]',
  '',
  'Copy existing Codex memory sections into a configured Signet store.',
  'The default is a dry run; pass --apply to write.',
  '',
  'Options:',
  '  --file <path>             Codex memory_summary.md to read',
  '  --daemon-url <url>        Signet daemon URL (default http://127.0.0.1:3850)',
  '  --agent-id <id>           Signet agent ID (default from the adapter)',
  '  --global-project <name>   Signet project for global preferences and tips',
  '  --api-key-env <name>      Environment variable holding the bearer token',
  '  --apply                   Write the selected memories to Signet',
  '  --help                    Show this help',
].join('\n')

function valueOf(args, name) {
  const index = args.indexOf(name)
  if (index === -1) return undefined
  const value = args[index + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`)
  return value
}

async function defaultSummary(CodexHome) {
  const candidates = []
  for (const candidate of [
    join(CodexHome, 'memories', 'memory_summary.md'),
    join(CodexHome, 'memories_v2', 'memory_summary.md'),
  ]) {
    try {
      const info = await stat(candidate)
      if (info.isFile()) candidates.push({ path: candidate, mtimeMs: info.mtimeMs })
    } catch {
      // Try the next standard Codex store location.
    }
  }
  if (candidates.length === 0) throw new Error('No Codex memory summary was found; pass --file')
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  if (candidates.length > 1 && candidates[0].mtimeMs === candidates[1].mtimeMs) {
    throw new Error('Both Codex memory summaries have the same timestamp; pass --file to choose one')
  }
  return candidates[0].path
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help')) {
    console.log(USAGE)
    return
  }
  const file = valueOf(args, '--file') ?? await defaultSummary(process.env.CODEX_HOME ?? join(homedir(), '.codex'))
  const globalProject = valueOf(args, '--global-project')
  const config = readConfig({
    daemonUrl: valueOf(args, '--daemon-url') ?? 'http://127.0.0.1:3850',
    agentId: valueOf(args, '--agent-id'),
    apiKeyEnv: valueOf(args, '--api-key-env'),
    globalProject,
  })
  const markdown = await readFile(file, 'utf8')
  const plan = buildCodexMemoryImport(markdown, {
    agentId: config.agentId,
    globalProject,
    maxChars: MAX_MEMORY_CHARS,
  })
  const byScope = plan.items.reduce((counts, item) => {
    counts[item.scope] += 1
    return counts
  }, { global: 0, workspace: 0 })
  console.log(`Codex memory summary: ${file}`)
  console.log(`Planned: ${plan.items.length} (${byScope.workspace} workspace, ${byScope.global} global); skipped: ${JSON.stringify(plan.skipped)}`)
  if (!args.includes('--apply')) {
    console.log('Dry run only. Re-run with --apply to write these entries to Signet.')
    return
  }
  const client = new SignetClient(config)
  const result = await applyCodexMemoryImport(plan, { client, apply: true })
  console.log(`Applied: ${result.written} write requests accepted by the configured daemon.`)
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
