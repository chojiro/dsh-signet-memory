import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import {
  ManagedSignetError,
  bootstrapManagedSignetKey,
  downloadServiceExecutable,
  initializeManagedSignetWorkspace,
  startManagedSignet,
  validateServiceManifest,
} from './managed-signet.js'
import { SignetClient, SignetError } from './signet.js'

/** Credential-store reference holding the scoped managed Signet key. */
export const MANAGED_SIGNET_KEY_REF = 'DSH_SIGNET_API_KEY'

/** Licence declared by the pinned Signet source repository. */
export const SIGNET_SERVICE_LICENSE = 'Apache-2.0'

/** Upstream repository of the pinned DSH A11y Signet fork. */
export const SIGNET_SERVICE_SOURCE = 'https://github.com/chojiro/signetai'

const STATE_SCHEMA_VERSION = 1
const READINESS_QUERY = 'dsh-memory-readiness-check'
const READINESS_SESSION = 'dsh:readiness'
const STABLE_READY_MS = 60_000
const READY_POLL_MS = 200

class SupersededError extends Error {
  constructor() {
    super('The managed Signet operation was superseded.')
    this.name = 'SupersededError'
  }
}

class ControllerError extends Error {
  constructor(message, { state = 'unavailable', retryable = false, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'ControllerError'
    this.state = state
    this.retryable = retryable
  }
}

/**
 * Read and validate the service manifest pinned into this package.
 * @returns {ReturnType<typeof validateServiceManifest>} The pinned manifest.
 */
export function readPinnedManagedSignetManifest() {
  const text = readFileSync(new URL('./signet-service-win32-x64.json', import.meta.url), 'utf8')
  return validateServiceManifest(JSON.parse(text))
}

/**
 * Resolve the DSH home used for the managed workspace and components.
 * @param {Record<string, string | undefined>} [env] - Environment to consult.
 * @param {string} [home] - Operating-system home for defaults and `~`.
 * @returns {string} Absolute DSH home.
 */
export function resolveManagedDshHome(env = process.env, home = homedir()) {
  const value = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (value === '') return join(home, '.dsh')
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return resolve(join(home, value.slice(2)))
  return resolve(value)
}

/**
 * Allocate an unused loopback TCP port for one supervised Signet start.
 * @returns {Promise<number>} A port on 127.0.0.1.
 */
export function allocateLoopbackPort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer()
    server.unref()
    server.once('error', rejectPort)
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(error => {
        if (error !== undefined) rejectPort(error)
        else if (!Number.isInteger(port) || port < 1) rejectPort(new Error('No loopback port was allocated.'))
        else resolvePort(port)
      })
    })
  })
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function isAuthError(error) {
  return error instanceof SignetError && (error.status === 401 || error.status === 403)
}

function isManagedAuthError(error) {
  return error instanceof ManagedSignetError && error.code === 'authentication-failed'
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function sleep(ms, signal) {
  return new Promise((resolveSleep, rejectSleep) => {
    if (signal?.aborted) {
      rejectSleep(new SupersededError())
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      rejectSleep(new SupersededError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolveSleep()
    }, ms)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function readinessOf(state) {
  if (state === 'ready') return 'ready'
  if (state === 'unavailable') return 'unavailable'
  if (state === 'misconfigured') return 'misconfigured'
  if (state === 'starting') return 'starting'
  return 'needs-setup'
}

/**
 * Create the host controller for the explicit, on-demand DSH-managed Signet path.
 *
 * The controller reads and writes only DSH-owned state below `dshHome`. It never writes the
 * scoped access key to settings, state files, or the process environment; the key lives in the
 * injected DSH credential store and in the in-memory SignetClient environment object.
 * @param {object} options - Controller dependencies and settings.
 * @returns {{ init(): Promise<void>, setup(): Promise<object>, stop(): Promise<void>, snapshot(): object, getClient(): SignetClient | undefined }} Controller.
 */
export function createManagedSignetController(options) {
  const {
    dshHome,
    settings,
    manifest: rawManifest,
    getSubprocess = () => undefined,
    getCredentials = () => undefined,
    fetchImpl = globalThis.fetch,
    onReadiness = () => {},
    onReady = () => {},
    log = () => {},
    download = downloadServiceExecutable,
    initializeWorkspace = initializeManagedSignetWorkspace,
    bootstrapKey = bootstrapManagedSignetKey,
    startService = startManagedSignet,
    allocatePort = allocateLoopbackPort,
    createClient,
    healthIntervalMs = 60_000,
    readyTimeoutMs = 15_000,
    startupTimeoutMs = 15_000,
    shutdownTimeoutMs = 5_000,
    graceMs = 5_000,
    maxRestarts = 3,
    retryDelayMs = 1_000,
    stableReadyMs = STABLE_READY_MS,
    platform = process.platform,
    arch = process.arch,
  } = options ?? {}

  if (typeof dshHome !== 'string' || !isAbsolute(dshHome)) throw new TypeError('dshHome must be an absolute directory path')
  if (!settings || typeof settings.agentId !== 'string' || settings.agentId === '') throw new TypeError('settings.agentId must be a non-empty string')
  const manifest = validateServiceManifest(rawManifest ?? readPinnedManagedSignetManifest())
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function')
  if (!Number.isInteger(maxRestarts) || maxRestarts < 0) throw new RangeError('maxRestarts must be a non-negative integer')
  if (typeof retryDelayMs !== 'number' || !Number.isFinite(retryDelayMs) || retryDelayMs < 0) throw new RangeError('retryDelayMs must be a non-negative number')

  const managedDir = join(dshHome, 'signet-memory')
  const workspace = join(managedDir, 'workspace')
  const stateFile = join(managedDir, 'managed.json')
  const ownerFile = join(managedDir, 'owner.json')
  const componentDirectory = join(dshHome, 'components')
  const supported = platform === 'win32' && arch === 'x64'

  let state = 'disabled'
  let activity = 'idle'
  let error = null
  let enabled = false
  let loaded = false
  let disposed = false
  let setupTask
  let startLoopTask
  let failures = 0
  let runId = 0
  let abortController
  let activeRun
  let retryTimer
  let healthTimer
  let ownerToken
  let lastReadiness = 'needs-setup'

  const clientFor = createClient ?? ((endpoint, key) => new SignetClient(
    { ...settings, daemonUrl: endpoint, apiKeyEnv: MANAGED_SIGNET_KEY_REF },
    { fetchImpl, env: { [MANAGED_SIGNET_KEY_REF]: key } },
  ))

  function publish() {
    const next = readinessOf(state)
    if (next === lastReadiness) return
    lastReadiness = next
    try {
      onReadiness(next)
    } catch (callbackError) {
      log('signet-memory: readiness callback failed:', callbackError)
    }
  }

  function setState(next, nextError = null, nextActivity = 'idle') {
    state = next
    error = nextError
    activity = nextActivity
    publish()
  }

  function getClient() {
    return activeRun?.client
  }

  function snapshot() {
    return {
      mode: 'managed',
      state,
      activity,
      error,
      enabled,
      loaded,
      supported,
      manifest: {
        schemaVersion: manifest.schemaVersion,
        version: manifest.version,
        url: manifest.url,
        size: manifest.size,
        sha256: manifest.sha256,
        license: SIGNET_SERVICE_LICENSE,
        source: SIGNET_SERVICE_SOURCE,
      },
      workspace,
      componentDirectory,
    }
  }

  async function readStateRecord() {
    let text
    try {
      text = await readFile(stateFile, 'utf8')
    } catch (readError) {
      if (readError?.code === 'ENOENT' || readError?.code === 'ENOTDIR') return undefined
      throw readError
    }
    let value
    try {
      value = JSON.parse(text)
    } catch (parseError) {
      throw new Error(`The managed Signet setup record is not valid JSON: ${messageOf(parseError)}`)
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)
      || value.schemaVersion !== STATE_SCHEMA_VERSION || typeof value.enabled !== 'boolean') {
      throw new Error('The managed Signet setup record has an unsupported format. Choose Set up again to replace it.')
    }
    if (value.enabled && (typeof value.agentId !== 'string' || value.agentId === '')) {
      throw new Error('The managed Signet setup record does not name its agent. Choose Set up again to replace it.')
    }
    return value
  }

  async function writeEnabledState() {
    await mkdir(managedDir, { recursive: true })
    const temporary = join(managedDir, `.managed-${randomUUID()}.tmp`)
    await writeFile(temporary, `${JSON.stringify({ schemaVersion: STATE_SCHEMA_VERSION, enabled: true, agentId: settings.agentId })}\n`, {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    })
    try {
      await rename(temporary, stateFile)
    } catch (renameError) {
      await rm(temporary, { force: true }).catch(() => {})
      throw renameError
    }
  }

  async function acquireOwner() {
    if (ownerToken !== undefined) return true
    await mkdir(managedDir, { recursive: true })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = randomUUID()
      let handle
      try {
        handle = await open(ownerFile, 'wx', 0o600)
      } catch (openError) {
        if (openError?.code !== 'EEXIST') throw openError
        let other
        try {
          other = JSON.parse(await readFile(ownerFile, 'utf8'))
        } catch {
          other = undefined
        }
        if (other !== null && typeof other === 'object' && Number.isInteger(other.pid)
          && (other.pid === process.pid || isProcessAlive(other.pid))) return false
        await rm(ownerFile, { force: true })
        continue
      }
      try {
        await handle.writeFile(`${JSON.stringify({ pid: process.pid, token })}\n`, 'utf8')
      } finally {
        await handle.close()
      }
      ownerToken = token
      return true
    }
    return false
  }

  async function releaseOwner() {
    if (ownerToken === undefined) return
    const token = ownerToken
    ownerToken = undefined
    try {
      const text = await readFile(ownerFile, 'utf8')
      const value = JSON.parse(text)
      if (value?.token === token) await rm(ownerFile, { force: true })
    } catch (releaseError) {
      if (releaseError?.code !== 'ENOENT') log('signet-memory: could not release the managed owner record:', releaseError)
    }
  }

  async function safeStop(handle) {
    if (handle === undefined || handle === null) return
    try {
      await handle.stop()
    } catch (stopError) {
      log('signet-memory: stopping the managed Signet service reported an error:', stopError)
    }
  }

  function clearTimers() {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
    if (healthTimer !== undefined) {
      clearInterval(healthTimer)
      healthTimer = undefined
    }
  }

  async function haltRuntime() {
    runId += 1
    clearTimers()
    abortController?.abort()
    abortController = undefined
    const loop = startLoopTask
    if (loop !== undefined) {
      try {
        await loop
      } catch (loopError) {
        log('signet-memory: a managed start loop ended unexpectedly:', loopError)
      }
    }
    const run = activeRun
    activeRun = null
    if (run !== undefined && run !== null) await safeStop(run.handle)
  }

  async function waitForReady(client, ticket, signal) {
    const deadline = Date.now() + readyTimeoutMs
    let lastFailure
    for (;;) {
      if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      let probeSignal
      try {
        probeSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.min(remaining, 2_000)))])
      } catch {
        probeSignal = AbortSignal.timeout(Math.max(1, Math.min(remaining, 2_000)))
      }
      try {
        await client.recall(READINESS_QUERY, READINESS_SESSION, probeSignal)
        if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
        return
      } catch (probeError) {
        if (probeError instanceof SupersededError) throw probeError
        if (isAuthError(probeError)) throw probeError
        if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
        lastFailure = probeError
        const waitMs = Math.max(1, Math.min(READY_POLL_MS, deadline - Date.now()))
        if (deadline - Date.now() <= 1) break
        await sleep(waitMs, signal)
      }
    }
    throw new Error(`Signet did not become ready in time${lastFailure === undefined ? '' : `: ${messageOf(lastFailure)}`}`)
  }

  function createSupervision(run, ticket) {
    const child = run.child
    if (child === undefined || child === null || typeof child.done?.then !== 'function') return
    Promise.resolve(child.done).then(
      outcome => {
        void handleChildExit(run, ticket, outcome).catch(exitError => {
          log('signet-memory: handling a managed child exit failed:', exitError)
        })
      },
      doneError => {
        void handleChildExit(run, ticket, { exitCode: null, signal: null, error: doneError }).catch(exitError => {
          log('signet-memory: handling a managed child exit failed:', exitError)
        })
      },
    )
  }

  async function checkHealth(run, ticket) {
    if (disposed || ticket !== runId || activeRun !== run) return
    const signal = abortController?.signal
    if (signal === undefined || signal.aborted) return
    try {
      const timeout = Math.max(1, Math.min(settings.recallTimeoutMs ?? 15_000, 5_000))
      let probeSignal
      try {
        probeSignal = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
      } catch {
        probeSignal = AbortSignal.timeout(timeout)
      }
      await run.client.recall(READINESS_QUERY, READINESS_SESSION, probeSignal)
    } catch (probeError) {
      if (disposed || ticket !== runId || activeRun !== run) return
      if (isAuthError(probeError)) {
        setState('misconfigured', 'Signet rejected the managed access key. Choose Set up again to create a working key.')
        activeRun = null
        clearTimers()
        await safeStop(run.handle)
        return
      }
      if (signal.aborted) return
      if (state === 'ready') {
        setState('unavailable', `Signet did not answer its readiness check: ${messageOf(probeError)}`)
      }
      return
    }
    if (disposed || ticket !== runId || activeRun !== run) return
    if (state !== 'ready') setState('ready', null)
    if (Date.now() - run.readyAt >= stableReadyMs) failures = 0
  }

  function startHealthMonitor(run, ticket) {
    if (healthIntervalMs <= 0) return
    healthTimer = setInterval(() => { void checkHealth(run, ticket) }, healthIntervalMs)
    healthTimer.unref?.()
  }

  async function handleChildExit(run, ticket, outcome) {
    if (disposed || ticket !== runId || activeRun !== run) return
    activeRun = null
    clearTimers()
    await safeStop(run.handle)
    if (disposed || ticket !== runId) return
    failures += 1
    const detail = outcome?.error !== undefined
      ? `could not be monitored (${messageOf(outcome.error)})`
      : outcome?.signal !== null && outcome?.signal !== undefined
        ? `stopped (signal ${outcome.signal})`
        : `stopped (exit code ${String(outcome?.exitCode)})`
    if (failures > maxRestarts) {
      setState('unavailable', `Managed Signet ${detail}. DSH stopped restarting after ${maxRestarts} attempt${maxRestarts === 1 ? '' : 's'}. Choose Set up again to retry.`)
      return
    }
    setState('starting', `Managed Signet ${detail}. Restarting (${failures} of ${maxRestarts})…`)
    const signal = abortController?.signal
    if (signal === undefined) return
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      void startSupervisedLoop(ticket).catch(loopError => {
        if (!disposed) setState('unavailable', `Managed Signet could not be started: ${messageOf(loopError)}`)
      })
    }, Math.min(30_000, retryDelayMs * 2 ** (failures - 1)))
    retryTimer.unref?.()
  }

  async function startAttempt(ticket, signal, executableHint) {
    if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
    if (!supported) {
      throw new ControllerError('The pinned managed Signet service is available only for Windows x64.', { state: 'unavailable' })
    }
    const subprocess = getSubprocess()
    if (typeof subprocess?.spawn !== 'function') {
      throw new ControllerError("DSH's subprocess service is unavailable, so DSH cannot start managed Signet.", { state: 'unavailable' })
    }
    const credentials = getCredentials()
    if (typeof credentials?.resolve !== 'function') {
      throw new ControllerError("DSH's credential store is unavailable, so DSH cannot read the managed Signet access key.", { state: 'misconfigured' })
    }
    let resolved
    try {
      resolved = await credentials.resolve(MANAGED_SIGNET_KEY_REF)
    } catch (credentialError) {
      throw new ControllerError(`DSH could not read the managed Signet access key: ${messageOf(credentialError)}`, { state: 'misconfigured' })
    }
    if (resolved === undefined || typeof resolved.value !== 'string' || resolved.value === '') {
      throw new ControllerError('The managed Signet access key is missing from DSH credentials. Choose Set up again to create one.', { state: 'misconfigured' })
    }
    let executable = executableHint
    if (executable === undefined) {
      let downloaded
      try {
        downloaded = await download({ manifest, componentDirectory, fetchImpl, signal })
      } catch (downloadError) {
        if (signal.aborted || downloadError?.name === 'AbortError') throw new SupersededError()
        throw new ControllerError(`The Signet service could not be downloaded and verified: ${messageOf(downloadError)}`, { state: 'unavailable', retryable: true, cause: downloadError })
      }
      if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
      executable = downloaded.executable
    }
    let port
    try {
      port = await allocatePort()
    } catch (portError) {
      throw new ControllerError(`No loopback port could be allocated for Signet: ${messageOf(portError)}`, { state: 'unavailable', retryable: true, cause: portError })
    }
    if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()

    let child
    const capturingSubprocess = {
      spawn(spec) {
        child = subprocess.spawn(spec)
        return child
      },
    }
    let handle
    try {
      handle = await startService({
        executable,
        workspace,
        port,
        subprocess: capturingSubprocess,
        startupTimeoutMs,
        shutdownTimeoutMs,
        graceMs,
        env: { SIGNET_TELEMETRY_OPTOUT: '1' },
        signal,
      })
    } catch (startError) {
      if (signal.aborted || disposed || ticket !== runId || startError?.name === 'AbortError') throw new SupersededError()
      throw new ControllerError(`Signet could not start: ${messageOf(startError)}`, { state: 'unavailable', retryable: true, cause: startError })
    }
    if (disposed || ticket !== runId || signal.aborted) {
      await safeStop(handle)
      throw new SupersededError()
    }
    let client
    try {
      client = clientFor(handle.endpoint, resolved.value)
    } catch (clientError) {
      await safeStop(handle)
      throw new ControllerError(`The managed Signet client could not be created: ${messageOf(clientError)}`, { state: 'misconfigured', cause: clientError })
    }
    try {
      await waitForReady(client, ticket, signal)
    } catch (probeError) {
      await safeStop(handle)
      if (probeError instanceof SupersededError) throw probeError
      if (isAuthError(probeError)) {
        throw new ControllerError('Signet rejected the managed access key. Choose Set up again to create a working key.', { state: 'misconfigured', cause: probeError })
      }
      if (signal.aborted || disposed || ticket !== runId) throw new SupersededError()
      throw new ControllerError(`Signet did not become ready: ${messageOf(probeError)}`, { state: 'unavailable', retryable: true, cause: probeError })
    }
    return { handle, child, client, readyAt: Date.now() }
  }

  async function startSupervisedLoop(ticket, options = {}) {
    const signal = abortController?.signal
    if (signal === undefined || disposed || ticket !== runId) return
    const task = (async () => {
      let executable = options.executable
      let afterReady = options.afterReady
      for (;;) {
        if (disposed || ticket !== runId || signal.aborted) return
        let run
        try {
          run = await startAttempt(ticket, signal, executable)
          executable = undefined
        } catch (attemptError) {
          if (attemptError instanceof SupersededError || disposed || ticket !== runId || signal.aborted) return
          if (afterReady !== undefined) {
            const stateName = isAuthError(attemptError) || isManagedAuthError(attemptError) ? 'misconfigured' : (attemptError.state ?? 'unavailable')
            setState(stateName, messageOf(attemptError))
            return
          }
          if (isAuthError(attemptError) || isManagedAuthError(attemptError)) {
            setState('misconfigured', messageOf(attemptError))
            return
          }
          if (attemptError instanceof ControllerError && !attemptError.retryable) {
            setState(attemptError.state, attemptError.message)
            return
          }
          failures += 1
          if (failures > maxRestarts) {
            setState('unavailable', `${messageOf(attemptError)} DSH stopped after ${maxRestarts} restart attempt${maxRestarts === 1 ? '' : 's'}. Choose Set up again to retry.`)
            return
          }
          setState('starting', `${messageOf(attemptError)} Retrying (${failures} of ${maxRestarts})…`, 'starting')
          try {
            await sleep(Math.min(30_000, retryDelayMs * 2 ** (failures - 1)), signal)
          } catch (sleepError) {
            if (sleepError instanceof SupersededError) return
            throw sleepError
          }
          continue
        }
        if (disposed || ticket !== runId || signal.aborted) {
          await safeStop(run.handle)
          return
        }
        if (afterReady !== undefined) {
          try {
            await afterReady()
            afterReady = undefined
          } catch (readyError) {
            await safeStop(run.handle)
            setState('unavailable', `Managed Signet started, but DSH could not save the managed setup: ${messageOf(readyError)}`)
            return
          }
          if (disposed || ticket !== runId || signal.aborted) {
            await safeStop(run.handle)
            return
          }
        }
        activeRun = run
        createSupervision(run, ticket)
        startHealthMonitor(run, ticket)
        setState('ready', null)
        try {
          onReady(snapshot())
        } catch (readyCallbackError) {
          log('signet-memory: ready callback failed:', readyCallbackError)
        }
        return
      }
    })()
    startLoopTask = task
    try {
      await task
    } finally {
      if (startLoopTask === task) startLoopTask = undefined
    }
  }

  async function init() {
    if (disposed || loaded) return
    loaded = true
    try {
      let record
      try {
        record = await readStateRecord()
      } catch (readError) {
        if (disposed || setupTask !== undefined || state !== 'disabled') return
        setState('misconfigured', messageOf(readError))
        return
      }
      if (disposed || setupTask !== undefined || state !== 'disabled') return
      if (record === undefined || record.enabled !== true) return
      enabled = true
      if (record.agentId !== settings.agentId) {
        setState('misconfigured', `Managed Signet was set up for agent "${record.agentId}", but this profile uses "${settings.agentId}". Restore the agent ID or choose Set up again.`)
        return
      }
      if (!await acquireOwner()) {
        setState('unavailable', 'Another DSH host or plugin instance already owns this managed Signet workspace.')
        return
      }
      if (disposed) return
      runId += 1
      const ticket = runId
      abortController = new AbortController()
      failures = 0
      setState('starting', null, 'starting')
      void startSupervisedLoop(ticket).catch(loopError => {
        if (!disposed) setState('unavailable', `Managed Signet could not be started: ${messageOf(loopError)}`)
      })
    } catch (initError) {
      if (!disposed) setState('misconfigured', `The managed Signet setup could not be checked: ${messageOf(initError)}`)
    }
  }

  async function runSetup() {
    if (disposed) return
    await haltRuntime()
    if (disposed) return
    runId += 1
    const ticket = runId
    abortController = new AbortController()
    const signal = abortController.signal
    failures = 0
    setState('starting', null, 'downloading')
    try {
      if (!supported) throw new ControllerError('The pinned managed Signet service is available only for Windows x64.', { state: 'unavailable' })
      if (typeof getSubprocess()?.spawn !== 'function') {
        throw new ControllerError("DSH's subprocess service is unavailable, so DSH cannot start managed Signet.", { state: 'unavailable' })
      }
      const credentials = getCredentials()
      if (typeof credentials?.set !== 'function' || typeof credentials?.resolve !== 'function') {
        throw new ControllerError("DSH's credential store is unavailable, so DSH cannot store the managed Signet access key.", { state: 'misconfigured' })
      }
      if (!await acquireOwner()) {
        throw new ControllerError('Another DSH host or plugin instance already owns this managed Signet workspace.', { state: 'unavailable' })
      }
      if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
      let downloaded
      try {
        downloaded = await download({ manifest, componentDirectory, fetchImpl, signal })
      } catch (downloadError) {
        if (disposed || ticket !== runId || signal.aborted || downloadError?.name === 'AbortError') throw new SupersededError()
        throw new ControllerError(`The Signet service could not be downloaded and verified: ${messageOf(downloadError)} Nothing was installed or started.`, { state: 'unavailable', cause: downloadError })
      }
      if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
      activity = 'initializing'
      let port
      try {
        port = await allocatePort()
      } catch (portError) {
        throw new ControllerError(`No loopback port could be allocated for Signet: ${messageOf(portError)}`, { state: 'unavailable', cause: portError })
      }
      if (!existsSync(join(workspace, 'agent.yaml'))) {
        try {
          await initializeWorkspace({ executable: downloaded.executable, workspace, signal })
        } catch (initializeError) {
          if (disposed || ticket !== runId || signal.aborted || initializeError?.name === 'AbortError') throw new SupersededError()
          throw new ControllerError(`The Signet workspace could not be initialized: ${messageOf(initializeError)}`, { state: 'unavailable', cause: initializeError })
        }
      }
      if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
      activity = 'bootstrapping'
      let apiKey
      try {
        const username = `dsh-${randomUUID()}`
        const password = randomBytes(32).toString('base64url')
        const created = await bootstrapKey({
          executable: downloaded.executable,
          workspace,
          port,
          subprocess: getSubprocess(),
          username,
          password,
          agentId: settings.agentId,
          fetchImpl,
        })
        apiKey = created?.apiKey
      } catch (bootstrapError) {
        if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
        const stateName = isManagedAuthError(bootstrapError) ? 'misconfigured' : 'unavailable'
        throw new ControllerError(`The Signet access key could not be created: ${messageOf(bootstrapError)}`, { state: stateName, cause: bootstrapError })
      }
      if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
      if (typeof apiKey !== 'string' || apiKey === '') {
        throw new ControllerError('Signet did not return an access key during setup.', { state: 'unavailable' })
      }
      try {
        await credentials.set(MANAGED_SIGNET_KEY_REF, apiKey)
      } catch (credentialError) {
        throw new ControllerError(`DSH could not store the managed Signet access key: ${messageOf(credentialError)}`, { state: 'misconfigured', cause: credentialError })
      }
      if (disposed || ticket !== runId || signal.aborted) throw new SupersededError()
      activity = 'starting'
      await startSupervisedLoop(ticket, {
        executable: downloaded.executable,
        afterReady: async () => {
          await writeEnabledState()
          enabled = true
        },
      })
    } catch (setupError) {
      if (setupError instanceof SupersededError || disposed) return
      if (setupError instanceof ControllerError) {
        setState(setupError.state, setupError.message)
        return
      }
      const stateName = isAuthError(setupError) || isManagedAuthError(setupError) ? 'misconfigured' : 'unavailable'
      setState(stateName, messageOf(setupError))
    }
  }

  function setup() {
    if (disposed) return Promise.resolve(snapshot())
    if (setupTask !== undefined) return setupTask
    if (state === 'ready' && enabled) return Promise.resolve(snapshot())
    setupTask = runSetup().catch(setupError => {
      if (!(setupError instanceof SupersededError) && !disposed) setState('unavailable', messageOf(setupError))
    }).finally(() => { setupTask = undefined })
    return setupTask
  }

  async function stop() {
    if (disposed) return
    disposed = true
    await haltRuntime()
    if (setupTask !== undefined) {
      try {
        await setupTask
      } catch (setupError) {
        log('signet-memory: managed setup did not finish during shutdown:', setupError)
      }
    }
    await releaseOwner()
  }

  return { init, setup, stop, snapshot, getClient }
}

/**
 * Adapt the controller's current SignetClient to the exact methods the memory tools use.
 * Calls before the managed service is ready fail without touching the network.
 * @param {ReturnType<typeof createManagedSignetController>} controller - Managed controller.
 * @returns Signal/recall/lineage/remember facade compatible with the adapter's tools.
 */
export function managedSignetClient(controller) {
  const current = () => {
    const client = controller.getClient()
    if (client === undefined) throw new SignetError('Managed Signet memory is not ready. Check the plugin status and wait for setup to finish.')
    return client
  }
  return {
    health(signal) {
      return current().health(signal)
    },
    memory(id, signal) {
      return current().memory(id, signal)
    },
    recall(query, sessionKey, signal, project) {
      return current().recall(query, sessionKey, signal, project)
    },
    lineage(id, signal) {
      return current().lineage(id, signal)
    },
    remember(input, signal, idempotencyKey) {
      return current().remember(input, signal, idempotencyKey)
    },
  }
}
