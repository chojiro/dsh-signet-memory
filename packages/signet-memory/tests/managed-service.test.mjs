import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import {
  MANAGED_SIGNET_KEY_REF,
  SIGNET_SERVICE_LICENSE,
  createManagedSignetController,
  managedSignetClient,
  readPinnedManagedSignetManifest,
  resolveManagedDshHome,
} from '../lib/managed-service.js'
import { readManagedConfig } from '../lib/signet.js'

const API_KEY = 'managed-secret-key-do-not-store-in-settings'

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function createFakeSubprocess() {
  const calls = []
  const children = []
  let nextPid = 7000
  const subprocess = {
    spawn(spec) {
      calls.push(spec)
      const control = new PassThrough()
      const input = new PassThrough()
      const completion = Promise.withResolvers()
      const waiters = new Set()
      const state = { spec, exited: false, control, input, terminated: 0 }
      const port = Number(spec.argv[spec.argv.indexOf('--port') + 1])
      const workspace = spec.argv[spec.argv.indexOf('--path') + 1]
      const token = `control-token-${calls.length}`
      const exit = (exitCode, signal = null) => {
        if (state.exited) return
        state.exited = true
        completion.resolve({ exitCode, signal })
        for (const finish of [...waiters]) finish()
        waiters.clear()
      }
      state.exit = exit
      let buffered = ''
      input.on('data', chunk => {
        buffered += chunk.toString('utf8')
        let newline = buffered.indexOf('\n')
        while (newline >= 0) {
          const line = buffered.slice(0, newline)
          buffered = buffered.slice(newline + 1)
          let message
          try {
            message = JSON.parse(line)
          } catch {
            newline = buffered.indexOf('\n')
            continue
          }
          if (message?.protocol === 1 && message.command === 'shutdown' && message.controlToken === token) {
            exit(0)
          }
          newline = buffered.indexOf('\n')
        }
      })
      input.on('error', () => {})
      control.on('error', () => {})
      state.handle = {
        stdin: input,
        stdout: undefined,
        stderr: undefined,
        control,
        collected: {},
        done: completion.promise,
        terminate() {
          state.terminated += 1
          exit(null, 'SIGTERM')
        },
        waitForExit(signal) {
          if (state.exited) return Promise.resolve(true)
          return new Promise(resolveWait => {
            let settled = false
            const finish = value => {
              if (settled) return
              settled = true
              waiters.delete(finish)
              signal?.removeEventListener('abort', onAbort)
              resolveWait(value)
            }
            const onAbort = () => finish(false)
            if (signal?.aborted) {
              finish(false)
              return
            }
            waiters.add(finish)
            signal?.addEventListener('abort', onAbort, { once: true })
          })
        },
      }
      children.push(state)
      queueMicrotask(() => {
        if (state.exited) return
        control.write(`${JSON.stringify({
          protocol: 1,
          event: 'listening',
          pid: nextPid++,
          workspace,
          endpoint: `http://127.0.0.1:${port}`,
          controlToken: token,
        })}\n`)
      })
      return state.handle
    },
  }
  return { subprocess, calls, children }
}

function createFakeFetch() {
  const calls = []
  const state = { failRecall: false }
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname
    calls.push({ path, url: String(url), init })
    if (path === '/api/auth/login') return jsonResponse({ token: 'admin-session-token' })
    if (path === '/api/auth/api-keys') {
      assert.equal(init.headers.authorization, 'Bearer admin-session-token')
      return jsonResponse({ apiKey: { key: API_KEY, id: 'key-1' } })
    }
    if (path === '/api/memory/recall') {
      if (state.failRecall) return jsonResponse({ error: 'not ready' }, 503)
      return jsonResponse({ results: [] })
    }
    return jsonResponse({ error: 'not found' }, 404)
  }
  return { fetchImpl, calls, state }
}

function createFakeCredentials() {
  const store = new Map()
  return {
    store,
    credentials: {
      async resolve(ref) {
        const value = store.get(ref)
        return value === undefined ? undefined : { value, source: 'file' }
      },
      async set(ref, value) {
        store.set(ref, value)
      },
    },
  }
}

function manifestFor() {
  return {
    schemaVersion: 1,
    version: '9.9.9-test.1',
    url: 'https://github.com/chojiro/signetai/releases/download/v9.9.9/signet-test.exe',
    size: 42,
    sha256: 'b'.repeat(64),
  }
}

async function waitFor(condition, label = 'condition', timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await condition()) return
    await new Promise(resolveWait => setTimeout(resolveWait, 5))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function harness(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'signet-managed-service-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fakeSubprocess = createFakeSubprocess()
  const fakeFetch = createFakeFetch()
  const fakeCredentials = createFakeCredentials()
  const downloadCalls = []
  const initializeCalls = []
  let nextPort = 46100
  const readiness = []
  let readyCalls = 0
  const download = async ({ manifest, componentDirectory }) => {
    downloadCalls.push({ manifest, componentDirectory })
    const directory = join(componentDirectory, 'signet', manifest.version)
    await mkdir(directory, { recursive: true })
    const executable = join(directory, process.platform === 'win32' ? 'signet.exe' : 'signet')
    await writeFile(executable, 'fake executable')
    return { executable, version: manifest.version, sha256: manifest.sha256, size: manifest.size }
  }
  const initializeWorkspace = async ({ executable, workspace }) => {
    initializeCalls.push({ executable, workspace })
    await mkdir(workspace, { recursive: true })
    await writeFile(join(workspace, 'agent.yaml'), 'auth:\n  mode: team\nupdates:\n  auto_install: false\n')
    return { workspace, initialized: true }
  }
  const controller = createManagedSignetController({
    dshHome: root,
    settings: readManagedConfig({ agentId: 'test-agent' }),
    manifest: manifestFor(),
    getSubprocess: () => fakeSubprocess.subprocess,
    getCredentials: () => fakeCredentials.credentials,
    fetchImpl: fakeFetch.fetchImpl,
    download,
    initializeWorkspace,
    allocatePort: async () => nextPort++,
    onReadiness: value => readiness.push(value),
    onReady: () => { readyCalls += 1 },
    healthIntervalMs: 0,
    readyTimeoutMs: 2_000,
    startupTimeoutMs: 1_000,
    shutdownTimeoutMs: 500,
    graceMs: 500,
    retryDelayMs: 1,
    maxRestarts: 2,
    platform: 'win32',
    arch: 'x64',
    ...options,
  })
  return {
    root, controller, fakeSubprocess, fakeFetch, fakeCredentials, downloadCalls, initializeCalls,
    readiness, readyCalls: () => readyCalls, manifest: manifestFor(),
  }
}

test('managed setup stays disabled and downloads or starts nothing before the user chooses it', async t => {
  const h = await harness(t)
  t.after(() => h.controller.stop())
  assert.equal(h.controller.snapshot().loaded, false)
  await h.controller.init()
  const snapshot = h.controller.snapshot()
  assert.equal(snapshot.state, 'disabled')
  assert.equal(snapshot.enabled, false)
  assert.equal(snapshot.loaded, true)
  assert.equal(snapshot.supported, true)
  assert.equal(snapshot.manifest.version, '9.9.9-test.1')
  assert.equal(snapshot.manifest.size, 42)
  assert.equal(snapshot.manifest.sha256, 'b'.repeat(64))
  assert.equal(snapshot.manifest.license, SIGNET_SERVICE_LICENSE)
  assert.equal(snapshot.manifest.source, 'https://github.com/chojiro/signetai')
  assert.equal(h.downloadCalls.length, 0)
  assert.equal(h.initializeCalls.length, 0)
  assert.equal(h.fakeSubprocess.calls.length, 0)
  assert.equal(h.fakeCredentials.store.size, 0)
  assert.equal(h.controller.getClient(), undefined)
  await assert.rejects(async () => managedSignetClient(h.controller).recall('q', 's'), /not ready/i)
})

test('explicit managed setup downloads, initializes, bootstraps a credential-only key, starts, and resumes', async t => {
  const h = await harness(t)
  t.after(() => h.controller.stop())
  await h.controller.init()
  await h.controller.setup()
  const snapshot = h.controller.snapshot()
  assert.equal(snapshot.state, 'ready', snapshot.error ?? '')
  assert.equal(snapshot.enabled, true)
  assert.equal(snapshot.error, null)
  assert.equal(h.initializeCalls.length, 1)
  assert.equal(h.initializeCalls[0].workspace, snapshot.workspace)
  assert.equal(snapshot.workspace, join(h.root, 'signet-memory', 'workspace'))
  assert.equal(snapshot.componentDirectory, join(h.root, 'components'))
  assert.equal(h.downloadCalls[0].componentDirectory, join(h.root, 'components'))
  assert.equal(h.fakeCredentials.store.get(MANAGED_SIGNET_KEY_REF), API_KEY)
  assert.equal(h.readyCalls(), 1)
  assert.ok(h.readiness.includes('starting'))
  assert.equal(h.readiness.at(-1), 'ready')

  const saved = JSON.parse(await readFile(join(h.root, 'signet-memory', 'managed.json'), 'utf8'))
  assert.deepEqual(saved, { schemaVersion: 1, enabled: true, agentId: 'test-agent' })
  assert.equal(JSON.stringify(snapshot).includes(API_KEY), false)
  assert.equal(JSON.stringify(saved).includes(API_KEY), false)

  const daemonSpawns = h.fakeSubprocess.calls
  assert.equal(daemonSpawns.length, 2)
  const [bootstrapSpec, startSpec] = daemonSpawns
  assert.equal(bootstrapSpec.env.SIGNET_ADMIN_USERNAME.startsWith('dsh-'), true)
  assert.equal(typeof bootstrapSpec.env.SIGNET_ADMIN_PASSWORD, 'string')
  assert.equal(bootstrapSpec.env.SIGNET_ADMIN_PASSWORD.length >= 32, true)
  assert.equal(bootstrapSpec.env.SIGNET_TELEMETRY_OPTOUT, '1')
  assert.equal(startSpec.env.SIGNET_ADMIN_USERNAME, undefined)
  assert.equal(startSpec.env.SIGNET_ADMIN_PASSWORD, undefined)
  assert.equal(startSpec.env.SIGNET_TELEMETRY_OPTOUT, '1')
  for (const spec of daemonSpawns) {
    assert.equal(spec.argv[1], 'daemon')
    assert.equal(spec.argv[2], 'run')
    assert.equal(spec.argv[spec.argv.indexOf('--path') + 1], snapshot.workspace)
    assert.equal(spec.cwd, snapshot.workspace)
  }
  assert.equal(h.fakeSubprocess.calls.some(spec => JSON.stringify(spec).includes(API_KEY)), false)
  const readinessCalls = h.fakeFetch.calls.filter(call => call.path === '/api/memory/recall')
  assert.ok(readinessCalls.length > 0)
  assert.ok(readinessCalls.every(call => call.init.headers.authorization === `Bearer ${API_KEY}`))

  // The running service is supervised and stopped with the plugin lifecycle.
  const running = h.fakeSubprocess.children.at(-1)
  assert.equal(running.exited, false)
  await h.controller.stop()
  assert.equal(running.exited, true)
  assert.equal(JSON.parse(await readFile(join(h.root, 'signet-memory', 'managed.json'), 'utf8')).enabled, true)
  await assert.rejects(() => stat(join(h.root, 'signet-memory', 'owner.json')), error => error.code === 'ENOENT')
  assert.equal(h.controller.getClient(), undefined)

  // A new plugin lifetime with the same DSH home reuses the workspace and starts again.
  const second = createManagedSignetController({
    dshHome: h.root,
    settings: readManagedConfig({ agentId: 'test-agent' }),
    manifest: manifestFor(),
    getSubprocess: () => h.fakeSubprocess.subprocess,
    getCredentials: () => h.fakeCredentials.credentials,
    fetchImpl: h.fakeFetch.fetchImpl,
    download: async () => ({ executable: join(h.root, 'components', 'signet', '9.9.9-test.1', 'signet.exe'), version: '9.9.9-test.1', sha256: 'b'.repeat(64), size: 42 }),
    initializeWorkspace: async () => { throw new Error('an initialized workspace must be reused') },
    allocatePort: async () => 46200,
    onReadiness: () => {},
    healthIntervalMs: 0,
    readyTimeoutMs: 2_000,
    startupTimeoutMs: 1_000,
    shutdownTimeoutMs: 500,
    graceMs: 500,
    platform: 'win32',
    arch: 'x64',
  })
  t.after(() => second.stop())
  await second.init()
  await waitFor(() => second.snapshot().state === 'ready', 'resumed service ready')
  assert.equal(second.snapshot().enabled, true)
  assert.equal(h.initializeCalls.length, 1)
  assert.equal(h.fakeSubprocess.calls.length, 3)
})

test('a download failure reports a clear error and installs, initializes, bootstraps, or starts nothing', async t => {
  const h = await harness(t, {
    download: async () => { throw new Error('HTTP 404 from the pinned release') },
  })
  t.after(() => h.controller.stop())
  await h.controller.init()
  await h.controller.setup()
  const snapshot = h.controller.snapshot()
  assert.equal(snapshot.state, 'unavailable')
  assert.equal(snapshot.enabled, false)
  assert.match(snapshot.error, /could not be downloaded and verified/)
  assert.match(snapshot.error, /Nothing was installed or started/)
  assert.match(snapshot.error, /HTTP 404/)
  assert.equal(h.downloadCalls.length, 0)
  assert.equal(h.initializeCalls.length, 0)
  assert.equal(h.fakeSubprocess.calls.length, 0)
  assert.equal(h.fakeCredentials.store.size, 0)
  assert.equal(h.readiness.at(-1), 'unavailable')
  await assert.rejects(() => stat(join(h.root, 'signet-memory', 'managed.json')), error => error.code === 'ENOENT')
})

test('a child exit recovers with bounded retries and then reports unavailable', async t => {
  const h = await harness(t)
  t.after(() => h.controller.stop())
  await h.controller.init()
  await h.controller.setup()
  assert.equal(h.controller.snapshot().state, 'ready')
  assert.equal(h.fakeSubprocess.calls.length, 2)

  // First two exits restart; the third exceeds maxRestarts=2.
  for (let exit = 1; exit <= 2; exit += 1) {
    const child = h.fakeSubprocess.children.at(-1)
    child.exit(1)
    await waitFor(() => h.fakeSubprocess.calls.length === 2 + exit && h.controller.snapshot().state === 'ready', `restart ${exit}`)
    assert.equal(h.readiness.at(-1), 'ready')
  }
  h.fakeSubprocess.children.at(-1).exit(1)
  await waitFor(() => h.controller.snapshot().state === 'unavailable', 'retry exhaustion')
  assert.match(h.controller.snapshot().error, /stopped restarting after 2 attempts/)
  assert.equal(h.fakeSubprocess.calls.length, 4)
  assert.equal(h.controller.getClient(), undefined)
  assert.equal(h.readiness.at(-1), 'unavailable')
})

test('a second controller on the same DSH home does not start a duplicate owner', async t => {
  const h = await harness(t)
  t.after(() => h.controller.stop())
  await h.controller.init()
  await h.controller.setup()
  assert.equal(h.controller.snapshot().state, 'ready')
  const spawns = h.fakeSubprocess.calls.length

  const second = createManagedSignetController({
    dshHome: h.root,
    settings: readManagedConfig({ agentId: 'test-agent' }),
    manifest: manifestFor(),
    getSubprocess: () => h.fakeSubprocess.subprocess,
    getCredentials: () => h.fakeCredentials.credentials,
    fetchImpl: h.fakeFetch.fetchImpl,
    download: async () => { throw new Error('the second owner must not download') },
    initializeWorkspace: async () => { throw new Error('the second owner must not initialize') },
    allocatePort: async () => 46250,
    onReadiness: () => {},
    healthIntervalMs: 0,
    platform: 'win32',
    arch: 'x64',
  })
  t.after(() => second.stop())
  await second.init()
  assert.equal(second.snapshot().state, 'unavailable')
  assert.match(second.snapshot().error, /Another DSH host or plugin instance already owns/)
  assert.equal(h.fakeSubprocess.calls.length, spawns)
  assert.equal(second.getClient(), undefined)
})

test('health checks move a running service between ready and unavailable without restarting it', async t => {
  const h = await harness(t, { healthIntervalMs: 15 })
  t.after(() => h.controller.stop())
  await h.controller.init()
  await h.controller.setup()
  assert.equal(h.controller.snapshot().state, 'ready')
  const spawns = h.fakeSubprocess.calls.length
  h.fakeFetch.state.failRecall = true
  await waitFor(() => h.controller.snapshot().state === 'unavailable', 'health failure')
  assert.match(h.controller.snapshot().error, /did not answer its readiness check/)
  h.fakeFetch.state.failRecall = false
  await waitFor(() => h.controller.snapshot().state === 'ready', 'health recovery')
  assert.equal(h.fakeSubprocess.calls.length, spawns)
})

test('rejects an unsupported platform and resolves DSH_HOME with the documented fallback', async t => {
  const h = await harness(t, { platform: 'darwin', arch: 'arm64' })
  t.after(() => h.controller.stop())
  await h.controller.init()
  await h.controller.setup()
  assert.equal(h.controller.snapshot().state, 'unavailable')
  assert.match(h.controller.snapshot().error, /Windows x64/)
  assert.equal(h.downloadCalls.length, 0)

  const home = join(tmpdir(), 'fake-signet-home')
  assert.equal(resolveManagedDshHome({ DSH_HOME: ` ${join(home, 'dsh-home')} ` }, home), join(home, 'dsh-home'))
  assert.equal(resolveManagedDshHome({}, home), join(home, '.dsh'))
  assert.equal(resolveManagedDshHome({ DSH_HOME: '~/custom' }, home), join(home, 'custom'))
})

test('the pinned manifest is published for Windows x64 with exact facts', async () => {
  const manifest = readPinnedManagedSignetManifest()
  assert.equal(manifest.version, '1.0.1-dsh.2')
  assert.equal(manifest.size, 274707456)
  assert.equal(manifest.sha256, 'bbcedd76413a933715983939421022aea643f1e13b6c729c98d3154442f9d5f8')
  assert.equal(manifest.url, 'https://github.com/chojiro/signetai/releases/download/dsh-a11y-signet-1.0.1.2/signet-win32-x64.exe')
})
