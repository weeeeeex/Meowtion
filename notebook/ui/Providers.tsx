import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowsClockwise, CaretDown, PencilSimple, Plus, Trash } from '@phosphor-icons/react'
import { rpc } from './bridge'
import type { Workspace } from './types'
import './Providers.css'

type Provider = {
  id: string
  name: string
  source: 'local' | 'opencode'
  enabled: boolean
  baseUrl?: string
  hasKey?: boolean
  models: string[]
}

type View =
  | { mode: 'list' }
  | { mode: 'edit'; provider?: Provider }
  | { mode: 'remove'; provider: Provider }

const presets = [
  { label: 'OpenAI-compatible', name: '', url: '', example: 'model-id' },
  { label: 'OpenAI', name: 'OpenAI', url: 'https://api.openai.com/v1', example: 'gpt-4.1-mini' },
  { label: 'OpenRouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', example: 'openai/gpt-4.1-mini' },
  { label: 'Ollama (local)', name: 'Ollama', url: 'http://localhost:11434/v1', example: 'llama3.2:latest' },
]

function endpoint(value: string) {
  try {
    if (!/^https?:\/\//i.test(value)) return
    const url = new URL(value)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return
    if (url.username || url.password || url.search || url.hash) return
    return { local }
  } catch { return }
}

function ProviderForm({ original, disabled, saving, error, clearError, back, save }: {
  original?: Provider; disabled: boolean; saving: boolean; error: string; clearError: () => void; back: () => void
  save: (data: { id?: string; name: string; baseUrl: string; apiKey: string; models: string[] }) => void
}) {
  const id = useId()
  const key = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(original?.name ?? '')
  const [url, setUrl] = useState(original?.baseUrl ?? '')
  const [models, setModels] = useState(original?.models.join('\n') ?? '')
  const [issue, setIssue] = useState<{ field: string; message: string }>()
  const baseUrl = url.trim()
  const preset = presets.find(item => item.url === baseUrl) ?? presets[0]
  const address = endpoint(baseUrl)
  const changed = original?.hasKey && baseUrl !== original.baseUrl
  const keepKey = original?.hasKey && !changed
  const needsKey = !keepKey && (changed || !address?.local)
  const keyHint = keepKey ? 'Leave blank to keep saved key' : changed ? 'New key required'
    : needsKey ? 'Required' : 'Optional on localhost'

  function changeUrl(value: string) {
    // A pasted key belongs to the endpoint it was entered for, including on preset changes.
    if (key.current && value.trim() !== baseUrl) key.current.value = ''
    setUrl(value)
  }

  function field(name: string) {
    const invalid = issue?.field === name
    return { id: `${id}-${name}`, name, 'aria-invalid': invalid, 'aria-errormessage': invalid ? `${id}-error` : undefined }
  }

  return <form className="nf-provider-form" aria-labelledby={`${id}-title`} autoComplete="off" noValidate
    onChange={() => { setIssue(undefined); clearError() }} onSubmit={event => {
      event.preventDefault()
      if (disabled) return
      const form = event.currentTarget
      function invalid(field: string, message: string) {
        setIssue({ field, message })
        const control = form.elements.namedItem(field)
        if (control instanceof HTMLElement) control.focus()
      }
      if (!name.trim()) return invalid('name', 'Enter a provider name.')
      if (!address) return invalid('baseUrl', 'Use HTTPS or local HTTP. Omit credentials, queries and fragments.')
      if (needsKey && !key.current?.value.trim()) return invalid('apiKey', changed
        ? 'Enter a new key for the changed base URL.' : 'Enter an API key for this provider.')
      const ids = models.split(/[,\r\n]/).map(item => item.trim()).filter(Boolean)
      if (!ids.length) return invalid('models', 'Enter at least one model ID.')
      save({ ...(original && { id: original.id }), name: name.trim(), baseUrl,
        apiKey: key.current!.value.trim(), models: [...new Set(ids)] })
    }}>
    <div className="nf-provider-bar">
      <button type="button" className="nf-settings-icon" aria-label="Back to API providers" title="Back to API providers (Esc)"
        disabled={saving} onClick={back}><ArrowLeft size={16} aria-hidden /></button>
      <h3 id={`${id}-title`}>{original ? 'Edit provider' : 'Add provider'}</h3>
    </div>
    <label htmlFor={`${id}-preset`}>Preset</label>
    <div className="nf-provider-preset">
      <select id={`${id}-preset`} name="preset" value={preset.url} autoFocus={!original} disabled={saving}
        onChange={event => {
          const next = presets[event.currentTarget.selectedIndex]
          if (!name.trim() || name === preset.name) setName(next.name)
          changeUrl(next.url)
        }}>
        {presets.map(item => <option key={item.label} value={item.url}>{item.label}</option>)}
      </select>
      <CaretDown size={13} aria-hidden />
    </div>
    <label htmlFor={`${id}-name`}>Name</label>
    <input {...field('name')} required autoFocus={!!original} disabled={saving} spellCheck={false}
      placeholder="Provider name" value={name} onChange={event => setName(event.target.value)} />
    <label htmlFor={`${id}-baseUrl`}>Base URL</label>
    <div>
      <input {...field('baseUrl')} type="url" required disabled={saving} spellCheck={false} aria-describedby={`${id}-path`}
        placeholder="https://example.com/v1" value={url} onChange={event => changeUrl(event.target.value)} />
      <small id={`${id}-path`}>Include the API path, e.g. /v1.</small>
    </div>
    <label htmlFor={`${id}-apiKey`}>API key</label>
    <input {...field('apiKey')} type="password" ref={key} required={needsKey} disabled={saving}
      autoComplete="new-password" spellCheck={false} placeholder={keyHint} title={keyHint} />
    <label htmlFor={`${id}-models`}>Models</label>
    <div>
      <textarea {...field('models')} required rows={3} disabled={saving} spellCheck={false} placeholder={preset.example}
        aria-describedby={`${id}-help`} value={models} onChange={event => setModels(event.target.value)} />
      <small id={`${id}-help`}>Exact IDs, separated by commas or lines.</small>
    </div>
    {(issue || error) && <div id={`${id}-error`} role="alert">{issue?.message || error}</div>}
    <footer>
      <button type="button" disabled={saving} onClick={back}>Cancel</button>
      <button type="submit" className="nf-provider-save" data-action="save" disabled={disabled}>{saving ? 'Saving…' : 'Save'}</button>
    </footer>
  </form>
}

export default function Providers({ w }: { w: Workspace }) {
  const section = useRef<HTMLElement>(null)
  const restore = useRef('')
  const question = useId()
  const [view, setView] = useState<View>({ mode: 'list' })
  const [providers, setProviders] = useState<Provider[] | null>(null)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const disabled = pending || loading || w.modelLoading || w.loadingLevels || w.busyId !== null
  const confirming = view.mode === 'remove'

  useEffect(() => {
    let active = true
    rpc<Provider[]>('providers').then(items => {
      if (active) setProviders(items)
    }).catch(() => {
      if (!active) return
      setProviders(null)
      setError('Couldn’t load API providers. Refresh to try again.')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [revision])

  useLayoutEffect(() => {
    if (view.mode === 'edit') section.current?.closest('[role="tabpanel"]')?.scrollTo({ top: 0 })
  }, [view])

  useLayoutEffect(() => {
    const root = section.current!
    if (!disabled && restore.current) {
      const target = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(button =>
        button.dataset.action === restore.current && !button.disabled)
      if (document.activeElement === document.body) (target ?? root.querySelector('button'))?.focus()
      restore.current = ''
    }
    if (error) root.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' })
  }, [view, error, disabled])

  function show(next: View) {
    setError('')
    setView(next)
  }

  function back() {
    if (pending || view.mode === 'list') return
    restore.current = view.provider ? `${view.mode}:${view.provider.id}` : 'add'
    show({ mode: 'list' })
  }

  function refresh() {
    setLoading(true)
    setError('')
    setRevision(value => value + 1)
    w.loadModels()
  }

  async function mutate(op: 'saveProvider' | 'toggleProvider' | 'removeProvider', args: Record<string, unknown>, focus: string) {
    if (disabled) return
    setPending(true)
    setError('')
    try {
      await rpc<null>(op, args)
    } catch {
      restore.current = op === 'saveProvider' ? 'save' : op === 'removeProvider' ? 'cancel' : focus
      // Keep transport errors out of the UI: they may contain the submitted credentials.
      setError(op === 'saveProvider' ? 'Couldn’t save this provider. Check its details and try again.'
        : op === 'removeProvider' ? 'Couldn’t remove this provider. Try again.' : 'Couldn’t update this provider. Try again.')
      return
    } finally { setPending(false) }
    restore.current = focus
    show({ mode: 'list' })
    refresh()
  }

  return <section ref={section} className="nf-providers" aria-label="API providers" onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && view.mode !== 'list') {
      event.preventDefault()
      back()
    }
  }}>
    {view.mode === 'edit' ? <ProviderForm original={view.provider} disabled={disabled} saving={pending}
      error={error} clearError={() => setError('')} back={back}
      save={data => mutate('saveProvider', data, data.id ? `edit:${data.id}` : 'add')} /> : <>
      <div className="nf-provider-bar">
        <h3>API providers</h3>
        <button type="button" className="nf-settings-icon" aria-label="Refresh providers and models"
          title="Refresh providers and models" aria-busy={loading || pending || w.modelLoading} disabled={disabled || confirming}
          onClick={refresh}><ArrowsClockwise size={16} aria-hidden /></button>
        <button type="button" className="nf-provider-add" data-action="add" disabled={disabled || confirming || !providers}
          onClick={() => show({ mode: 'edit' })}><Plus size={14} aria-hidden />Add provider</button>
      </div>
      {error && <div role="alert">{error}</div>}
      {loading && !providers ? <p role="status">Loading providers…</p>
        : w.busyId !== null ? <p role="status">Wait for the current reply to finish before changing providers.</p>
        : providers?.length === 0 && <p>No providers yet. Add one to use its models in chat.</p>}
      {!!providers?.length && <ul>
        {providers.map(provider => {
          const { id, name, source, models, enabled } = provider
          const toggle = `${enabled ? 'Disable' : 'Enable'} ${name}`
          return <li key={id} data-provider-id={id} data-source={source}>
            {confirming && view.provider.id === id ? <>
              <span className="nf-provider-question" id={question}>Remove <strong>{name}</strong>?</span>
              <button type="button" className="nf-provider-confirm" disabled={disabled} aria-describedby={question}
                onClick={() => mutate('removeProvider', { id }, 'add')}>{pending ? 'Removing…' : 'Remove'}</button>
              <button type="button" key="cancel" autoFocus disabled={pending} aria-describedby={question}
                data-action="cancel" onClick={back}>Cancel</button>
            </> : <>
              <span className="nf-provider-name" title={name}>
                <strong>{name}</strong>
                <small title={models.join(', ')}>{source === 'opencode' ? 'OpenCode' : 'Local'} · {models.length} {models.length === 1 ? 'model' : 'models'}</small>
              </span>
              {source === 'local' && <>
                <button type="button" className="nf-settings-icon" disabled={disabled || confirming} data-action={`edit:${id}`}
                  title="Edit provider" aria-label={`Edit ${name}`} onClick={() => show({ mode: 'edit', provider })}>
                  <PencilSimple size={16} aria-hidden />
                </button>
                <button type="button" className="nf-settings-icon nf-provider-remove" disabled={disabled || confirming}
                  data-action={`remove:${id}`} title="Remove provider" aria-label={`Remove ${name}`}
                  onClick={() => show({ mode: 'remove', provider })}><Trash size={16} aria-hidden /></button>
              </>}
              <button type="button" role="switch" aria-checked={enabled} aria-label={toggle} title={toggle}
                disabled={disabled || confirming} data-action={`toggle:${id}`}
                onClick={() => mutate('toggleProvider', { id, enabled: !enabled }, `toggle:${id}`)}>
                <span className="nf-settings-track" aria-hidden />
              </button>
            </>}
          </li>
        })}
      </ul>}
    </>}
  </section>
}
