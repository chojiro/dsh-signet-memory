import assert from 'node:assert/strict'
import { test } from 'node:test'

const ORIGINAL_FETCH = globalThis.fetch
const SNAPSHOT = {
  mode: 'managed',
  state: 'disabled',
  activity: 'idle',
  error: null,
  enabled: false,
  loaded: true,
  supported: true,
  manifest: {
    schemaVersion: 1,
    version: '1.0.1-dsh.2',
    url: 'https://github.com/chojiro/signetai/releases/download/dsh-a11y-signet-1.0.1.2/signet-win32-x64.exe',
    size: 274707456,
    sha256: 'bbcedd76413a933715983939421022aea643f1e13b6c729c98d3154442f9d5f8',
    license: 'Apache-2.0',
    source: 'https://github.com/chojiro/signetai',
  },
  workspace: 'C:\\Users\\Test\\.dsh\\signet-memory\\workspace',
  componentDirectory: 'C:\\Users\\Test\\.dsh\\components',
}

function createReactHarness() {
  const slots = []
  let cursor = 0
  let pendingEffects = []
  let dirty = false
  let hostNodes = []
  const Fragment = Symbol('Fragment')

  function useState(initial) {
    const index = cursor++
    let slot = slots[index]
    if (slot === undefined) {
      slot = slots[index] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial }
    }
    if (slot.kind !== 'state') throw new Error('hook order changed')
    const setValue = next => {
      const value = typeof next === 'function' ? next(slot.value) : next
      if (!Object.is(value, slot.value)) {
        slot.value = value
        dirty = true
      }
    }
    return [slot.value, setValue]
  }

  function useRef(initial) {
    const index = cursor++
    let slot = slots[index]
    if (slot === undefined) slot = slots[index] = { kind: 'ref', current: initial }
    if (slot.kind !== 'ref') throw new Error('hook order changed')
    return slot
  }

  function useEffect(effect, deps) {
    const index = cursor++
    let slot = slots[index]
    if (slot === undefined) slot = slots[index] = { kind: 'effect', deps: undefined, cleanup: undefined }
    if (slot.kind !== 'effect') throw new Error('hook order changed')
    const changed = slot.deps === undefined || deps === undefined
      || deps.length !== slot.deps.length
      || deps.some((value, at) => !Object.is(value, slot.deps[at]))
    if (changed) pendingEffects.push({ slot, effect, deps })
  }

  function useId() {
    return `:r${cursor++}:`
  }

  function createElement(type, props, ...children) {
    const merged = { ...(props ?? {}) }
    if (children.length === 1) merged.children = children[0]
    else if (children.length > 1) merged.children = children
    return { type, props: merged }
  }

  function expand(node) {
    if (node === null || node === undefined || node === false || node === true) return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(expand).join('')
    if (typeof node.type === 'function') return expand(node.type(node.props ?? {}))
    if (node.type === Fragment) return expand(node.props?.children)
    hostNodes.push(node)
    return expand(node.props?.children)
  }

  async function render(root) {
    let text = ''
    for (let pass = 0; pass < 30; pass += 1) {
      cursor = 0
      pendingEffects = []
      hostNodes = []
      text = expand(root)
      const effects = pendingEffects
      pendingEffects = []
      for (const item of effects) {
        if (typeof item.slot.cleanup === 'function') item.slot.cleanup()
        item.slot.deps = item.deps
        item.slot.cleanup = item.effect()
      }
      await new Promise(resolveWait => setImmediate(resolveWait))
      if (!dirty) return { text, hostNodes: hostNodes.slice() }
      dirty = false
    }
    return { text, hostNodes: hostNodes.slice() }
  }

  function unmount() {
    for (const slot of slots) {
      if (slot?.kind === 'effect' && typeof slot.cleanup === 'function') slot.cleanup()
    }
  }

  return {
    React: { createElement, useState, useEffect, useRef, useId, Fragment },
    render,
    unmount,
  }
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object') return textOf(node.props?.children)
  return ''
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

async function loadRegisteredComponent() {
  if (clientEntry === undefined) {
    globalThis.window = { __ModuleLoader__: { load(entry) { clientEntry = entry } } }
    try {
      await import('../client.js')
    } finally {
      delete globalThis.window
    }
  }
  const loaded = clientEntry
  const harness = createReactHarness()
  const plugin = loaded.factory(name => {
    assert.equal(name, 'react')
    return harness.React
  })
  let component
  const ctx = {
    effect(callback) { return callback() },
    slots: {
      inject(name, callback) { return callback() },
      register(_options, value) { component = value; return () => {} },
    },
  }
  plugin.apply(ctx)
  assert.equal(typeof component, 'function')
  return { component, harness }
}

let clientEntry

test('managed settings view shows exact service facts and disclosure with no URL field, and POSTs only after the button', async t => {
  const { component, harness } = await loadRegisteredComponent()
  const requests = []
  let started = false
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname
    requests.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path !== '/api/signet-memory/managed') return jsonResponse({ error: 'not found' }, 404)
    if ((init.method ?? 'GET') === 'POST') {
      started = true
      return jsonResponse({ accepted: true, ...SNAPSHOT, state: 'starting', activity: 'downloading' })
    }
    if (started) return jsonResponse({ ...SNAPSHOT, state: 'starting', activity: 'downloading' })
    return jsonResponse(SNAPSHOT)
  }
  const documentBefore = globalThis.document
  globalThis.document = { baseURI: 'http://127.0.0.1:3081/' }
  t.after(() => {
    harness.unmount()
    globalThis.fetch = ORIGINAL_FETCH
    if (documentBefore === undefined) delete globalThis.document
    else globalThis.document = documentBefore
  })

  const form = {
    state: { status: 'ready', value: {}, revision: 0, writable: true },
    async mutate() { return true },
  }
  const props = { view: 'page', form }
  const first = await harness.render(component(props))
  assert.match(first.text, /Local Signet memory/)
  assert.match(first.text, /274707456 bytes/)
  assert.match(first.text, /bbcedd76413a933715983939421022aea643f1e13b6c729c98d3154442f9d5f8/)
  assert.match(first.text, /Apache-2\.0/)
  assert.match(first.text, /https:\/\/github\.com\/chojiro\/signetai/)
  assert.match(first.text, /model provider you configured in DSH/)
  assert.match(first.text, /Download, set up, and start Signet/)
  assert.equal(first.text.includes('Signet daemon URL'), false)
  assert.equal(first.text.includes('External Signet daemon (legacy)'), false)
  assert.equal(first.hostNodes.some(node => node.type === 'input' && String(node.props.id ?? '').endsWith('-daemonUrl')), false)
  assert.equal(requests.filter(request => request.method === 'POST').length, 0)
  assert.equal(requests.filter(request => request.method === 'GET').length, 1)

  const button = first.hostNodes.find(node => node.type === 'button' && textOf(node.props.children) === 'Download, set up, and start Signet')
  assert.ok(button)
  button.props.onClick()
  const second = await harness.render(component(props))
  const post = requests.find(request => request.method === 'POST')
  assert.ok(post)
  assert.deepEqual(JSON.parse(post.body), { confirm: true })
  assert.match(second.text, /Downloading the Signet service/)
  const busy = second.hostNodes.find(node => node.type === 'button' && textOf(node.props.children) === 'Setting up Signet…')
  assert.ok(busy)
  assert.equal(busy.props.disabled, true)
})

test('an existing daemonUrl renders the explicitly labelled legacy external form with its URL field', async t => {
  const { component, harness } = await loadRegisteredComponent()
  let fetched = 0
  globalThis.fetch = async () => { fetched += 1; return jsonResponse({ error: 'unexpected' }, 500) }
  t.after(() => {
    harness.unmount()
    globalThis.fetch = ORIGINAL_FETCH
  })
  const form = {
    state: { status: 'ready', value: { daemonUrl: 'http://127.0.0.1:3850' }, revision: 0, writable: true },
    async mutate() { return true },
  }
  const result = await harness.render(component({ view: 'page', form }))
  assert.match(result.text, /External Signet daemon \(legacy\)/)
  assert.match(result.text, /External Signet daemon URL/)
  assert.match(result.text, /does not download, start, or supervise/)
  assert.equal(result.text.includes('Download, set up, and start Signet'), false)
  assert.equal(result.text.includes('274707456 bytes'), false)
  assert.equal(fetched, 0)
})
