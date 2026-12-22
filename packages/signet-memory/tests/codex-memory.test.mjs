import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyCodexMemoryImport, buildCodexMemoryImport, parseCodexMemorySummary } from '../lib/codex-memory.js'

const SUMMARY = [
  'v1',
  '',
  '## User Profile',
  '',
  'The user prefers short answers.',
  '',
  '## User preferences',
  '',
  '- Prefer direct answers.',
  '- Keep secrets out of Git.',
  '',
  '## General Tips',
  '',
  '- Check the evidence first.',
  '',
  "## What's in Memory",
  '',
  '### C:\\Work\\Alpha',
  '',
  '#### 2026-12-21',
  '',
  '- Auth work: sessions and cookies',
  '  - desc: Verified login.',
  '  - learnings: Rotate tokens carefully.',
  '',
  '### C:/Work/Other',
  '',
  '- Secondary task.',
].join('\n')

test('parses only the supported summary sections and normalizes workspace paths', () => {
  const parsed = parseCodexMemorySummary(SUMMARY)
  assert.equal(parsed.global.length, 4)
  assert.deepEqual(parsed.workspaces.map(entry => entry.project), ['c:/work/alpha', 'c:/work/other'])
  assert.match(parsed.workspaces[0].content, /Auth work: sessions and cookies\n- desc: Verified login\./)
  assert.doesNotMatch(parsed.workspaces[0].content, /^##/m)
})

test('import plan assigns global and workspace projects with deterministic keys', () => {
  const first = buildCodexMemoryImport(SUMMARY, { globalProject: 'dsh-global' })
  const second = buildCodexMemoryImport(SUMMARY, { globalProject: 'dsh-global' })
  assert.equal(first.items.length, 6)
  assert.deepEqual(first.items.map(item => item.project), [
    'dsh-global', 'dsh-global', 'dsh-global', 'dsh-global', 'c:/work/alpha', 'c:/work/other',
  ])
  assert.deepEqual(first.items.map(item => item.idempotencyKey), second.items.map(item => item.idempotencyKey))
  assert.equal(first.items[0].content, 'The user prefers short answers.')
  assert.equal(first.items[4].content, '- Auth work: sessions and cookies\n- desc: Verified login.\n- learnings: Rotate tokens carefully.')
})

test('dry run performs no writes; apply sends the planned records with stable keys', async () => {
  const plan = buildCodexMemoryImport(SUMMARY, { globalProject: 'dsh-global' })
  const writes = []
  const client = { remember: async (input, signal, key) => writes.push({ ...input, key }) }
  const dry = await applyCodexMemoryImport(plan, { client, apply: false })
  assert.equal(dry.applied, false)
  assert.equal(writes.length, 0)
  const applied = await applyCodexMemoryImport(plan, { client, apply: true })
  assert.equal(applied.written, plan.items.length)
  assert.equal(writes[0].sourceType, 'codex-memory-import')
  assert.equal(writes[0].project, 'dsh-global')
  const originalKeys = writes.map(write => write.key)
  writes.length = 0
  await applyCodexMemoryImport(plan, { client, apply: true })
  assert.deepEqual(writes.map(write => write.key), originalKeys)
})

test('oversized entries are skipped and global sections need a global project', () => {
  const oversized = `## User preferences\n\n- ${'x'.repeat(801)}\n`
  const plan = buildCodexMemoryImport(oversized, { globalProject: 'dsh-global' })
  assert.equal(plan.items.length, 0)
  assert.equal(plan.skipped.oversized, 1)
  assert.throws(() => buildCodexMemoryImport('## User preferences\n\n- Keep it short.\n'), /globalProject/)
})
