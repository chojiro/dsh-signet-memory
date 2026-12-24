import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import {
  MAX_SERVICE_DOWNLOAD_BYTES,
  ManagedSignetError,
  downloadServiceExecutable,
  startManagedSignet,
  validateServiceManifest,
} from '../lib/managed-signet.js'

const WORKSPACE = resolve('fake-managed-workspace')
const EXECUTABLE = resolve('fake-managed-signet')
const PORT = 45678
const FILENAME = process.platform === 'win32' ? 'signet.exe' : 'signet'

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function validManifest(bytes) {
  return {
    schemaVersion: 1,
    version: '2.4.0',
    url: 'https://github.com/chojiro/signetai/releases/download/v2.4.0/signet-test',
    size: bytes.length,
    sha256: sha256(bytes),
  }
}

function validHandshake(overrides = {}) {
  return {
    protocol: 1,
    event: 'listening',
    pid: 4242,
    workspace: WORKSPACE,
    endpoint: `http://127.0.0.1:${PORT}`,
    controlToken: 'test-control-token-0123456789abcdefghijklmnopqrstuvwxyz',
    ...overrides,
  }
}

function streamedResponse(bytes, chunkSize = 3) {
  return new Response(new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) controller.enqueue(bytes.subarray(offset, offset + chunkSize))
      controller.close()
    },
  }), { status: 200 })
}

function createFakeChild() {
  const control = new PassThrough()
  const input = new PassThrough()
  const termination = Promise.withResolvers()
  const waiters = new Set()
  const child = {
    control,
    input,
    received: '',
    commands: [],
    terminateCalls: 0,
    exited: false,
    announce(message) {
      control.write(`${JSON.stringify(message)}\n`)
    },
    exit(outcome = { exitCode: 0, signal: null }) {
      if (child.exited) return
      child.exited = true
      termination.resolve(outcome)
      for (const notify of waiters) notify(true)
      waiters.clear()
    },
  }
  child.handle = {
    stdin: input,
    stdout: undefined,
    stderr: undefined,
    control,
    collected: {},
    done: termination.promise,
    terminate() {
      child.terminateCalls += 1
      child.exit({ exitCode: null, signal: 'SIGTERM' })
    },
    waitForExit(signal) {
      if (child.exited) return Promise.resolve(true)
      return new Promise(resolveExit => {
        let settled = false
        const onAbort = () => finish(false)
        const finish = value => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          waiters.delete(finish)
          resolveExit(value)
        }
        if (signal?.aborted) {
          resolveExit(false)
          return
        }
        waiters.add(finish)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    },
  }
  return child
}

function acceptShutdown(child, token, { honor = true } = {}) {
  let buffer = ''
  child.input.on('data', chunk => {
    const text = chunk.toString('utf8')
    child.received += text
    buffer += text
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      child.commands.push(line)
      let message
      try { message = JSON.parse(line) } catch {
        newline = buffer.indexOf('\n')
        continue
      }
      if (honor && message?.protocol === 1 && message?.command === 'shutdown' && message.controlToken === token) {
        child.exit({ exitCode: 0, signal: null })
      }
      newline = buffer.indexOf('\n')
    }
  })
}

function fakeSubprocess(configure) {
  const calls = []
  let child
  const subprocess = {
    spawn(spec) {
      calls.push(spec)
      child = createFakeChild()
      configure?.({ child, spec })
      return child.handle
    },
  }
  return { subprocess, calls, child: () => child }
}

function startWithHandshake(handshake, options = {}) {
  const fake = fakeSubprocess(({ child }) => {
    if (handshake === undefined) return
    queueMicrotask(() => {
      if (typeof handshake === 'string') child.control.write(handshake.endsWith('\n') ? handshake : `${handshake}\n`)
      else child.announce(handshake)
    })
  })
  const promise = startManagedSignet({
    executable: EXECUTABLE,
    workspace: WORKSPACE,
    port: PORT,
    subprocess: fake.subprocess,
    startupTimeoutMs: 1_000,
    shutdownTimeoutMs: 1_000,
    graceMs: 1_000,
    ...options,
  })
  return { ...fake, promise }
}

test('validates a schema-version-1 manifest without pinning a Signet version', () => {
  const manifest = validateServiceManifest({
    schemaVersion: 1,
    version: '99.0.0-future.1',
    url: 'https://github.com/chojiro/signetai/releases/download/v99.0.0/signet-test',
    size: 10,
    sha256: 'A'.repeat(64),
  })
  assert.equal(manifest.version, '99.0.0-future.1')
  assert.equal(manifest.sha256, 'a'.repeat(64))
  assert.equal(Object.isFrozen(manifest), true)

  const valid = {
    schemaVersion: 1,
    version: '1.0.1',
    url: 'https://github.com/chojiro/signetai/releases/download/v1.0.1/signet-test',
    size: 10,
    sha256: 'a'.repeat(64),
  }
  const invalid = [
    { ...valid, schemaVersion: 2 },
    { ...valid, version: 'latest' },
    { ...valid, version: '1.0' },
    { ...valid, url: 'http://github.com/chojiro/signetai/releases/download/v1.0.1/signet-test' },
    { ...valid, url: 'https://example.com/chojiro/signetai/releases/download/v1.0.1/signet-test' },
    { ...valid, url: 'https://github.com/other/signetai/releases/download/v1.0.1/signet-test' },
    { ...valid, url: 'https://github.com/Signet-AI/signetai/releases/download/v1.0.1/signet-test' },
    { ...valid, url: 'https://github.com/chojiro/signetai/releases/download/v1.0.1' },
    { ...valid, url: 'https://github.com/chojiro/signetai/releases/download/v1.0.1/signet-test?redirect=1' },
    { ...valid, url: 'https://user:pass@github.com/chojiro/signetai/releases/download/v1.0.1/signet-test' },
    { ...valid, size: 0 },
    { ...valid, size: 1.5 },
    { ...valid, size: MAX_SERVICE_DOWNLOAD_BYTES + 1 },
    { ...valid, sha256: 'abc' },
    { ...valid, sha256: 'g'.repeat(64) },
  ]
  for (const value of invalid) {
    assert.throws(
      () => validateServiceManifest(value),
      error => error instanceof ManagedSignetError && error.code === 'invalid-manifest',
    )
  }
})

test('pins the published DSH A11y Signet fork artifact', async () => {
  const manifest = validateServiceManifest(JSON.parse(await readFile(new URL('../lib/signet-service-win32-x64.json', import.meta.url), 'utf8')))
  assert.equal(manifest.version, '1.0.1-dsh.2')
  assert.equal(manifest.url, 'https://github.com/chojiro/signetai/releases/download/dsh-a11y-signet-1.0.1.2/signet-win32-x64.exe')
  assert.equal(manifest.size, 274707456)
  assert.equal(manifest.sha256, 'bbcedd76413a933715983939421022aea643f1e13b6c729c98d3154442f9d5f8')
})

test('streams a verified component executable, reuses it, and re-verifies it before reuse', async t => {
  const root = await mkdtemp(join(tmpdir(), 'signet-managed-download-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bytes = Buffer.from('#!/fake-signet\n' + 'x'.repeat(50))
  const manifest = validManifest(bytes)
  const requests = []
  const fetchImpl = async (url, init) => {
    requests.push({ url, init })
    return streamedResponse(bytes)
  }
  const result = await downloadServiceExecutable({ manifest, componentDirectory: root, fetchImpl })
  assert.equal(result.executable, join(root, 'signet', manifest.version, FILENAME))
  assert.equal(result.version, manifest.version)
  assert.equal(result.size, bytes.length)
  assert.equal(result.sha256, manifest.sha256)
  assert.deepEqual(await readFile(result.executable), bytes)
  assert.deepEqual(await readdir(join(root, 'signet', manifest.version)), [FILENAME])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, manifest.url)
  assert.equal(requests[0].init.redirect, 'manual')
  assert.equal(requests[0].init.headers['accept-encoding'], 'identity')

  const reused = await downloadServiceExecutable({
    manifest,
    componentDirectory: root,
    fetchImpl: async () => { throw new Error('verified execution must not download again') },
  })
  assert.equal(reused.executable, result.executable)

  await writeFile(result.executable, 'tampered')
  const repaired = await downloadServiceExecutable({ manifest, componentDirectory: root, fetchImpl })
  assert.equal(repaired.executable, result.executable)
  assert.deepEqual(await readFile(result.executable), bytes)
  assert.equal(requests.length, 2)
})

test('follows the fork-owned GitHub asset redirect and rejects another host before requesting it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'signet-managed-redirect-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bytes = Buffer.from('artifact bytes')
  const manifest = validManifest(bytes)
  const cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/123?token=abc'
  const requested = []
  await downloadServiceExecutable({
    manifest,
    componentDirectory: join(root, 'allowed'),
    fetchImpl: async url => {
      requested.push(url)
      if (url === manifest.url) return new Response(null, { status: 302, headers: { location: cdn } })
      return streamedResponse(bytes)
    },
  })
  assert.deepEqual(requested, [manifest.url, cdn])

  const denied = []
  await assert.rejects(
    downloadServiceExecutable({
      manifest,
      componentDirectory: join(root, 'denied'),
      fetchImpl: async url => {
        denied.push(url)
        return new Response(null, { status: 302, headers: { location: 'https://example.com/not-official' } })
      },
    }),
    error => error instanceof ManagedSignetError && error.code === 'download-failed',
  )
  assert.deepEqual(denied, [manifest.url])
  const versionDirectory = join(root, 'denied', 'signet', manifest.version)
  assert.deepEqual(await readdir(versionDirectory), [])
})

test('rejects download failures, wrong sizes, and wrong hashes and removes temporary files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'signet-managed-integrity-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bytes = Buffer.from('verified bytes')
  const manifest = validManifest(bytes)
  const wrongDigest = Buffer.from(bytes)
  wrongDigest[0] ^= 1
  const cases = [
    { directory: 'too-large', fetchImpl: async () => streamedResponse(Buffer.concat([bytes, Buffer.from('!')])), code: 'download-size' },
    { directory: 'too-small', fetchImpl: async () => streamedResponse(bytes.subarray(0, bytes.length - 1)), code: 'download-size' },
    { directory: 'wrong-hash', fetchImpl: async () => streamedResponse(wrongDigest), code: 'download-integrity' },
    { directory: 'http-error', fetchImpl: async () => new Response('missing', { status: 404 }), code: 'download-failed' },
    { directory: 'network-error', fetchImpl: async () => { throw new Error('offline') }, code: 'download-failed' },
    { directory: 'declared-size', fetchImpl: async () => new Response(streamedResponse(bytes).body, { status: 200, headers: { 'content-length': String(bytes.length + 1) } }), code: 'download-size' },
  ]
  for (const item of cases) {
    const componentDirectory = join(root, item.directory)
    await assert.rejects(
      downloadServiceExecutable({ manifest, componentDirectory, fetchImpl: item.fetchImpl }),
      error => error instanceof ManagedSignetError && error.code === item.code,
      item.directory,
    )
    const versionDirectory = join(componentDirectory, 'signet', manifest.version)
    assert.deepEqual(await readdir(versionDirectory), [], item.directory)
    await assert.rejects(stat(join(versionDirectory, FILENAME)), error => error.code === 'ENOENT', item.directory)
  }
})

test('starts with the foreground command, validates the handshake, and shuts down with the authenticated token', async () => {
  const token = 'test-token-0123456789abcdefghijklmnopqrstuvwxyz'
  let child
  const fake = fakeSubprocess(context => {
    child = context.child
    queueMicrotask(() => child.announce(validHandshake({ controlToken: token })))
    acceptShutdown(child, token)
  })
  const handle = await startManagedSignet({
    executable: EXECUTABLE,
    workspace: WORKSPACE,
    port: PORT,
    subprocess: fake.subprocess,
    startupTimeoutMs: 1_000,
    shutdownTimeoutMs: 500,
    graceMs: 200,
  })
  assert.equal(fake.calls.length, 1)
  const spec = fake.calls[0]
  assert.deepEqual(spec.argv, [EXECUTABLE, 'daemon', 'run', '--path', WORKSPACE, '--port', String(PORT), '--ready-fd', '7'])
  assert.equal(spec.cwd, WORKSPACE)
  assert.equal(spec.stdio.stdin, 'pipe')
  assert.equal(spec.stdio.control, 'pipe')
  assert.ok(spec.stdio.stdout.maxBytes > 0)
  assert.ok(spec.stdio.stderr.maxBytes > 0)
  assert.equal(spec.graceMs, 200)
  assert.equal(spec.env.SIGNET_DAEMON_ENTRYPOINT, undefined)
  assert.equal(spec.env.SIGNET_DAEMON_READY_FD, undefined)

  assert.equal(handle.endpoint, `http://127.0.0.1:${PORT}`)
  assert.equal(handle.workspace, WORKSPACE)
  assert.equal(handle.port, PORT)
  assert.equal(handle.pid, 4242)
  assert.equal(Object.hasOwn(handle, 'controlToken'), false)
  assert.equal(JSON.stringify(handle).includes(token), false)

  child.input.write(`${JSON.stringify({ protocol: 1, command: 'shutdown', controlToken: 'wrong' })}\n`)
  await new Promise(resolveWait => setTimeout(resolveWait, 10))
  assert.equal(child.exited, false)

  const result = await handle.stop()
  assert.deepEqual(result, { graceful: true })
  assert.equal(child.terminateCalls, 0)
  assert.equal(child.commands.length, 2)
  assert.deepEqual(JSON.parse(child.commands[1]), { protocol: 1, command: 'shutdown', controlToken: token })
  assert.equal(handle.stop(), handle.stop())
  assert.equal(child.control.destroyed, true)
  assert.equal(child.input.destroyed, true)
})

test('rejects malformed or mismatched listening handshakes and cleans up the child', async () => {
  const cases = [
    { name: 'invalid JSON', handshake: '{"protocol":1,', pattern: /JSON/ },
    { name: 'wrong protocol', handshake: validHandshake({ protocol: 2 }), pattern: /protocol/ },
    { name: 'wrong event', handshake: validHandshake({ event: 'ready' }), pattern: /event/ },
    { name: 'wrong workspace', handshake: validHandshake({ workspace: resolve('some-other-workspace') }), pattern: /workspace/ },
    { name: 'wrong port', handshake: validHandshake({ endpoint: `http://127.0.0.1:${PORT + 1}` }), pattern: /port/ },
    { name: 'non-loopback endpoint', handshake: validHandshake({ endpoint: `http://192.0.2.10:${PORT}` }), pattern: /loopback/ },
    { name: 'missing token', handshake: validHandshake({ controlToken: '' }), pattern: /controlToken/ },
    { name: 'invalid pid', handshake: validHandshake({ pid: 0 }), pattern: /pid/ },
    { name: 'oversized line', handshake: 'x'.repeat(17 * 1024), pattern: /exceeded/ },
  ]
  for (const item of cases) {
    const { child, promise } = startWithHandshake(item.handshake)
    await assert.rejects(
      promise,
      error => error instanceof ManagedSignetError && error.code === 'handshake-invalid' && item.pattern.test(error.message),
      item.name,
    )
    assert.ok(child().terminateCalls > 0, item.name)
    assert.equal(child().control.destroyed, true, item.name)
    assert.equal(child().input.destroyed, true, item.name)
  }
})

test('times out without a listening handshake and terminates the child', async () => {
  const { child, promise } = startWithHandshake(undefined, { startupTimeoutMs: 30 })
  await assert.rejects(promise, error => error instanceof ManagedSignetError && error.code === 'handshake-timeout')
  assert.ok(child().terminateCalls >= 1)
  assert.equal(child().control.destroyed, true)
  assert.equal(child().input.destroyed, true)
})

test('cancels a pending start through its AbortSignal without spawning after a pre-abort', async () => {
  const controller = new AbortController()
  let child
  const fake = fakeSubprocess(context => {
    child = context.child
    setTimeout(() => controller.abort(), 10)
  })
  const promise = startManagedSignet({
    executable: EXECUTABLE,
    workspace: WORKSPACE,
    port: PORT,
    subprocess: fake.subprocess,
    startupTimeoutMs: 1_000,
    graceMs: 100,
    signal: controller.signal,
  })
  await assert.rejects(promise, error => error.name === 'AbortError')
  assert.equal(fake.calls.length, 1)
  assert.ok(child.terminateCalls >= 1)
  assert.equal(child.control.destroyed, true)
  assert.equal(child.input.destroyed, true)

  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(
    startManagedSignet({ executable: EXECUTABLE, workspace: WORKSPACE, port: PORT, subprocess: fake.subprocess, signal: aborted.signal }),
    error => error.name === 'AbortError',
  )
  assert.equal(fake.calls.length, 1)
})

test('reports unavailable when the executable or provider lacks the foreground contract', async () => {
  let child
  const fake = fakeSubprocess(context => {
    child = context.child
    queueMicrotask(() => context.child.exit({ exitCode: 1, signal: null }))
  })
  await assert.rejects(
    startManagedSignet({ executable: EXECUTABLE, workspace: WORKSPACE, port: PORT, subprocess: fake.subprocess, startupTimeoutMs: 1_000, graceMs: 100 }),
    error => error instanceof ManagedSignetError && error.code === 'unavailable' && /foreground contract/.test(error.message),
  )
  assert.equal(fake.calls.length, 1)
  assert.equal(child.control.destroyed, true)
  assert.equal(child.input.destroyed, true)

  const missingPipes = { spawn: () => ({ done: Promise.resolve({ exitCode: 1, signal: null }), terminate() {}, waitForExit: async () => true }) }
  await assert.rejects(
    startManagedSignet({ executable: EXECUTABLE, workspace: WORKSPACE, port: PORT, subprocess: missingPipes, startupTimeoutMs: 1_000, graceMs: 100 }),
    error => error instanceof ManagedSignetError && error.code === 'unavailable',
  )
})

test('falls back to termination when the authenticated shutdown is ignored', async () => {
  const token = 'test-token-fallback-0123456789abcdefghijklmnopqrstuvwxyz'
  let child
  const fake = fakeSubprocess(context => {
    child = context.child
    queueMicrotask(() => child.announce(validHandshake({ controlToken: token })))
    acceptShutdown(child, token, { honor: false })
  })
  const handle = await startManagedSignet({
    executable: EXECUTABLE,
    workspace: WORKSPACE,
    port: PORT,
    subprocess: fake.subprocess,
    startupTimeoutMs: 1_000,
    shutdownTimeoutMs: 30,
    graceMs: 50,
  })
  assert.equal(child.exited, false)
  const result = await handle.stop()
  assert.deepEqual(result, { graceful: false })
  assert.equal(child.terminateCalls, 1)
  assert.equal(child.commands.length, 1)
  assert.deepEqual(JSON.parse(child.commands[0]), { protocol: 1, command: 'shutdown', controlToken: token })
  assert.equal(child.control.destroyed, true)
  assert.equal(child.input.destroyed, true)
})
