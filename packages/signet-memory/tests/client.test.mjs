import assert from 'node:assert/strict'
import { test } from 'node:test'

test('client bundle registers the Signet row settings page', async () => {
  let loaded
  globalThis.window = { __ModuleLoader__: { load(entry) { loaded = entry } } }
  try {
    await import('../client.js')
  } finally {
    delete globalThis.window
  }
  assert.equal(loaded.id, '@agent-interop/signet-memory')

  const ReactStub = { createElement() {}, useState() {}, useEffect() {}, useId() { return 'test' } }
  const plugin = loaded.factory(name => {
    assert.equal(name, 'react')
    return ReactStub
  })
  let slotName
  let registration
  let component
  const ctx = {
    effect(callback) { return callback() },
    slots: {
      inject(name, callback) { slotName = name; return callback() },
      register(options, value) { registration = options; component = value; return () => {} },
    },
  }
  plugin.apply(ctx)
  assert.equal(slotName, 'plugins.row.config')
  assert.equal(registration.name, 'plugins.row.config')
  assert.equal(registration.key, '@agent-interop/signet-memory#signet-memory')
  assert.equal(typeof component, 'function')
})
