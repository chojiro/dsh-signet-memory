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

const GROUPED_SUMMARY = [
  'v1',
  '',
  '## User preferences',
  '',
  '- Prefer direct answers.',
  '',
  "## What's in Memory",
  '',
  '### C:\\Work\\Current\\',
  '',
  '#### 2026-12-24',
  '',
  '- Current task.',
  '',
  '### Older Memory Topics',
  '',
  '#### C:\\Work\\Alpha',
  '',
  '- Older alpha task.',
  '  - learnings: Keep it.',
  '',
  '#### /Users/me/Projects/space game/',
  '',
  '- Older POSIX task.',
  '',
  '#### \\\\server\\share\\Team',
  '',
  '- Older UNC task.',
  '',
  '#### C:/Work/Alpha',
  '',
  '- Second alpha task.',
  '',
  '#### 2026-12-23',
  '',
  '- Dated alpha task.',
  '',
  '### C:\\Work\\Future Layout',
  '',
  '#### 2027-01-01',
  '',
  '- Future layout task.',
].join('\n')

test('parses only the supported summary sections and normalizes workspace paths', () => {
  const parsed = parseCodexMemorySummary(SUMMARY)
  assert.equal(parsed.global.length, 4)
  assert.deepEqual(parsed.workspaces.map(entry => entry.project), ['c:/work/alpha', 'c:/work/other'])
  assert.match(parsed.workspaces[0].content, /Auth work: sessions and cookies\n- desc: Verified login\./)
  assert.doesNotMatch(parsed.workspaces[0].content, /^##/m)
})

test('assigns current and grouped older entries to their actual workspace paths', () => {
  const parsed = parseCodexMemorySummary(GROUPED_SUMMARY)
  assert.deepEqual(parsed.workspaces.map(entry => entry.project), [
    'c:/work/current',
    'c:/work/alpha',
    '/Users/me/Projects/space game',
    '//server/share/team',
    'c:/work/alpha',
    'c:/work/alpha',
    'c:/work/future layout',
  ])
  assert.ok(parsed.workspaces.every(entry => entry.project !== 'Older Memory Topics'))
  assert.equal(parsed.workspaces[2].content, '- Older POSIX task.')
  assert.equal(parsed.workspaces[3].content, '- Older UNC task.')
  assert.equal(parsed.workspaces[5].content, '- Dated alpha task.')

  const plan = buildCodexMemoryImport(GROUPED_SUMMARY, { globalProject: 'dsh-global' })
  assert.equal(plan.items.length, 8)
  assert.deepEqual(plan.items.map(item => item.project), [
    'dsh-global',
    'c:/work/current',
    'c:/work/alpha',
    '/Users/me/Projects/space game',
    '//server/share/team',
    'c:/work/alpha',
    'c:/work/alpha',
    'c:/work/future layout',
  ])
  assert.equal(plan.items[2].content, '- Older alpha task.\n- learnings: Keep it.')
  assert.equal(plan.skipped.noProject, 0)
})

test('does not assign entries beneath unknown group headings to a wrapper or the previous workspace', () => {
  const unassigned = [
    "## What's in Memory",
    '',
    '### Recent Group',
    '',
    '- Orphaned workspace entry.',
    '',
    '#### C:\\Work\\Alpha',
    '',
    '- Alpha entry.',
    '',
    '### C:\\Work\\Beta',
    '',
    '- Beta entry.',
    '',
    '#### Notes',
    '',
    '- Still a beta entry.',
    '',
    '### C:\\Work\\Gamma',
    '',
    '- Gamma entry.',
  ].join('\n')
  const parsed = parseCodexMemorySummary(unassigned)
  assert.equal(parsed.workspaces[0].project, undefined)
  assert.equal(parsed.workspaces[0].content, '- Orphaned workspace entry.')

  const plan = buildCodexMemoryImport(unassigned, { globalProject: 'dsh-global' })
  assert.deepEqual(plan.items.map(item => item.project), [
    'c:/work/alpha', 'c:/work/beta', 'c:/work/beta', 'c:/work/gamma',
  ])
  assert.equal(plan.skipped.noProject, 1)
  assert.equal(plan.items.some(item => /Orphaned workspace entry/.test(item.content)), false)
  assert.equal(plan.items.some(item => /Older Memory Topics|Recent Group|Notes/.test(item.project)), false)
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
