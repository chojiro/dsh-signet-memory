import { createHash } from 'node:crypto'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

/** Normalize a session directory into a stable Signet project key. */
export function normalizeProjectPath(value) {
  if (typeof value !== 'string') return undefined
  let text = value.trim().replaceAll('\\', '/')
  if (text === '') return undefined
  if (!/^\/$/.test(text) && !/^[A-Za-z]:\/$/.test(text)) text = text.replace(/\/+$/, '')
  if (/^[A-Za-z]:\//.test(text) || text.startsWith('//')) text = text.toLowerCase()
  return text
}

/** A failed Signet request, with only safe diagnostic fields. */
export class SignetError extends Error {
  constructor(message, options = {}) {
    super(message, options)
    this.name = 'SignetError'
    if (options.status !== undefined) this.status = options.status
  }
}

function stringOption(value, name) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new TypeError(`${name} must be a string`)
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function integerOption(value, name, fallback, min, max) {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`${name} must be an integer from ${min} through ${max}`)
  return value
}

function booleanOption(value, name, fallback) {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new TypeError(`${name} must be a boolean`)
  return value
}

function liveValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

function plainConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const plain = {}
  for (const key of Object.keys(raw)) plain[key] = liveValue(raw[key])
  return plain
}

function readCommonConfig(raw) {
  raw = plainConfig(raw)
  const autoRecall = booleanOption(raw.autoRecall, 'autoRecall', false)
  const allowWrites = booleanOption(raw.allowWrites, 'allowWrites', false)
  const visibility = raw.visibility ?? 'private'
  if (visibility !== 'private' && visibility !== 'global') throw new Error('visibility must be "private" or "global"')
  const apiKeyEnv = stringOption(raw.apiKeyEnv, 'apiKeyEnv') ?? 'SIGNET_API_KEY'
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)) throw new Error('apiKeyEnv must be an environment variable name')
  const agentId = stringOption(raw.agentId, 'agentId') ?? 'deepseek-harness'
  const project = stringOption(raw.project, 'project')
  const projectFromWorkspace = booleanOption(raw.projectFromWorkspace, 'projectFromWorkspace', false)
  const globalProject = stringOption(raw.globalProject, 'globalProject')
  const scope = stringOption(raw.scope, 'scope')
  const minScore = raw.minScore
  if (minScore !== undefined && (typeof minScore !== 'number' || !Number.isFinite(minScore) || minScore < 0 || minScore > 1)) throw new RangeError('minScore must be from 0 through 1')
  const legacyTimeoutMs = raw.timeoutMs === undefined ? undefined : integerOption(raw.timeoutMs, 'timeoutMs', 10000, 100, 120000)
  const recallTimeoutMs = integerOption(raw.recallTimeoutMs, 'recallTimeoutMs', legacyTimeoutMs ?? 15000, 100, 120000)
  const memoryTimeoutMs = integerOption(raw.memoryTimeoutMs, 'memoryTimeoutMs', legacyTimeoutMs ?? 30000, 100, 120000)
  return {
    agentId,
    project,
    projectFromWorkspace,
    globalProject,
    scope,
    visibility,
    autoRecall,
    allowWrites,
    requireConfirmation: booleanOption(raw.requireConfirmation, 'requireConfirmation', true),
    recallTimeoutMs,
    memoryTimeoutMs,
    limit: integerOption(raw.limit, 'limit', 5, 1, 20),
    maxChars: integerOption(raw.maxChars, 'maxChars', 8000, 100, 50000),
    minScore,
    apiKeyEnv,
    sessionKeyPrefix: stringOption(raw.sessionKeyPrefix, 'sessionKeyPrefix') ?? 'dsh',
  }
}

/**
 * Validate the bundle's config. No daemon URL means the adapter registers nothing.
 * @param raw - YAML-provided plugin config.
 */
export function readConfig(raw) {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('Signet memory config must be an object')
  raw = plainConfig(raw)
  const autoRecall = booleanOption(raw.autoRecall, 'autoRecall', false)
  const allowWrites = booleanOption(raw.allowWrites, 'allowWrites', false)
  const urlText = stringOption(raw.daemonUrl, 'daemonUrl')
  if (urlText === undefined) {
    if (autoRecall || allowWrites) throw new Error('Signet memory requires daemonUrl before autoRecall or allowWrites can be enabled')
    return undefined
  }
  let url
  try { url = new URL(urlText) } catch { throw new Error('daemonUrl must be an absolute HTTP or HTTPS URL') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('daemonUrl must use HTTP or HTTPS')
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') throw new Error('daemonUrl must not contain credentials, a query, or a fragment')
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) throw new Error('daemonUrl must use HTTPS unless it points to the local loopback interface')
  return { daemonUrl: url.href.replace(/\/$/, ''), ...readCommonConfig(raw) }
}

/**
 * Validate settings for the DSH-managed Signet path, which has no configured daemon URL.
 * @param raw - YAML-provided plugin config.
 */
export function readManagedConfig(raw) {
  raw = plainConfig(raw)
  if (raw === undefined || raw === null) return readCommonConfig({})
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('Signet memory config must be an object')
  return readCommonConfig(raw)
}

/** A deterministic revision marker for recalled content. */
export function digestContent(content) {
  return createHash('sha256').update(content).digest('hex')
}

/**
 * Small client for the documented Signet memory HTTP API.
 * It deliberately does not read Signet's database or configuration files.
 */
export class SignetClient {
  constructor(config, { fetchImpl = globalThis.fetch, env = process.env } = {}) {
    if (typeof fetchImpl !== 'function') throw new TypeError('The Signet client needs fetch')
    this.config = config
    this.fetch = fetchImpl
    this.env = env
  }

  async request(path, { method = 'GET', body, signal, headers = {}, timeoutMs = this.config.recallTimeoutMs } = {}) {
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const requestHeaders = { accept: 'application/json', ...headers }
    if (body !== undefined) requestHeaders['content-type'] = 'application/json'
    const token = this.env[this.config.apiKeyEnv]
    if (typeof token === 'string' && token !== '') requestHeaders.authorization = `Bearer ${token}`
    let response
    try {
      response = await this.fetch(this.config.daemonUrl + path, {
        method,
        headers: requestHeaders,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: combined,
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new SignetError('The Signet daemon is unavailable or did not answer in time.', { cause: error })
    }
    if (!response.ok) {
      const messages = {
        401: 'Signet authorization is required or has expired.',
        403: 'Signet denied this operation for the configured agent or scope.',
        404: 'The Signet memory was not found.',
        429: 'Signet refused the request because its rate limit was reached.',
      }
      throw new SignetError(messages[response.status] ?? `Signet returned HTTP ${response.status}.`, { status: response.status })
    }
    if (response.status === 204) return null
    const text = await response.text()
    if (text.trim() === '') return null
    try { return JSON.parse(text) } catch { throw new SignetError('Signet returned a non-JSON response.') }
  }

  async health(signal) {
    return this.request('/health/ready', { signal })
  }

  async memory(id, signal) {
    const result = await this.request(`/api/memory/${encodeURIComponent(id)}?agentId=${encodeURIComponent(this.config.agentId)}`, { signal })
    if (!result || typeof result !== 'object' || typeof result.id !== 'string') throw new SignetError('Signet returned an unexpected memory response.')
    return result
  }

  async recall(query, sessionKey, signal, project = this.config.project) {
    const { agentId, scope, limit, minScore } = this.config
    const result = await this.request('/api/memory/recall', {
      method: 'POST',
      signal,
      body: {
        query,
        limit,
        agentId,
        sessionKey,
        includeRecalled: false,
        aggregate: false,
        saveAggregate: false,
        ...(project === undefined ? {} : { project }),
        ...(scope === undefined ? {} : { scope }),
        ...(minScore === undefined ? {} : { minScore }),
      },
    })
    if (!result || !Array.isArray(result.results)) throw new SignetError('Signet returned an unexpected recall response.')
    return result.results.filter(row => row
      && row.supplementary !== true
      && typeof row.id === 'string'
      && UUID.test(row.id)
      && typeof row.content === 'string'
      && row.content.length > 0)
  }

  async lineage(id, signal) {
    const result = await this.request(`/api/memory/${encodeURIComponent(id)}/lineage?agentId=${encodeURIComponent(this.config.agentId)}`, { signal })
    if (!result || !Array.isArray(result.lineage)) throw new SignetError('Signet returned an unexpected memory lineage response.')
    return result.lineage
  }

  async remember(input, signal, idempotencyKey) {
    const { agentId, visibility } = this.config
    const project = hasOwn(input, 'project') ? input.project : this.config.project
    const scope = hasOwn(input, 'scope') ? input.scope : this.config.scope
    return this.request('/api/memory/remember', {
      method: 'POST',
      signal,
      timeoutMs: this.config.memoryTimeoutMs,
      headers: idempotencyKey === undefined ? {} : { 'idempotency-key': idempotencyKey },
      body: {
        content: input.content,
        who: 'deepseek-harness',
        sourceType: input.sourceType ?? 'dsh',
        agentId,
        visibility,
        idempotencyKey,
        ...(input.type === undefined ? {} : { type: input.type }),
        ...(input.importance === undefined ? {} : { importance: input.importance }),
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.supersedes === undefined ? {} : { supersedes: input.supersedes }),
        ...(project === undefined ? {} : { project }),
        ...(scope === undefined ? {} : { scope }),
      },
    })
  }
}
