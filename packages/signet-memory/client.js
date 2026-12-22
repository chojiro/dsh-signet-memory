window.__ModuleLoader__.load({
  id: '@agent-interop/signet-memory',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PLUGIN = 'signet-memory'
    const STYLE = `
      .signet-settings { display: grid; gap: 18px; max-width: 760px; color: var(--dsw-alias-label-primary); }
      .signet-settings p { margin: 0; }
      .signet-settings-grid { display: grid; gap: 14px; }
      .signet-settings-field { display: grid; gap: 5px; }
      .signet-settings-field > label { font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
      .signet-settings-field input[type="text"],
      .signet-settings-field input[type="number"],
      .signet-settings-field select { box-sizing: border-box; width: 100%; padding: 6px 8px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-sm); background: transparent; color: inherit; font: inherit; }
      .signet-settings-check { display: flex; align-items: center; gap: 8px; font-size: 13px; }
      .signet-settings-hint { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
      .signet-settings-actions { display: flex; gap: 10px; align-items: center; }
      .signet-settings-button { border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-sm); padding: 5px 12px; background: var(--dsw-alias-button-elevated-fill); color: inherit; font: inherit; font-size: 13px; cursor: pointer; }
      .signet-settings-button:disabled { opacity: 0.55; cursor: default; }
      .signet-settings-note { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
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

    function draftFrom(value) {
      const draft = {}
      for (const field of FIELDS) {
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

    function SettingsForm({ form }) {
      const state = form?.state
      const revision = state?.revision
      const [draft, setDraft] = React.useState(() => draftFrom(state?.value))
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState(null)
      const idPrefix = React.useId()

      React.useEffect(() => {
        setDraft(draftFrom(state?.value))
        setMessage(null)
      }, [revision])

      if (!state || state.status === 'loading') return h('p', { role: 'status' }, 'Loading Signet memory settings…')
      if (state.status !== 'ready') return h('p', { role: 'status' }, 'Signet memory settings are unavailable in this profile.')

      const writable = state.writable && !busy

      async function save() {
        const ops = []
        for (const field of FIELDS) {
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
          setMessage({ role: 'alert', text: error instanceof Error ? error.message : String(error) })
        } finally {
          setBusy(false)
        }
      }

      return h(React.Fragment, null,
        h('style', null, STYLE),
        h('div', { className: 'signet-settings' },
          h('p', { className: 'signet-settings-note' },
            'These settings are stored in this DSH profile. The adapter makes no request while the daemon URL is empty.'),
          h('div', { className: 'signet-settings-grid' },
            FIELDS.map(field => h(Field, {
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
        ),
      )
    }

    function SignetSettings(props) {
      if (props.view === 'summary') return h('span', null, 'Configure the Signet connection, workspace scope, recall, writes, and timeouts.')
      return h(SettingsForm, { form: props.form })
    }

    return {
      name: 'signet-memory-settings',
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: '@agent-interop/signet-memory#signet-memory',
        }, SignetSettings)))
      },
    }
  },
})
