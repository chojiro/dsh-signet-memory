import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../index.js'

const PACKAGE = '@agent-interop/signet-memory'
const ROUTE = '/api/signet-memory/managed'
const ORIGINAL_FETCH = globalThis.fetch

function createHost(options = {}) {
  const state = {
    readiness: undefined,
    readinessHistory: [],
    readinessDisposed: false,
    route: undefined,
    routeDisposed: false,
    tools: new Map(),
    listeners: new Map(),
    effects: [],
  }
  const services = {
    pluginManager: {
      registerFeatureReadiness(name, initial) {
        assert.equal(name, PACKAGE)
        state.readiness = initial
        state.readinessHistory.push(initial)
        return {
          update(next) {
            state.readiness = next
            state.readinessHistory.push(next)
          },
          dispose() {
            state.readinessDisposed = true
          },
        }
      },
    },
    connection: {
      fetch: {
        register(route) {
          state.route = route
          return async () => {
            state.routeDisposed = true
          }
        },
      },
    },
    subprocess: options.subprocess ?? { spawn() { throw new Error('unexpected subprocess spawn') } },
    credentials: options.credentials ?? {
      async resolve() { return undefined },
      async set() {},
    },
  }
  const ctx = {
    tools: {
      register(definition) {
        state.tools.set(definition.name, definition)
        return () => { state.tools.delete(definition.name) }
      },
    },
    on(event, listener) {
      state.listeners.set(event, listener)
      return () => { state.listeners.delete(event) }
    },
    effect(create) {
      const cleanup = create()
      state.effects.push(cleanup)
      return cleanup
    },
    get(name) {
      return services[name]
    },
  }
  return { ctx, state }
}

async function waitFor(condition, label = 'condition', timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await condition()) return
    await new Promise(resolveWait => setTimeout(resolveWait, 10))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function disposeHost(state) {
  for (const cleanup of state.effects.splice(0).reverse()) {
    if (typeof cleanup === 'function') await cleanup()
  }
}

async function withDshHome(root, fn) {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = root
  try {
    await fn()
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
}

async function readSnapshot(route) {
  const response = await route.fetch(new Request(`http://localhost${ROUTE}`, { method: 'GET' }))
  assert.equal(response.status, 200)
  return await response.json()
}

test('managed host route exposes exact service facts and requires explicit confirmation before any download', {
  skip: process.platform !== 'win32' || process.arch !== 'x64',
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'signet-managed-host-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await withDshHome(root, async () => {
    let fetchCalls = 0
    let spawnCalls = 0
    const host = createHost({
      subprocess: { spawn() { spawnCalls += 1; throw new Error('spawn must wait for a verified download') } },
      credentials: { async resolve() { return undefined }, async set() {} },
    })
    globalThis.fetch = async () => {
      fetchCalls += 1
      return new Response('missing', { status: 404 })
    }
    try {
      apply(host.ctx, {})
      assert.equal(host.state.readiness, 'needs-setup')
      assert.equal(host.state.route.path, ROUTE)
      assert.deepEqual(host.state.route.methods, ['GET', 'POST'])
      assert.equal(host.state.route.requestBody, 'buffered')

      await waitFor(async () => (await readSnapshot(host.state.route)).loaded === true, 'loaded setup snapshot')
      const snapshot = await readSnapshot(host.state.route)
      assert.equal(snapshot.mode, 'managed')
      assert.equal(snapshot.state, 'disabled')
      assert.equal(snapshot.enabled, false)
      assert.equal(snapshot.supported, true)
      assert.equal(snapshot.manifest.version, '1.0.1-dsh.2')
      assert.equal(snapshot.manifest.size, 274707456)
      assert.equal(snapshot.manifest.sha256, 'bbcedd76413a933715983939421022aea643f1e13b6c729c98d3154442f9d5f8')
      assert.equal(snapshot.manifest.license, 'Apache-2.0')
      assert.equal(snapshot.manifest.source, 'https://github.com/chojiro/signetai')
      assert.equal(snapshot.workspace, join(root, 'signet-memory', 'workspace'))

      const unconfirmed = await host.state.route.fetch(new Request(`http://localhost${ROUTE}`, { method: 'POST' }))
      assert.equal(unconfirmed.status, 400)
      assert.match((await unconfirmed.json()).error, /Confirm/)
      assert.equal(fetchCalls, 0)
      assert.equal(spawnCalls, 0)
      assert.equal(host.state.tools.size, 0)
      assert.equal(host.state.listeners.has('agent/pre-step'), false)

      const confirmed = await host.state.route.fetch(new Request(`http://localhost${ROUTE}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }),
      }))
      assert.equal(confirmed.status, 202)
      await waitFor(async () => (await readSnapshot(host.state.route)).state === 'unavailable', 'download failure state')
      const failed = await readSnapshot(host.state.route)
      assert.equal(failed.state, 'unavailable')
      assert.equal(failed.enabled, false)
      assert.match(failed.error, /could not be downloaded and verified/)
      assert.match(failed.error, /Nothing was installed or started/)
      assert.equal(host.state.tools.size, 0)
      assert.equal(host.state.listeners.has('agent/pre-step'), false)
      assert.equal(fetchCalls, 1)
      assert.equal(spawnCalls, 0)
      assert.equal(host.state.readinessHistory.includes('starting'), true)
      assert.equal(host.state.readiness, 'unavailable')
      await assert.rejects(() => stat(join(root, 'signet-memory', 'managed.json')), error => error.code === 'ENOENT')
    } finally {
      await disposeHost(host.state)
      globalThis.fetch = ORIGINAL_FETCH
    }
    assert.equal(host.state.readinessDisposed, true)
    assert.equal(host.state.routeDisposed, true)
    await assert.rejects(() => stat(join(root, 'signet-memory', 'owner.json')), error => error.code === 'ENOENT')
  })
})

test('daemonUrl keeps the explicitly labelled external mode and does not register the managed setup route', async t => {
  const host = createHost()
  globalThis.fetch = async () => new Response(JSON.stringify({ results: [] }), {
    status: 200, headers: { 'content-type': 'application/json' },
  })
  try {
    apply(host.ctx, { daemonUrl: 'http://127.0.0.1:3850' })
    assert.equal(host.state.readiness, 'starting')
    assert.equal(host.state.route, undefined)
    assert.ok(host.state.tools.has('signet_status'))
    assert.ok(host.state.tools.has('signet_search'))
  } finally {
    await disposeHost(host.state)
    globalThis.fetch = ORIGINAL_FETCH
  }
})
