window.__ModuleLoader__.load({
  id: '@agent-interop/signet-memory',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const MANAGED_ROUTE = '/api/signet-memory/managed'
    const STYLE = `
      .signet-settings { display: grid; gap: 18px; max-width: 760px; color: var(--dsw-alias-label-primary); }
      .signet-settings p { margin: 0; }
      .signet-settings h3 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
      .signet-settings h4 { margin: 0 0 6px; font-size: 14px; line-height: 22px; font-weight: 600; }
      .signet-settings-grid { display: grid; gap: 14px; }
      .signet-settings-field { display: grid; gap: 5px; }
      .signet-settings-field > label { font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
      .signet-settings-field input[type="text"],
      .signet-settings-field input[type="number"],
      .signet-settings-field select { box-sizing: border-box; width: 100%; padding: 6px 8px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-sm); background: transparent; color: inherit; font: inherit; }
      .signet-settings-check { display: flex; align-items: center; gap: 8px; font-size: 13px; }
      .signet-settings-hint { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
      .signet-settings-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
      .signet-settings-button { border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-sm); padding: 5px 12px; background: var(--dsw-alias-button-elevated-fill); color: inherit; font: inherit; font-size: 13px; cursor: pointer; }
      .signet-settings-button:disabled { opacity: 0.55; cursor: default; }
      .signet-settings-note { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
      .signet-settings-section { display: grid; gap: 8px; padding: 12px 14px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); }
      .signet-settings-facts { display: grid; grid-template-columns: minmax(96px, max-content) minmax(0, 1fr); gap: 4px 12px; margin: 0; font-size: 12px; line-height: 18px; }
      .signet-settings-facts dt { color: var(--dsw-alias-label-secondary); }
      .signet-settings-facts dd { margin: 0; overflow-wrap: anywhere; }
      .signet-settings-code { overflow-wrap: anywhere; word-break: break-all; font-size: 12px; }
      .signet-settings-list { margin: 0; padding-left: 18px; font-size: 13px; line-height: 20px; }
      .signet-settings-list li { margin: 3px 0; }
      .signet-settings-error { color: var(--dsw-alias-label-primary); font-weight: 500; }
      .signet-settings-details { border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); padding: 10px 12px; }
      .signet-settings-details > summary { cursor: pointer; font-weight: 500; font-size: 13px; }
      .signet-settings-details-body { padding-top: 10px; }
    `
    const FIELDS = [
      { key: 'daemonUrl', label: 'Signet daemon URL', kind: 'text', placeholder: 'http://127.0.0.1:3850', hint: 'Leave empty to keep automatic recall and memory tools disabled.' },
      { key: 'agentId', label: 'Shared agent ID', kind: 'text', fallback: 'deepseek-harness' },
      { key: 'apiKeyEnv', label: 'Bearer token environment variable', kind: 'text', fallback: 'SIGNET_API_KEY', hint: 'Only the variable name is stored here; keep the token in the environment.' },
      { key: 'visibility', label: 'Visibility', kind: 'select', options: ['private', 'global'], fallback: 'private' },
      { key: 'scope', label: 'Signet scope', kind: 'text', hint: 'Optional Signet scope filter.' },
      { key: 'projectFromWorkspace', label: 'Use the current workspace as the Signet project', kind: 'boolean', fallback: false },
      { key: 'project', label: 'Fallback or fixed project', kind: 'text', hint: 'Fallback when workspace detection is on; the fixed project when it is off.' },
      { key: 'globalProject', label: 'Global project', kind: 'text', hint: 'Also recall shared preferences and general tips from this project.' },
      { key: 'autoRecall', label: 'Automatically recall memories on new user turns', kind: 'boolean', fallback: false },
      { key: 'allowWrites', label: 'Allow memory writes', kind: 'boolean', fallback: false },
      { key: 'requireConfirmation', label: 'Require confirmation for each write', kind: 'boolean', fallback: true },
      { key: 'recallTimeoutMs', label: 'Recall timeout (ms)', kind: 'number', fallback: 15000, min: 100, max: 120000, step: 1, hint: 'How long recall and read requests may wait before being skipped or reported as failed.' },
      { key: 'memoryTimeoutMs', label: 'Memory write timeout (ms)', kind: 'number', fallback: 30000, min: 100, max: 120000, step: 1, hint: 'How long remember and supersede requests may wait for Signet to store and embed the text.' },
      { key: 'timeoutMs', label: 'Legacy timeout override (ms)', kind: 'number', min: 100, max: 120000, step: 1, hint: 'When set, applies to both recall and writes unless their own timeout is set.' },
      { key: 'limit', label: 'Maximum recalled memories per turn', kind: 'number', fallback: 5, min: 1, max: 20, step: 1 },
      { key: 'maxChars', label: 'Maximum recalled characters', kind: 'number', fallback: 8000, min: 100, max: 50000, step: 1 },
      { key: 'minScore', label: 'Minimum recall score', kind: 'number', min: 0, max: 1, step: 0.01 },
      { key: 'sessionKeyPrefix', label: 'Session key prefix', kind: 'text', fallback: 'dsh' },
    ]
    const MANAGED_FIELDS = FIELDS.filter(field => field.key !== 'daemonUrl' && field.key !== 'apiKeyEnv')
    const EXTERNAL_FIELDS = FIELDS.map(field => field.key === 'daemonUrl'
      ? {
        ...field,
        label: 'External Signet daemon URL',
        hint: 'Legacy external mode: DSH contacts this separately operated daemon. It does not install, start, or supervise it.',
      }
      : field)
    const ACTIVITY_TEXT = {
      downloading: 'Downloading the Signet service and verifying its size and SHA-256…',
      initializing: 'Initializing the dedicated local Signet workspace…',
      bootstrapping: 'Creating the scoped Signet access key…',
      starting: 'Starting Signet and checking its authenticated readiness…',
    }

    function messageOf(error) {
      return error instanceof Error ? error.message : String(error)
    }

    async function readJson(path, init) {
      const url = new URL(path, document.baseURI)
      const carrier = globalThis.__DSH_TRANSPORT__ && globalThis.__DSH_TRANSPORT__.fetch
      const response = carrier ? await carrier(url.href, init) : await fetch(url.href, init)
      let body
      try { body = await response.json() } catch { body = undefined }
      if (!response.ok) {
        const error = new Error(body && typeof body.error === 'string' ? body.error : 'Signet setup request failed (' + response.status + ')')
        error.status = response.status
        throw error
      }
      return body
    }

    function draftFrom(fields, value) {
      const draft = {}
      for (const field of fields) {
        const current = value?.[field.key]
        if (current !== undefined && current !== null) draft[field.key] = current
        else if (field.kind === 'boolean') draft[field.key] = field.fallback ?? false
        else draft[field.key] = field.fallback === undefined ? '' : String(field.fallback)
      }
      return draft
    }

    function Field({ field, value, disabled, idPrefix, onChange }) {
      const id = `${idPrefix}-${field.key}`
      const hintId = field.hint === undefined ? undefined : `${id}-hint`
      const hint = field.hint === undefined ? null : h('span', { className: 'signet-settings-hint', id: hintId }, field.hint)
      if (field.kind === 'boolean') {
        return h('div', { className: 'signet-settings-field' },
          h('label', { className: 'signet-settings-check', htmlFor: id },
            h('input', {
              id, type: 'checkbox', checked: Boolean(value), disabled,
              'aria-describedby': hintId, onChange: event => onChange(event.target.checked),
            }),
            field.label,
          ),
          hint,
        )
      }
      const control = field.kind === 'select'
        ? h('select', { id, value: value ?? '', disabled, 'aria-describedby': hintId, onChange: event => onChange(event.target.value) },
          field.options.map(option => h('option', { key: option, value: option }, option)))
        : h('input', {
          id, type: field.kind === 'number' ? 'number' : 'text', value: value ?? '', disabled,
          placeholder: field.placeholder, min: field.min, max: field.max, step: field.step,
          autoComplete: 'off', spellCheck: false, 'aria-describedby': hintId,
          onChange: event => onChange(event.target.value),
        })
      return h('div', { className: 'signet-settings-field' },
        h('label', { htmlFor: id }, field.label),
        control,
        hint,
      )
    }

    function SettingsEditor({ form, state, fields, note }) {
      const revision = state?.revision
      const [draft, setDraft] = React.useState(() => draftFrom(fields, state?.value))
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState(null)
      const idPrefix = React.useId()

      React.useEffect(() => {
        setDraft(draftFrom(fields, state?.value))
        setMessage(null)
      }, [revision])

      if (!state || state.status === 'loading') return h('p', { role: 'status' }, 'Loading Signet memory settings…')
      if (state.status !== 'ready') return h('p', { role: 'status' }, 'Signet memory settings are unavailable in this profile.')

      const writable = state.writable && !busy

      async function save() {
        const ops = []
        for (const field of fields) {
          const value = draft[field.key]
          if (field.kind === 'boolean') {
            ops.push({ op: 'set', path: [field.key], value: Boolean(value) })
          } else if (field.kind === 'number') {
            const text = String(value ?? '').trim()
            if (text === '') {
              ops.push({ op: 'unset', path: [field.key] })
              continue
            }
            const number = Number(text)
            if (!Number.isFinite(number) || (field.step === 1 && !Number.isInteger(number))
              || (field.min !== undefined && number < field.min)
              || (field.max !== undefined && number > field.max)) {
              setMessage({ role: 'alert', text: `${field.label} is outside its allowed range.` })
              return
            }
            ops.push({ op: 'set', path: [field.key], value: number })
          } else {
            const text = String(value ?? '').trim()
            if (text === '') ops.push({ op: 'unset', path: [field.key] })
            else ops.push({ op: 'set', path: [field.key], value: text })
          }
        }
        setBusy(true)
        setMessage(null)
        try {
          const saved = await form.mutate(ops, state.revision)
          setMessage(saved
            ? { role: 'status', text: 'Saved. The plugin reloads with these settings.' }
            : { role: 'alert', text: 'The settings were not accepted. Check the values and the profile permissions.' })
        } catch (error) {
          setMessage({ role: 'alert', text: messageOf(error) })
        } finally {
          setBusy(false)
        }
      }

      return h(React.Fragment, null,
        note && h('p', { className: 'signet-settings-note' }, note),
        h('div', { className: 'signet-settings-grid' },
          fields.map(field => h(Field, {
            key: field.key, field, idPrefix, disabled: !writable,
            value: draft[field.key],
            onChange: next => setDraft(current => ({ ...current, [field.key]: next })),
          })),
        ),
        h('div', { className: 'signet-settings-actions' },
          h('button', { type: 'button', className: 'signet-settings-button', disabled: !writable, onClick: () => { void save() } },
            busy ? 'Saving…' : 'Save settings'),
          h('span', { className: 'signet-settings-hint', role: message?.role, 'aria-live': 'polite' }, message?.text ?? ''),
        ),
      )
    }

    function ManifestFacts({ manifest, workspace, componentDirectory }) {
      return h('section', { className: 'signet-settings-section', 'aria-label': 'Pinned Signet service' },
        h('h4', null, 'Pinned Signet service'),
        h('dl', { className: 'signet-settings-facts' },
          h('dt', null, 'Service'),
          h('dd', null, `Signet ${manifest.version} — DSH A11y fork`),
          h('dt', null, 'Size'),
          h('dd', null, `${manifest.size} bytes`),
          h('dt', null, 'SHA-256'),
          h('dd', null, h('code', { className: 'signet-settings-code' }, manifest.sha256)),
          h('dt', null, 'Licence'),
          h('dd', null, manifest.license),
          h('dt', null, 'Source'),
          h('dd', null, h('a', { href: manifest.source, target: '_blank', rel: 'noreferrer' }, manifest.source)),
          h('dt', null, 'Release file'),
          h('dd', null, h('code', { className: 'signet-settings-code' }, manifest.url)),
          h('dt', null, 'Managed workspace'),
          h('dd', null, h('code', { className: 'signet-settings-code' }, workspace)),
          h('dt', null, 'Managed service files'),
          h('dd', null, h('code', { className: 'signet-settings-code' }, componentDirectory)),
        ),
      )
    }

    function PrivacyDisclosure() {
      return h('section', { className: 'signet-settings-section', 'aria-label': 'Local storage and model use' },
        h('h4', null, 'Local storage and model privacy'),
        h('ul', { className: 'signet-settings-list' },
          h('li', null, 'Signet stores memories in a dedicated workspace on this computer. Disabling the plugin or quitting DSH stops the service but keeps the workspace so memories survive for the next start.'),
          h('li', null, 'When memory is used, DSH adds relevant memory text to your model requests. That content may therefore be sent to the model provider you configured in DSH and handled under that provider\'s terms.'),
          h('li', null, 'The managed Signet service listens only on the loopback address 127.0.0.1. DSH downloads the pinned service from GitHub, verifies its exact size and SHA-256, creates a scoped access key stored in DSH credentials, and starts it while this plugin is enabled.'),
          h('li', null, 'No Signet file is downloaded, no workspace is created, and no service is started until you choose the setup button below.'),
        ),
      )
    }

    function ManagedSetup({ form, state, subscribe }) {
      const [data, setData] = React.useState(null)
      const [loadError, setLoadError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [waiting, setWaiting] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const alive = React.useRef(true)

      async function refresh() {
        try {
          const next = await readJson(MANAGED_ROUTE)
          if (!alive.current) return
          setData(next)
          setLoadError(null)
        } catch (error) {
          if (alive.current) setLoadError(messageOf(error))
        }
      }

      React.useEffect(() => {
        alive.current = true
        let stop = () => {}
        void refresh()
        try {
          stop = subscribe?.(() => { void refresh() }) ?? stop
        } catch (error) {
          console.warn('signet-memory could not subscribe to plugin changes:', error)
        }
        return () => {
          alive.current = false
          stop?.()
        }
      }, [subscribe])

      React.useEffect(() => {
        if (!waiting && data?.state !== 'starting') return
        const timer = setInterval(() => { void refresh() }, 1_500)
        return () => clearInterval(timer)
      }, [waiting, data])

      React.useEffect(() => {
        if (!waiting || !data) return
        if (data.state === 'ready' || data.state === 'unavailable' || data.state === 'misconfigured') setWaiting(false)
      }, [waiting, data])

      async function startSetup() {
        if (busy || waiting) return
        setBusy(true)
        setNotice(null)
        try {
          await readJson(MANAGED_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ confirm: true }),
          })
          if (!alive.current) return
          setWaiting(true)
          await refresh()
        } catch (error) {
          if (alive.current) setNotice({ role: 'alert', text: messageOf(error) })
        } finally {
          if (alive.current) setBusy(false)
        }
      }

      if (!data) {
        return h('div', { className: 'signet-settings' },
          h('style', null, STYLE),
          loadError
            ? h('div', { role: 'alert' },
              h('p', { className: 'signet-settings-error' }, 'Could not read the Signet setup status: ' + loadError),
              h('button', { type: 'button', className: 'signet-settings-button', onClick: () => { void refresh() } }, 'Retry'))
            : h('p', { role: 'status' }, 'Checking managed Signet setup…'),
        )
      }

      const starting = data.state === 'starting' || busy
      const unsupported = data.supported === false
      const setupButtonLabel = starting
        ? 'Setting up Signet…'
        : (data.state === 'unavailable' || data.state === 'misconfigured')
          ? 'Set up again'
          : 'Download, set up, and start Signet'

      return h('div', { className: 'signet-settings' },
        h('style', null, STYLE),
        h('h3', null, 'Local Signet memory'),
        h('p', { className: 'signet-settings-note' },
          'DSH can download the pinned Signet service, initialize a dedicated memory workspace here, and start and supervise it while this plugin is enabled.'),
        loadError && h('p', { className: 'signet-settings-error', role: 'alert' }, 'Could not read the Signet setup status: ' + loadError),
        !data.loaded && h('p', { role: 'status' }, 'Checking managed Signet setup…'),
        data.loaded && data.state === 'disabled' && h('p', { role: 'status' },
          'Managed Signet is not set up. Nothing has been downloaded or started.'),
        data.loaded && data.state === 'starting' && h(React.Fragment, null,
          h('p', { role: 'status', 'aria-live': 'polite' }, ACTIVITY_TEXT[data.activity] ?? 'Starting Signet…'),
          data.error && h('p', { className: 'signet-settings-error', role: 'alert' }, data.error)),
        data.loaded && data.state === 'ready' && h('p', { role: 'status', 'aria-live': 'polite' },
          'Local Signet memory is ready.'),
        data.loaded && (data.state === 'unavailable' || data.state === 'misconfigured') && h('p', { className: 'signet-settings-error', role: 'alert' },
          data.error ?? (data.state === 'misconfigured'
            ? 'Managed Signet is misconfigured. Choose Set up again to repair it.'
            : 'Managed Signet is unavailable. Choose Set up again to retry.')),
        unsupported && h('p', { className: 'signet-settings-error', role: 'alert' },
          'Managed Signet setup is available only on Windows x64. The legacy external daemon mode remains available for other platforms.'),
        h(ManifestFacts, { manifest: data.manifest, workspace: data.workspace, componentDirectory: data.componentDirectory }),
        h(PrivacyDisclosure),
        h('div', { className: 'signet-settings-actions' },
          data.state !== 'ready' && h('button', {
            type: 'button', className: 'signet-settings-button',
            disabled: unsupported || starting || waiting || !data.loaded,
            'aria-busy': busy || data.state === 'starting',
            onClick: () => { void startSetup() },
          }, setupButtonLabel),
        ),
        notice && h('p', { className: 'signet-settings-error', role: 'alert' }, notice.text),
        state?.status === 'ready'
          ? h('details', { className: 'signet-settings-details' },
            h('summary', null, 'Memory options'),
            h('div', { className: 'signet-settings-details-body' },
              h('p', { className: 'signet-settings-hint' },
                'These options are stored in this DSH profile. Changing the agent ID after managed setup requires choosing Set up again.'),
              h(SettingsEditor, { form, state, fields: MANAGED_FIELDS })))
          : h('p', { className: 'signet-settings-hint' },
            'Memory options will become available when the profile settings finish loading. Setup is still available above.'),
      )
    }

    function ExternalSettings({ form, state }) {
      return h('div', { className: 'signet-settings' },
        h('style', null, STYLE),
        h('h3', null, 'External Signet daemon (legacy)'),
        h('p', { className: 'signet-settings-note' },
          'Legacy external mode connects DSH to a Signet daemon that you install, configure, and operate separately. DSH does not download, start, or supervise the service in this mode.'),
        h(SettingsEditor, { form, state, fields: EXTERNAL_FIELDS }),
      )
    }

    function SettingsPage({ form, subscribe }) {
      const state = form?.state
      // Managed setup owns a separate authenticated route and does not need the profile form to be ready.
      // Keep it reachable while that form is loading (or if it never resolves), without offering a URL field.
      if (!state || state.status === 'loading') return h(ManagedSetup, { form, state, subscribe })
      if (state.status !== 'ready') return h('p', { role: 'status' }, 'Signet memory settings are unavailable in this profile.')
      const url = typeof state.value?.daemonUrl === 'string' ? state.value.daemonUrl.trim() : ''
      if (url !== '') return h(ExternalSettings, { form, state })
      return h(ManagedSetup, { form, state, subscribe })
    }

    function SignetSettings(props) {
      if (props.view === 'summary') return h('span', null, 'Set up local Signet memory or configure the legacy external daemon, scope, recall, writes, and timeouts.')
      return h(SettingsPage, props)
    }

    return {
      name: 'signet-memory-settings',
      inject: ['slots'],
      apply(ctx) {
        const subscribe = listener => {
          try {
            const remote = typeof ctx.get === 'function' ? ctx.get('remote') : ctx.remote
            if (typeof remote?.$on === 'function') return remote.$on('plugin-manager/changed', listener)
          } catch (error) {
            console.warn('signet-memory could not subscribe to plugin changes:', error)
          }
          return () => {}
        }
        ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: '@agent-interop/signet-memory#signet-memory',
        }, props => h(SignetSettings, { ...props, subscribe }))))
      },
    }
  },
})
