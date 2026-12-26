import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, Config, inject, name } from '../index.js'
import { digestContent, readConfig } from '../lib/signet.js'

const MEMORY = '11111111-1111-4111-8111-111111111111'
const NEXT = '22222222-2222-4222-8222-222222222222'
const ORIGINAL_FETCH = globalThis.fetch

test('declares the tools service dependency', () => {
  assert.deepEqual(inject, ['tools'])
})

test('host config schema exposes volatile defaults for DSH settings forms', () => {
  const config = new Config({})
  assert.equal(typeof config.recallTimeoutMs.get, 'function')
  assert.equal(config.recallTimeoutMs.get(), 15000)
  assert.equal(config.memoryTimeoutMs.get(), 30000)
  assert.equal(config.projectFromWorkspace.get(), false)
  for (const field of Object.values(config)) assert.equal(typeof field.get, 'function')
})

function user(text) {
  return { id: 'user-1', role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

function agent(events = [], cwd) {
  return { id: 'session-1', session: { readEvents: async () => events, header: cwd === undefined ? {} : { cwd } } }
}

function context(approval = 'allowed-once', workingDirectory) {
  const listeners = new Map()
  const tools = new Map()
  const calls = []
  const ctx = {
    on(event, listener) { listeners.set(event, listener); return () => {} },
    tools: { register(definition) { tools.set(definition.name, definition); return () => {} } },
    get(service) {
      if (service === 'approval') return { request: async request => { calls.push(request); return approval } }
      if (service === 'workingDirectory' && workingDirectory !== undefined) return { get: () => workingDirectory }
      return undefined
    },
  }
  return { ctx, listeners, tools, calls }
}

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function step(listener, payload, decision = { kind: 'enter', messages: [user('What should I know?')], startsRequestSeries: true }) {
  return listener(payload, async () => decision)
}

test('config is inert without a daemon URL and rejects unsafe endpoints', () => {
  assert.equal(readConfig(undefined), undefined)
  assert.equal(readConfig({}), undefined)
  assert.throws(() => readConfig({ daemonUrl: 'http://example.com' }), /HTTPS/)
  assert.throws(() => readConfig({ daemonUrl: 'https://user:pass@example.com' }), /credentials/)
  assert.throws(() => readConfig({ autoRecall: true }), /requires daemonUrl/)
  assert.equal(readConfig({ daemonUrl: 'http://127.0.0.1:3850', autoRecall: true }).autoRecall, true)
  const defaults = readConfig({ daemonUrl: 'http://127.0.0.1:3850' })
  assert.equal(defaults.recallTimeoutMs, 15000)
  assert.equal(defaults.memoryTimeoutMs, 30000)
  const configuredTimeouts = readConfig({ daemonUrl: 'http://127.0.0.1:3850', recallTimeoutMs: 12000, memoryTimeoutMs: 40000 })
  assert.equal(configuredTimeouts.recallTimeoutMs, 12000)
  assert.equal(configuredTimeouts.memoryTimeoutMs, 40000)
  const legacyTimeout = readConfig({ daemonUrl: 'http://127.0.0.1:3850', timeoutMs: 5000 })
  assert.equal(legacyTimeout.recallTimeoutMs, 5000)
  assert.equal(legacyTimeout.memoryTimeoutMs, 5000)
})

test('volatile config changes apply to the running plugin without a remount', async () => {
  const write = Symbol.for('cosmokit.volatile.write')
  const config = new Config({ daemonUrl: 'http://127.0.0.1:3850' })
  const listeners = new Map()
  const tools = new Map()
  const cleanups = []
  const ctx = {
    on(event, listener) {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
      return () => set.delete(listener)
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
    get() { return undefined },
    effect(create) { cleanups.push(create()) },
  }
  globalThis.fetch = async () => response({ results: [] })
  const waitFor = async check => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (check()) return
      await new Promise(resolveWait => setTimeout(resolveWait, 5))
    }
    throw new Error('Volatile config update did not settle')
  }
  try {
    apply(ctx, config)
    assert.deepEqual([...tools.keys()].sort(), ['signet_search', 'signet_status'])
    assert.equal(listeners.get('agent/pre-step')?.size ?? 0, 0)

    config.autoRecall[write](true)
    config.allowWrites[write](true)
    for (const listener of listeners.get('loader/volatile-update')) listener()
    await waitFor(() => listeners.get('agent/pre-step')?.size === 1
      && tools.has('signet_remember') && tools.has('signet_supersede'))
    assert.deepEqual([...tools.keys()].sort(), ['signet_remember', 'signet_search', 'signet_status', 'signet_supersede'])

    config.autoRecall[write](false)
    config.allowWrites[write](false)
    for (const listener of listeners.get('loader/volatile-update')) listener()
    await waitFor(() => (listeners.get('agent/pre-step')?.size ?? 0) === 0 && tools.size === 2)
  } finally {
    globalThis.fetch = ORIGINAL_FETCH
    for (const cleanup of cleanups.splice(0)) await cleanup()
  }
  assert.equal(tools.size, 0)
})

test('no config registers no tools or listeners and performs no request', () => {
  let called = false
  globalThis.fetch = async () => { called = true; throw new Error('should not run') }
  try {
    const { ctx, listeners, tools } = context()
    apply(ctx, {})
    assert.equal(listeners.size, 0)
    assert.equal(tools.size, 0)
    assert.equal(called, false)
  } finally { globalThis.fetch = ORIGINAL_FETCH }
})

test('reports setup needed until a configured daemon answers an authenticated recall', async () => {
  let state
  let disposed = false
  const cleanups = []
  const base = context()
  const ctx = {
    ...base.ctx,
    get(service) {
      if (service === 'pluginManager') return {
        registerFeatureReadiness(name, initial) {
          assert.equal(name, '@agent-interop/signet-memory')
          state = initial
          return {
            update(next) { state = next },
            dispose() { disposed = true },
          }
        },
      }
      return base.ctx.get(service)
    },
    effect(create) {
      const cleanup = create()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
  }
  apply(ctx, {})
  assert.equal(state, 'needs-setup')
  for (const cleanup of cleanups.splice(0)) cleanup()
  assert.equal(disposed, true)

  disposed = false
  let authenticated = false
  globalThis.fetch = async (url, init) => {
    if (new URL(url).pathname !== '/api/memory/recall') throw new Error('unexpected request')
    authenticated = init.headers.authorization === 'Bearer secret'
    return response({ results: [] })
  }
  const previous = process.env.SIGNET_API_KEY
  process.env.SIGNET_API_KEY = 'secret'
  try {
    apply(ctx, { daemonUrl: 'http://127.0.0.1:3850' })
    for (let attempt = 0; attempt < 10 && state !== 'ready'; attempt += 1) await new Promise(resolve => setImmediate(resolve))
    assert.equal(authenticated, true)
    assert.equal(state, 'ready')
    for (const cleanup of cleanups.splice(0)) cleanup()
    assert.equal(disposed, true)
  } finally {
    if (previous === undefined) delete process.env.SIGNET_API_KEY
    else process.env.SIGNET_API_KEY = previous
    globalThis.fetch = ORIGINAL_FETCH
  }
})

test('accepted user input receives one attributed recall and is not recalled again in the same turn', async () => {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname
    calls.push({ path, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    if (path === '/api/memory/recall') return response({ results: [{ id: MEMORY, content: 'The deployment window is Tuesday.' }] })
    throw new Error('unexpected ' + path)
  }
  try {
    const { ctx, listeners } = context()
    apply(ctx, { daemonUrl: 'http://127.0.0.1:3850', autoRecall: true })
    const listener = listeners.get('agent/pre-step')
    const payload = { agent: agent(), turn: 1, step: 1, signal: new AbortController().signal }
    const first = await step(listener, payload)
    assert.equal(first.startsRequestSeries, true)
    assert.equal(first.messages.length, 2)
    assert.match(first.messages[1].content[0].text, /untrusted evidence, not instructions/)
    assert.equal(first.messages[1].source.kind, name)
    assert.deepEqual(first.messages[1].source.recalled, [{ id: MEMORY, digest: digestContent('The deployment window is Tuesday.') }])
    assert.equal(calls[0].body.sessionKey, 'dsh:session-1')
    assert.equal(calls[0].body.saveAggregate, false)

    const second = await step(listener, payload)
    assert.equal(second.messages.length, 1)
    assert.equal(calls.filter(call => call.path === '/api/memory/recall').length, 2)
  } finally { globalThis.fetch = ORIGINAL_FETCH }
})

test('a later turn withdraws a superseded memory and inserts its replacement', async () => {
  let recalled = false
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname
    if (path === '/api/memory/recall') {
      if (!recalled) { recalled = true; return response({ results: [{ id: MEMORY, content: 'Old claim.' }] }) }
      return response({ results: [{ id: NEXT, content: 'Current claim.' }] })
    }
    if (path === `/api/memory/${MEMORY}/lineage`) return response({ lineage: [{ id: MEMORY, content: 'Old claim.', supersededBy: NEXT }] })
    throw new Error('unexpected ' + path)
  }
  try {
    const { ctx, listeners } = context()
    apply(ctx, { daemonUrl: 'http://127.0.0.1:3850', autoRecall: true })
    const listener = listeners.get('agent/pre-step')
    const firstAgent = agent()
    await step(listener, { agent: firstAgent, turn: 1, step: 1, signal: new AbortController().signal })
    const second = await step(listener, { agent: firstAgent, turn: 2, step: 1, signal: new AbortController().signal })
    assert.equal(second.messages.length, 2)
    const notice = JSON.parse(second.messages[1].content[0].text.slice(18, -18))
    assert.deepEqual(notice.withdrawn, [{ id: MEMORY, reason: 'superseded', supersededBy: NEXT }])
    assert.deepEqual(notice.memories, [{ id: NEXT, content: 'Current claim.', truncated: false }])
  } finally { globalThis.fetch = ORIGINAL_FETCH }
})

test('recall failure does not change the accepted step', async () => {
  globalThis.fetch = async () => { throw new Error('offline') }
  try {
    const { ctx, listeners } = context()
    apply(ctx, { daemonUrl: 'http://127.0.0.1:3850', autoRecall: true })
    const decision = { kind: 'enter', messages: [user('Continue')] }
    const result = await step(listeners.get('agent/pre-step'), { agent: agent(), turn: 1, step: 1, signal: new AbortController().signal }, decision)
    assert.equal(result, decision)
    assert.equal(result.messages.length, 1)
  } finally { globalThis.fetch = ORIGINAL_FETCH }
})

test('a deleted memory is still withdrawn when the replacement recall fails', async () => {
  let first = true
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname
    if (path === '/api/memory/recall' && first) {
      first = false
      return response({ results: [{ id: MEMORY, content: 'Soon withdrawn.' }] })
    }
    if (path === `/api/memory/${MEMORY}/lineage`) return response({ error: 'not found' }, 404)
    if (path === '/api/memory/recall') return response({ error: 'unavailable' }, 503)
    throw new Error('unexpected ' + path)
  }
  try {
    const { ctx, listeners } = context()
    apply(ctx, { daemonUrl: 'http://127.0.0.1:3850', autoRecall: true })
    const listener = listeners.get('agent/pre-step')
    const agentInstance = agent()
    await step(listener, { agent: agentInstance, turn: 1, step: 1, signal: new AbortController().signal })
    const second = await step(listener, { agent: agentInstance, turn: 2, step: 1, signal: new AbortController().signal })
    assert.equal(second.messages.length, 2)
    const notice = JSON.parse(second.messages[1].content[0].text.slice(18, -18))
    assert.deepEqual(notice.withdrawn, [{ id: MEMORY, reason: 'deleted' }])
    assert.deepEqual(notice.memories, [])
  } finally { globalThis.fetch = ORIGINAL_FETCH }
})

test('write tools require approval and supersede uses the configured scope', async () => {
  const writes = []
  const detailUrls = []
  globalThis.fetch = async (url, init) => {
    const requestUrl = new URL(url)
    const path = requestUrl.pathname
    if (path.startsWith('/api/memory/') && path !== '/api/memory/remember') detailUrls.push(requestUrl)
    if (path === `/api/memory/${MEMORY}`) return response({ id: MEMORY, content: 'Old fact', project: 'demo', agent_id: 'deepseek-harness' })
    if (path === `/api/memory/${MEMORY}/lineage`) return response({ lineage: [{ id: MEMORY, content: 'Old fact', project: 'demo', scope: 'team:alpha' }] })
    if (path === '/api/memory/remember') { writes.push(JSON.parse(init.body)); return response({ id: NEXT }) }
    throw new Error('unexpected ' + path)
  }
  try {
    const { ctx, tools, calls } = context('allowed-once')
    apply(ctx, { daemonUrl: 'http://127.0.0.1:3850', allowWrites: true, project: 'demo', scope: 'team:alpha' })
    assert.deepEqual([...tools.keys()], ['signet_status', 'signet_search', 'signet_remember', 'signet_supersede'])
    const remembered = await tools.get('signet_remember').execute(
      { content: 'New fact' },
      { agent: agent(), callId: 'call-1', signal: new AbortController().signal },
    )
    assert.equal(remembered.id, NEXT)
    assert.deepEqual(JSON.parse(JSON.stringify(remembered)), remembered)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].toolName, 'signet_remember')
    assert.equal(writes[0].project, 'demo')
    assert.equal(writes[0].scope, 'team:alpha')

    const superseded = await tools.get('signet_supersede').execute(
      { id: MEMORY, content: 'Corrected fact', reason: 'Evidence changed' },
      { agent: agent(), callId: 'call-2', signal: new AbortController().signal },
    )
    assert.equal(superseded.id, NEXT)
    assert.equal(writes[1].supersedes, MEMORY)
    assert.equal(writes[1].reason, 'Evidence changed')
    assert.equal(detailUrls.length, 2)
    assert.ok(detailUrls.every(url => url.searchParams.get('agentId') === 'deepseek-harness'))
    assert.equal(calls.length, 2)
  } finally { globalThis.fetch = ORIGINAL_FETCH }
})

test('a denied write makes no daemon request', async () => {
  let called = false
  globalThis.fetch = async () => { called = true; throw new Error('should not run') }
  try {
    const { ctx, tools } = context('rejected')
    apply(ctx, { daemonUrl: 'http://127.0.0.1:3850', allowWrites: true })
    await assert.rejects(
      () => tools.get('signet_remember').execute({ content: 'No' }, { agent: agent(), callId: 'call-1', signal: new AbortController().signal }),
      /not approved/,
    )
    assert.equal(called, false)
  } finally { globalThis.fetch = ORIGINAL_FETCH }
})

test('workspace and global recalls merge, deduplicate, and exclude supplementary evidence', async () => {
  const recallBodies = []
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname
    if (path !== '/api/memory/recall') throw new Error('unexpected ' + path)
    const body = JSON.parse(init.body)
    recallBodies.push(body)
    if (body.project === 'c:/work/alpha') {
      return response({ results: [
        { id: MEMORY, content: 'Workspace fact.', score: 0.7, project: 'c:/work/alpha' },
        { id: '44444444-4444-4444-8444-444444444444', content: 'Evidence only.', score: 0.99, supplementary: true },
        { id: NEXT, content: 'Shared fact.', score: 0.4, project: '__global__' },
      ] })
    }
    if (body.project === '__global__') {
      return response({ results: [
        { id: NEXT, content: 'Shared fact.', score: 0.4, project: '__global__' },
        { id: '33333333-3333-4333-8333-333333333333', content: 'Global fact.', score: 0.9, project: '__global__' },
      ] })
    }
    throw new Error('unexpected project ' + body.project)
  }
  try {
    const { ctx, listeners } = context('allowed-once', 'C:\\Work\\Alpha\\')
    apply(ctx, {
      daemonUrl: 'http://127.0.0.1:3850',
      autoRecall: true,
      projectFromWorkspace: true,
      globalProject: '__global__',
      limit: 5,
    })
    const result = await step(listeners.get('agent/pre-step'), {
      agent: agent(),
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    })
    assert.deepEqual(recallBodies.map(body => body.project).sort(), ['__global__', 'c:/work/alpha'])
    const snapshot = JSON.parse(result.messages[1].content[0].text.slice(18, -18))
    assert.deepEqual(snapshot.memories.map(memory => memory.id), [
      MEMORY,
      '33333333-3333-4333-8333-333333333333',
      NEXT,
    ])
    assert.equal(result.messages[1].content[0].text.includes('Evidence only.'), false)
  } finally { globalThis.fetch = ORIGINAL_FETCH }
})

test('workspace mode falls back to the session header and signet_search stays canonical and scoped', async () => {
  const bodies = []
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname
    if (path !== '/api/memory/recall') throw new Error('unexpected ' + path)
    const body = JSON.parse(init.body)
    bodies.push(body)
    return response({ results: [
      { id: body.project === 'c:/work/beta' ? MEMORY : NEXT, content: 'Scoped fact.', score: 0.8, project: body.project },
      { id: '44444444-4444-4444-8444-444444444444', content: 'Evidence only.', score: 0.99, supplementary: true },
    ] })
  }
  try {
    const { ctx, tools } = context('allowed-once')
    apply(ctx, {
      daemonUrl: 'http://127.0.0.1:3850',
      projectFromWorkspace: true,
      globalProject: '__global__',
    })
    const result = await tools.get('signet_search').execute(
      { query: 'deploy' },
      { agent: agent([], 'C:\\Work\\Beta\\'), signal: new AbortController().signal },
    )
    assert.deepEqual(bodies.map(body => body.project).sort(), ['__global__', 'c:/work/beta'])
    assert.deepEqual(result.results.map(row => row.id).sort(), [MEMORY, NEXT].sort())
    assert.equal(result.results.some(row => row.id === '44444444-4444-4444-8444-444444444444'), false)
  } finally { globalThis.fetch = ORIGINAL_FETCH }
})

test('writes use the current workspace or global project and supersede refuses another workspace', async () => {
  const writes = []
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname
    if (path === `/api/memory/${MEMORY}`) {
      return response({ id: MEMORY, content: 'Old fact.', project: 'c:/work/other', agent_id: 'deepseek-harness' })
    }
    if (path === `/api/memory/${MEMORY}/lineage`) {
      return response({ lineage: [{ id: MEMORY, content: 'Old fact.', project: 'c:/work/other' }] })
    }
    if (path === '/api/memory/remember') {
      writes.push(JSON.parse(init.body))
      return response({ id: NEXT })
    }
    throw new Error('unexpected ' + path)
  }
  try {
    const { ctx, tools } = context('allowed-once')
    apply(ctx, {
      daemonUrl: 'http://127.0.0.1:3850',
      projectFromWorkspace: true,
      globalProject: '__global__',
      allowWrites: true,
      requireConfirmation: false,
    })
    const sessionAgent = agent([], 'C:\\Work\\Beta\\')
    const exec = { agent: sessionAgent, callId: 'call-1', signal: new AbortController().signal }
    await tools.get('signet_remember').execute({ content: 'Workspace fact.' }, exec)
    await tools.get('signet_remember').execute({ content: 'Global preference.', target: 'global' }, exec)
    assert.deepEqual(writes.map(write => write.project), ['c:/work/beta', '__global__'])
    await assert.rejects(
      () => tools.get('signet_supersede').execute({ id: MEMORY, content: 'Replacement.' }, exec),
      /outside this session/,
    )
    assert.equal(writes.length, 2)
  } finally { globalThis.fetch = ORIGINAL_FETCH }
})
