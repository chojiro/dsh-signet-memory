import { createHash } from 'node:crypto'
import { normalizeProjectPath } from './signet.js'

export const MAX_MEMORY_CHARS = 800

const GLOBAL_SECTIONS = new Set(['User Profile', 'User preferences', 'General Tips'])

function isWorkspacePath(value) {
  return /^(?:[A-Za-z]:[\\/]|\\\\|\/\/|\/)/.test(value.trim())
}

function paragraphBlocks(lines) {
  const blocks = []
  let current = []
  const flush = () => {
    const text = current.join(' ').trim()
    if (text !== '') blocks.push(text)
    current = []
  }
  for (const raw of lines) {
    const line = raw.trim()
    if (line === '') flush()
    else current.push(line)
  }
  flush()
  return blocks
}

function bulletBlocks(lines) {
  const blocks = []
  let current = null
  const flush = () => {
    if (current !== null) {
      const text = current.join('\n').trim()
      if (text !== '') blocks.push(text)
    }
    current = null
  }
  for (const raw of lines) {
    const line = raw.trimEnd()
    if (/^#{1,6}\s/.test(line.trimStart())) {
      flush()
      continue
    }
    if (/^- /.test(line)) {
      flush()
      current = [line]
    } else if (current !== null && line.trim() !== '') {
      current.push(line.trim())
    }
  }
  flush()
  return blocks
}

/** Parse marked sections from Codex's generated MEMORY summary. */
export function parseCodexMemorySummary(markdown) {
  const global = []
  const workspaces = []
  let heading = ''
  let workspace
  let buffer = []

  const flush = () => {
    if (heading === "What's in Memory") {
      const project = normalizeProjectPath(workspace)
      for (const content of bulletBlocks(buffer)) workspaces.push({ project, content })
    } else if (GLOBAL_SECTIONS.has(heading)) {
      const blocks = heading === 'User Profile' ? paragraphBlocks(buffer) : bulletBlocks(buffer)
      for (const content of blocks) global.push(content)
    }
    buffer = []
  }

  for (const line of String(markdown).replace(/\r\n?/g, '\n').split('\n')) {
    const section = /^## (?!#)(.+?)\s*$/.exec(line)
    if (section !== null) {
      flush()
      heading = section[1].trim()
      workspace = undefined
      continue
    }
    if (heading === "What's in Memory") {
      const entry = /^(#{3,4})[ \t]+(.+?)\s*$/.exec(line)
      if (entry !== null) {
        flush()
        const text = entry[2].trim()
        if (isWorkspacePath(text)) workspace = text
        else if (entry[1].length === 3) workspace = undefined
        continue
      }
    }
    buffer.push(line)
  }
  flush()
  return { global, workspaces }
}

function importKey(agentId, project, content) {
  return createHash('sha256')
    .update(JSON.stringify(['codex-memory-import', agentId, project, content]))
    .digest('hex')
}

/** Turn generated Codex memory text into deterministic canonical Signet records. */
export function buildCodexMemoryImport(markdown, { agentId = 'deepseek-harness', globalProject, maxChars = MAX_MEMORY_CHARS } = {}) {
  const parsed = parseCodexMemorySummary(markdown)
  if (parsed.global.length > 0 && (typeof globalProject !== 'string' || globalProject.trim() === '')) {
    throw new Error('globalProject is required when the summary contains global memory sections')
  }
  const items = []
  const skipped = { empty: 0, oversized: 0, noProject: 0, duplicate: 0 }
  const seen = new Set()
  const add = (scope, project, raw) => {
    const content = raw.trim()
    if (content === '') {
      skipped.empty += 1
      return
    }
    if (content.length > maxChars) {
      skipped.oversized += 1
      return
    }
    if (project === undefined) {
      skipped.noProject += 1
      return
    }
    const identity = `${scope}\u0000${project}\u0000${content}`
    if (seen.has(identity)) {
      skipped.duplicate += 1
      return
    }
    seen.add(identity)
    items.push({ scope, project, content, idempotencyKey: importKey(agentId, project, content) })
  }
  for (const content of parsed.global) add('global', globalProject?.trim(), content)
  for (const entry of parsed.workspaces) add('workspace', entry.project, entry.content)
  return { items, skipped }
}

/** Apply an import plan only when explicitly requested. */
export async function applyCodexMemoryImport(plan, { client, apply = false, signal } = {}) {
  if (!apply) return { applied: false, planned: plan.items.length, written: 0 }
  for (const item of plan.items) {
    await client.remember(
      { content: item.content, project: item.project, sourceType: 'codex-memory-import' },
      signal,
      item.idempotencyKey,
    )
  }
  return { applied: true, planned: plan.items.length, written: plan.items.length }
}
