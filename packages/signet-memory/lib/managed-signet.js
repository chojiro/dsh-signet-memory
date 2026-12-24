import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

const SCHEMA_VERSION = 1
const FOREGROUND_PROTOCOL = 1
const FOREGROUND_READY_FD = 7
const MAX_HANDSHAKE_BYTES = 16 * 1024
const MAX_REDIRECTS = 5
const GRACE_MARGIN_MS = 5_000
const SERVICE_RELEASE_PATH = '/chojiro/signetai/releases/download/'
const SEMANTIC_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const SHA256_HEX = /^[0-9a-f]{64}$/i
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const LOOPBACK_ENDPOINT_HOSTS = new Set(['127.0.0.1', '[::1]'])

/** Largest Signet service artifact this module will download, in bytes. */
export const MAX_SERVICE_DOWNLOAD_BYTES = 512 * 1024 * 1024

const LOCAL_SETUP_PLAN = Object.freeze({
  agentName: 'DSH A11y memory',
  agentDescription: 'Local memory managed by DSH A11y',
  networkMode: 'localhost',
  harnesses: [],
  openclawRuntimePath: 'plugin',
  configureOpenClawWs: false,
  embeddingProvider: 'none',
  embeddingModel: 'nomic-embed-text',
  embeddingDimensions: 768,
  extractionProvider: 'none',
  extractionModel: 'haiku',
  searchTopK: 20,
  searchMinScore: 0.3,
  memorySessionBudget: 2000,
  memoryDecayRate: 0.95,
  gitEnabled: false,
  signetSecretsEnabled: false,
  graphiqEnabled: false,
  identityMode: 'off',
  identityPreset: 'minimal',
  startupIdentityFiles: [],
  specialIdentityFiles: [],
  dreamingEnabled: false,
})

/** A failed managed-service operation with a stable, non-secret code. */
export class ManagedSignetError extends Error {
  /**
   * @param {string} code - Stable failure code.
   * @param {string} message - Safe diagnostic text.
   * @param {ErrorOptions} [options] - Optional standard error cause.
   */
  constructor(code, message, options) {
    super(message, options)
    this.name = 'ManagedSignetError'
    this.code = code
  }
}

function invalidManifest(message) {
  return new ManagedSignetError('invalid-manifest', message)
}

function abortReason(signal) {
  return signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')
}

function isForkReleaseUrl(text) {
  let url
  try { url = new URL(text) } catch { return false }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false
  if (url.port !== '' || url.search !== '' || url.hash !== '') return false
  if (url.origin !== 'https://github.com') return false
  if (!url.pathname.startsWith(SERVICE_RELEASE_PATH)) return false
  const parts = url.pathname.slice(SERVICE_RELEASE_PATH.length).split('/')
  return parts.length === 2 && parts.every(part => part.length > 0)
}

/**
 * Validate a schema-version-1 Signet service manifest. The manifest names a service version but this
 * module does not require any particular Signet version. The URL is limited to HTTPS GitHub release
 * downloads under the fork-owned chojiro/signetai repository that DSH A11y manages.
 * @param {unknown} value - Parsed manifest JSON.
 * @returns {Readonly<{ schemaVersion: 1, version: string, url: string, size: number, sha256: string }>} Normalized manifest.
 */
export function validateServiceManifest(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalidManifest('The service manifest must be an object.')
  if (value.schemaVersion !== SCHEMA_VERSION) throw invalidManifest(`The service manifest schemaVersion must be ${SCHEMA_VERSION}.`)
  if (typeof value.version !== 'string' || value.version.length > 128 || !SEMANTIC_VERSION.test(value.version)) throw invalidManifest('The service manifest version must be a semantic version string.')
  if (typeof value.url !== 'string' || !isForkReleaseUrl(value.url)) throw invalidManifest(`The service manifest url must be an HTTPS download URL under https://github.com${SERVICE_RELEASE_PATH}.`)
  if (!Number.isSafeInteger(value.size) || value.size <= 0) throw invalidManifest('The service manifest size must be a positive integer number of bytes.')
  if (value.size > MAX_SERVICE_DOWNLOAD_BYTES) throw invalidManifest(`The service manifest size must not exceed ${MAX_SERVICE_DOWNLOAD_BYTES} bytes.`)
  if (typeof value.sha256 !== 'string' || !SHA256_HEX.test(value.sha256)) throw invalidManifest('The service manifest sha256 must be a 64-character hexadecimal SHA-256 digest.')
  return Object.freeze({
    schemaVersion: SCHEMA_VERSION,
    version: value.version,
    url: value.url,
    size: value.size,
    sha256: value.sha256.toLowerCase(),
  })
}

/**
 * Initialize a fresh, local-only Signet workspace with the trusted fork executable. The command must support
 * `--skip-start`; this function never launches a daemon. It adds team authentication to the fresh workspace so a
 * later supervisor can use an authenticated DSH-owned key, and leaves all model and ingestion features off.
 * @param {object} options - Workspace initialization options.
 * @param {string} options.executable - Absolute path to the verified Signet executable.
 * @param {string} options.workspace - Absolute path of the new dedicated memory workspace.
 * @param {number} [options.timeoutMs] - Maximum setup duration.
 * @param {AbortSignal} [options.signal] - Cancellation for the setup process.
 * @returns {Promise<{ workspace: string, initialized: true }>} The initialized workspace.
 */
export async function initializeManagedSignetWorkspace(options = {}) {
  const { executable, workspace, timeoutMs = 120_000, signal } = options
  if (typeof executable !== 'string' || executable === '' || !isAbsolute(executable)) throw new TypeError('executable must be an absolute path to a trusted Signet executable')
  if (typeof workspace !== 'string' || workspace === '' || !isAbsolute(workspace)) throw new TypeError('workspace must be an absolute directory path')
  positiveMilliseconds('timeoutMs', timeoutMs)
  if (signal !== undefined && typeof signal?.aborted !== 'boolean') throw new TypeError('signal must be an AbortSignal')
  if (signal?.aborted) throw abortReason(signal)
  const canonicalExecutable = resolve(executable)
  const canonicalWorkspace = resolve(workspace)
  const planDirectory = await mkdtemp(join(tmpdir(), 'dsh-signet-setup-'))
  const planPath = join(planDirectory, `plan-${randomUUID()}.json`)
  try {
    await writeFile(planPath, `${JSON.stringify(LOCAL_SETUP_PLAN)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    await runSetupCommand(canonicalExecutable, canonicalWorkspace, planPath, timeoutMs, signal)
    const configPath = join(canonicalWorkspace, 'agent.yaml')
    const config = await readFile(configPath, 'utf8')
    const ensured = /^auth:/mu.test(config)
      ? config
      : `${config.trimEnd()}\n\n# DSH A11y requires an authenticated loopback service.\nauth:\n  mode: team\n`
    const updates = /^updates:/mu.test(ensured) ? ensured : `${ensured.trimEnd()}\nupdates:\n  auto_install: false\n`
    await writeFile(configPath, updates, { encoding: 'utf8', mode: 0o600 })
    return { workspace: canonicalWorkspace, initialized: true }
  } finally {
    await rm(planDirectory, { recursive: true, force: true })
  }
}

function runSetupCommand(executable, workspace, planPath, timeoutMs, signal) {
  return new Promise((resolveSetup, rejectSetup) => {
    const child = spawn(executable, ['setup', '--path', workspace, '--file', planPath, '--skip-start'], {
      env: { ...process.env, SIGNET_TELEMETRY_OPTOUT: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let output = ''
    const append = chunk => { output = `${output}${chunk.toString('utf8')}`.slice(-32_000) }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    let settled = false
    const settle = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error === undefined) resolveSetup()
      else rejectSetup(error)
    }
    const onAbort = () => {
      child.kill()
      settle(new ManagedSignetError('setup-failed', 'Signet workspace initialization was cancelled.'))
    }
    const timer = setTimeout(() => {
      child.kill()
      settle(new ManagedSignetError('setup-failed', 'Signet workspace initialization did not finish in time.'))
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    child.once('error', error => settle(new ManagedSignetError('setup-failed', 'The verified Signet executable could not initialize the workspace.', { cause: error })))
    child.once('exit', (code, terminationSignal) => {
      if (code === 0) settle()
      else settle(new ManagedSignetError('setup-failed', `Signet workspace initialization failed (${terminationSignal ?? `exit ${String(code)}`}): ${output.trim().slice(-2000)}`))
    })
  })
}

async function sha256OfFile(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function fileMatches(path, manifest) {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size !== manifest.size) return false
    return await sha256OfFile(path) === manifest.sha256
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false
    throw error
  }
}

function redirectTarget(location, base) {
  let url
  try { url = new URL(location, base) } catch { return undefined }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return undefined
  if (url.hostname !== 'github.com' && !url.hostname.endsWith('.githubusercontent.com')) return undefined
  return url.href
}

async function discard(response) {
  try { await response.body?.cancel() } catch {
    // The download failure stays the reported cause.
  }
}

async function streamToFile(body, manifest, path, signal) {
  const hash = createHash('sha256')
  let total = 0
  const file = await open(path, 'wx')
  let digest
  try {
    for await (const chunk of body) {
      if (signal?.aborted) throw abortReason(signal)
      const buffer = Buffer.from(chunk)
      total += buffer.length
      if (total > manifest.size) throw new ManagedSignetError('download-size', `The Signet service download exceeded its declared ${manifest.size} bytes.`)
      hash.update(buffer)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesWritten } = await file.write(buffer, offset, buffer.length - offset)
        if (bytesWritten <= 0) throw new ManagedSignetError('download-failed', 'The Signet service download could not be written.')
        offset += bytesWritten
      }
    }
    digest = hash.digest('hex')
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal)
    if (error instanceof ManagedSignetError) throw error
    throw new ManagedSignetError('download-failed', 'The Signet service download stream failed.', { cause: error })
  } finally {
    await file.close()
  }
  if (total !== manifest.size) throw new ManagedSignetError('download-size', `The Signet service download returned ${total} bytes instead of ${manifest.size}.`)
  if (digest !== manifest.sha256) throw new ManagedSignetError('download-integrity', 'The Signet service download did not match its SHA-256 digest.')
}

async function downloadToFile(manifest, path, fetchImpl, signal) {
  let url = manifest.url
  for (let redirects = 0; ; redirects += 1) {
    let response
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'accept-encoding': 'identity' },
        signal,
      })
    } catch (error) {
      if (signal?.aborted) throw abortReason(signal)
      throw new ManagedSignetError('download-failed', 'The Signet service download failed.', { cause: error })
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location')
      await discard(response)
      if (redirects >= MAX_REDIRECTS) throw new ManagedSignetError('download-failed', 'The Signet service download redirected too many times.')
      const next = location === null ? undefined : redirectTarget(location, url)
      if (next === undefined) throw new ManagedSignetError('download-failed', 'The Signet service download redirected to an unofficial URL.')
      url = next
      continue
    }
    if (!response.ok) {
      await discard(response)
      throw new ManagedSignetError('download-failed', `The Signet service download returned HTTP ${response.status}.`)
    }
    const length = response.headers.get('content-length')
    if (length !== null && length.trim() !== String(manifest.size)) {
      await discard(response)
      throw new ManagedSignetError('download-size', `The Signet service download declared ${length.trim()} bytes instead of ${manifest.size}.`)
    }
    if (response.body === null) throw new ManagedSignetError('download-failed', 'The Signet service download had no body.')
    await streamToFile(response.body, manifest, path, signal)
    return
  }
}

/**
 * Download a validated service manifest into a DSH-owned component directory. Existing verified files
 * are reused. A new artifact is streamed into a temporary file inside
 * `<componentDirectory>/signet/<version>/`, limited to the manifest size, checked for exact byte count
 * and SHA-256, then atomically renamed to `signet` or `signet.exe`.
 * @param {object} options - Download options.
 * @param {{ schemaVersion: number, version: string, url: string, size: number, sha256: string }} options.manifest - Service manifest.
 * @param {string} options.componentDirectory - Absolute DSH-owned component directory, not a memory workspace.
 * @param {typeof fetch} [options.fetchImpl] - Injected fetch for tests.
 * @param {AbortSignal} [options.signal] - Cancellation for the download.
 * @returns {Promise<{ executable: string, version: string, sha256: string, size: number }>} The verified executable path and manifest facts.
 */
export async function downloadServiceExecutable(options = {}) {
  const { manifest: rawManifest, componentDirectory, fetchImpl = globalThis.fetch, signal } = options
  const manifest = validateServiceManifest(rawManifest)
  if (typeof componentDirectory !== 'string' || !isAbsolute(componentDirectory)) throw new TypeError('componentDirectory must be an absolute DSH-owned directory')
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function')
  if (signal?.aborted) throw abortReason(signal)
  const filename = process.platform === 'win32' ? 'signet.exe' : 'signet'
  const directory = join(componentDirectory, 'signet', manifest.version)
  const executable = join(directory, filename)
  if (await fileMatches(executable, manifest)) return { executable, version: manifest.version, sha256: manifest.sha256, size: manifest.size }
  await mkdir(directory, { recursive: true })
  const staging = await mkdtemp(join(directory, '.download-'))
  const temporary = join(staging, filename)
  try {
    await downloadToFile(manifest, temporary, fetchImpl, signal)
    if (process.platform !== 'win32') await chmod(temporary, 0o755)
    try {
      await rename(temporary, executable)
    } catch (error) {
      throw new ManagedSignetError('install-failed', 'The verified Signet executable could not be installed.', { cause: error })
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  return { executable, version: manifest.version, sha256: manifest.sha256, size: manifest.size }
}

function samePath(left, right) {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function validateHandshake(message, workspace, port) {
  const invalid = text => new ManagedSignetError('handshake-invalid', text)
  if (message === null || typeof message !== 'object' || Array.isArray(message)) throw invalid('The Signet listening handshake must be a JSON object.')
  if (message.protocol !== FOREGROUND_PROTOCOL) throw invalid('The Signet listening handshake protocol must be 1.')
  if (message.event !== 'listening') throw invalid('The Signet listening handshake event must be "listening".')
  if (!Number.isSafeInteger(message.pid) || message.pid <= 0) throw invalid('The Signet listening handshake pid must be a positive integer.')
  if (typeof message.workspace !== 'string' || !isAbsolute(message.workspace)) throw invalid('The Signet listening handshake workspace must be an absolute path.')
  if (!samePath(message.workspace, workspace)) throw invalid('The Signet listening handshake workspace does not match the requested workspace.')
  if (typeof message.endpoint !== 'string') throw invalid('The Signet listening handshake endpoint must be a string.')
  let endpoint
  try { endpoint = new URL(message.endpoint) } catch { throw invalid('The Signet listening handshake endpoint must be a URL.') }
  if (endpoint.protocol !== 'http:' || endpoint.username !== '' || endpoint.password !== '' || endpoint.search !== '' || endpoint.hash !== '' || endpoint.pathname !== '/') throw invalid('The Signet listening handshake endpoint must be a plain loopback HTTP origin.')
  if (!LOOPBACK_ENDPOINT_HOSTS.has(endpoint.hostname)) throw invalid('The Signet listening handshake endpoint must use a loopback address.')
  const endpointPort = endpoint.port === '' ? 80 : Number(endpoint.port)
  if (endpointPort !== port) throw invalid('The Signet listening handshake endpoint port does not match the requested port.')
  if (typeof message.controlToken !== 'string' || message.controlToken === '' || message.controlToken.length > 4096) throw invalid('The Signet listening handshake controlToken must be a non-empty string.')
  return { pid: message.pid, endpoint: endpoint.origin, controlToken: message.controlToken }
}

function exitDescription(outcome) {
  if (outcome === null || typeof outcome !== 'object') return 'no exit status'
  if (outcome.signal !== null && outcome.signal !== undefined) return `signal ${outcome.signal}`
  return `exit code ${outcome.exitCode}`
}

function waitForHandshake({ handle, control, workspace, port, startupTimeoutMs, signal }) {
  return new Promise((resolveHandshake, rejectHandshake) => {
    let buffer = ''
    let settled = false
    const finish = () => {
      settled = true
      clearTimeout(timer)
      control.off('data', onData)
      control.off('end', onChannelEnded)
      control.off('close', onChannelEnded)
      control.off('error', onError)
      signal?.removeEventListener('abort', onAbort)
    }
    const fail = error => {
      if (settled) return
      finish()
      rejectHandshake(error)
    }
    const succeed = value => {
      if (settled) return
      finish()
      resolveHandshake(value)
    }
    const onData = chunk => {
      if (settled) return
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      if (Buffer.byteLength(buffer, 'utf8') > MAX_HANDSHAKE_BYTES) {
        fail(new ManagedSignetError('handshake-invalid', `The Signet listening handshake exceeded ${MAX_HANDSHAKE_BYTES} bytes.`))
        return
      }
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      let message
      try { message = JSON.parse(buffer.slice(0, newline)) } catch {
        fail(new ManagedSignetError('handshake-invalid', 'The Signet listening handshake was not a JSON line.'))
        return
      }
      try { succeed(validateHandshake(message, workspace, port)) } catch (error) { fail(error) }
    }
    const onChannelEnded = () => {
      if (settled) return
      if (buffer.trim() === '') fail(new ManagedSignetError('unavailable', 'The Signet listening channel closed before the handshake; the executable does not expose the supervised foreground contract.'))
      else fail(new ManagedSignetError('handshake-invalid', 'The Signet listening channel closed with an incomplete handshake.'))
    }
    const onError = error => fail(new ManagedSignetError('handshake-invalid', 'The Signet listening channel failed before the handshake.', { cause: error }))
    const onAbort = () => fail(abortReason(signal))
    const timer = setTimeout(() => {
      fail(new ManagedSignetError('handshake-timeout', `Signet did not emit its listening handshake within ${startupTimeoutMs} ms.`))
    }, startupTimeoutMs)
    control.on('data', onData)
    control.once('end', onChannelEnded)
    control.once('close', onChannelEnded)
    control.on('error', onError)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      return
    }
    Promise.resolve(handle.done).then(
      outcome => fail(new ManagedSignetError('unavailable', `The Signet executable exited before the listening handshake (${exitDescription(outcome)}); it may not support the supervised foreground contract.`)),
      error => fail(new ManagedSignetError('unavailable', 'The Signet executable could not be started; it may not support the supervised foreground contract.', { cause: error })),
    )
  })
}

function destroyStreams(handle) {
  for (const stream of [handle?.stdin, handle?.control, handle?.stdout, handle?.stderr]) {
    if (stream === undefined || stream === null || typeof stream.destroy !== 'function' || stream.destroyed) continue
    try { stream.destroy() } catch {
      // Cleanup continues with the remaining endpoints.
    }
  }
}

async function failStartup(handle, graceMs) {
  if (handle === undefined || handle === null) return
  try { handle.terminate?.() } catch {
    // The startup failure stays the reported error.
  }
  if (typeof handle.waitForExit === 'function') {
    try { await handle.waitForExit(AbortSignal.timeout(graceMs + GRACE_MARGIN_MS)) } catch {
      // The startup failure stays the reported error.
    }
  }
  destroyStreams(handle)
}

async function stopChild({ handle, controlToken, shutdownTimeoutMs, graceMs, exitState }) {
  let graceful = false
  let requested = false
  if (!handle.stdin.destroyed) {
    try {
      handle.stdin.end(`${JSON.stringify({ protocol: FOREGROUND_PROTOCOL, command: 'shutdown', controlToken })}\n`)
      requested = true
    } catch {
      // A closed stdin falls through to the provider's termination path.
    }
  }
  if (requested) {
    try {
      graceful = await handle.waitForExit(AbortSignal.timeout(shutdownTimeoutMs))
    } catch {
      graceful = false
    }
  }
  if (graceful) {
    // A provider may resolve waitForExit just before its done promise settles.
    await Promise.resolve()
    if (exitState.settled) graceful = exitState.error === undefined && exitState.outcome?.exitCode === 0
  }
  if (!graceful) {
    let terminateError
    try { handle.terminate() } catch (error) { terminateError = error }
    let stopped = false
    try { stopped = await handle.waitForExit(AbortSignal.timeout(graceMs + GRACE_MARGIN_MS)) } catch {
      stopped = false
    }
    if (!stopped) {
      destroyStreams(handle)
      throw new ManagedSignetError('stop-timeout', 'Signet did not exit after the termination fallback.', terminateError === undefined ? undefined : { cause: terminateError })
    }
  }
  destroyStreams(handle)
  return { graceful }
}

function positiveMilliseconds(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 2_147_483_647) throw new RangeError(`${name} must be a positive number of milliseconds no greater than 2147483647`)
  return value
}

/**
 * Start a caller-supplied trusted Signet executable with the supervised foreground contract:
 * `signet daemon run --path <workspace> --port <port> --ready-fd 7`, through the injected DSH
 * subprocess service. The protocol-1 listening handshake is read from `handle.control`; the
 * returned endpoint must be a loopback HTTP origin for the chosen port and workspace. The control
 * token stays private. `stop()` writes the token-authenticated shutdown command to the child's
 * stdin, waits for quiescence, then falls back to the provider's termination.
 *
 * This path never sets `SIGNET_DAEMON_ENTRYPOINT`. If the executable exits before the handshake,
 * startup rejects with `ManagedSignetError` code `unavailable`.
 * @param {object} options - Startup options.
 * @param {string} options.executable - Absolute path to a trusted Signet executable.
 * @param {string} options.workspace - Absolute path to the dedicated, initialized Signet workspace.
 * @param {number} options.port - Dedicated loopback port from 1 through 65535.
 * @param {{ spawn(spec: object): object }} options.subprocess - DSH subprocess service (`ctx.subprocess`) or a test equivalent.
 * @param {number} [options.startupTimeoutMs] - Maximum wait for the listening handshake, in milliseconds.
 * @param {number} [options.shutdownTimeoutMs] - Maximum wait for graceful shutdown before termination, in milliseconds.
 * @param {number} [options.graceMs] - Termination grace passed to the subprocess service, in milliseconds.
 * @param {Record<string, string | undefined>} [options.env] - Additional child environment values; the lifecycle entrypoint flag is always cleared.
 * @param {AbortSignal} [options.signal] - Cancels starting before the listening handshake completes.
 * @returns {Promise<{ endpoint: string, workspace: string, port: number, pid: number, stop(): Promise<{ graceful: boolean }> }>} Running service facts and an idempotent stopper. `stop()` reports `graceful: true` when the authenticated request led to a zero-code exit without using the termination fallback.
 */
export async function startManagedSignet(options = {}) {
  const {
    executable, workspace, port, subprocess,
    startupTimeoutMs = 15_000,
    shutdownTimeoutMs = 5_000,
    graceMs = 5_000,
    env = {},
    signal,
  } = options
  if (typeof executable !== 'string' || executable === '' || !isAbsolute(executable)) throw new TypeError('executable must be an absolute path to a trusted Signet executable')
  if (typeof workspace !== 'string' || workspace === '' || !isAbsolute(workspace)) throw new TypeError('workspace must be an absolute directory path')
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new RangeError('port must be an integer from 1 through 65535')
  if (typeof subprocess?.spawn !== 'function') throw new TypeError('subprocess must be a DSH subprocess service or a test equivalent with spawn()')
  positiveMilliseconds('startupTimeoutMs', startupTimeoutMs)
  positiveMilliseconds('shutdownTimeoutMs', shutdownTimeoutMs)
  positiveMilliseconds('graceMs', graceMs)
  if (signal !== undefined && typeof signal?.aborted !== 'boolean') throw new TypeError('signal must be an AbortSignal')
  if (signal?.aborted) throw abortReason(signal)

  const canonicalWorkspace = resolve(workspace)
  const canonicalExecutable = resolve(executable)
  let handle
  try {
    handle = subprocess.spawn({
      argv: [canonicalExecutable, 'daemon', 'run', '--path', canonicalWorkspace, '--port', String(port), '--ready-fd', String(FOREGROUND_READY_FD)],
      cwd: canonicalWorkspace,
      stdio: {
        stdin: 'pipe',
        stdout: { maxBytes: 16 * 1024 },
        stderr: { maxBytes: 16 * 1024 },
        control: 'pipe',
      },
      graceMs,
      env: { ...env, SIGNET_DAEMON_ENTRYPOINT: undefined, SIGNET_DAEMON_READY_FD: undefined },
    })
  } catch (error) {
    throw new ManagedSignetError('unavailable', 'The subprocess service could not start the Signet executable.', { cause: error })
  }
  const usable = handle !== null && typeof handle === 'object'
    && handle.control !== undefined && handle.stdin !== undefined
    && typeof handle.control.on === 'function' && typeof handle.control.off === 'function'
    && typeof handle.stdin.on === 'function' && typeof handle.stdin.end === 'function'
    && typeof handle.terminate === 'function' && typeof handle.waitForExit === 'function'
    && typeof handle.done?.then === 'function'
  if (!usable) {
    await failStartup(handle, graceMs)
    throw new ManagedSignetError('unavailable', 'The subprocess provider did not expose the stdin and control pipes required by the supervised Signet contract.')
  }
  const ignoreStreamError = () => {}
  handle.control.on('error', ignoreStreamError)
  handle.stdin.on('error', ignoreStreamError)
  const exitState = { settled: false, outcome: undefined, error: undefined }
  Promise.resolve(handle.done).then(
    outcome => { exitState.settled = true; exitState.outcome = outcome },
    error => { exitState.settled = true; exitState.error = error },
  )
  let listening
  try {
    listening = await waitForHandshake({
      handle,
      control: handle.control,
      workspace: canonicalWorkspace,
      port,
      startupTimeoutMs,
      signal,
    })
  } catch (error) {
    await failStartup(handle, graceMs)
    throw error
  }
  let stopPromise
  return {
    endpoint: listening.endpoint,
    workspace: canonicalWorkspace,
    port,
    pid: listening.pid,
    stop() {
      stopPromise ??= stopChild({
        handle,
        controlToken: listening.controlToken,
        shutdownTimeoutMs,
        graceMs,
        exitState,
      })
      return stopPromise
    },
  }
}

async function serviceJson(endpoint, path, init, fetchImpl, signal) {
  let response
  try {
    response = await fetchImpl(endpoint + path, { ...init, signal, headers: { 'content-type': 'application/json', ...init.headers } })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ManagedSignetError('authentication-failed', 'The Signet service did not answer the setup request.', { cause: error })
  }
  let body
  try { body = await response.json() } catch { body = undefined }
  if (!response.ok || body === null || typeof body !== 'object') {
    throw new ManagedSignetError('authentication-failed', `Signet refused the setup request (HTTP ${String(response.status)}).`)
  }
  return body
}

/**
 * Create a least-privilege memory key for DSH during a one-time admin-mode start. The admin password is supplied only
 * in the child environment for this start and never persisted by this module. The service is stopped before return,
 * whether key creation succeeded or failed. The returned raw key belongs in DSH's credential store, not in logs or
 * plugin settings.
 * @param {object} options - One-time authentication bootstrap options.
 * @param {string} options.executable - Verified fork executable.
 * @param {string} options.workspace - Initialized team-auth Signet workspace.
 * @param {number} options.port - Allocated loopback port.
 * @param {{ spawn(spec: object): object }} options.subprocess - DSH subprocess service or test equivalent.
 * @param {string} options.username - One-time admin username.
 * @param {string} options.password - One-time admin password.
 * @param {string} options.agentId - Signet agent identity bound to the key.
 * @param {typeof fetch} [options.fetchImpl] - Fetch implementation for tests or a managed transport.
 * @param {number} [options.startupTimeoutMs] - Start handshake timeout.
 * @param {number} [options.shutdownTimeoutMs] - Graceful stop timeout.
 * @returns {Promise<{ apiKey: string, keyId: string }>} The new key for DSH's credentials store.
 */
export async function bootstrapManagedSignetKey(options) {
  const {
    executable, workspace, port, subprocess, username, password, agentId,
    fetchImpl = globalThis.fetch, startupTimeoutMs, shutdownTimeoutMs,
  } = options
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function')
  for (const [name, value] of Object.entries({ username, password, agentId })) {
    if (typeof value !== 'string' || value === '') throw new TypeError(`${name} must be a non-empty string`)
  }
  const service = await startManagedSignet({
    executable, workspace, port, subprocess, startupTimeoutMs, shutdownTimeoutMs,
    env: { SIGNET_ADMIN_USERNAME: username, SIGNET_ADMIN_PASSWORD: password, SIGNET_TELEMETRY_OPTOUT: '1' },
  })
  try {
    const login = await serviceJson(service.endpoint, '/api/auth/login', {
      method: 'POST', body: JSON.stringify({ username, password }),
    }, fetchImpl)
    if (typeof login.token !== 'string' || login.token === '') throw new ManagedSignetError('authentication-failed', 'Signet did not issue a setup session.')
    const created = await serviceJson(service.endpoint, '/api/auth/api-keys', {
      method: 'POST', headers: { authorization: `Bearer ${login.token}` },
      body: JSON.stringify({
        name: 'DSH A11y memory', role: 'agent', permissions: ['recall', 'remember'],
        agentId, scope: { agent: agentId },
      }),
    }, fetchImpl)
    const apiKey = created.apiKey
    if (typeof apiKey?.key !== 'string' || typeof apiKey?.id !== 'string') {
      throw new ManagedSignetError('authentication-failed', 'Signet did not return the generated memory key.')
    }
    return { apiKey: apiKey.key, keyId: apiKey.id }
  } finally {
    await service.stop()
  }
}
