import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowsClockwise, CheckCircle, FileCode, Globe, PencilSimple, PlugsConnected, Plus, ShieldCheck, TerminalWindow, Trash, WarningCircle } from '@phosphor-icons/react'
import { rpc } from './bridge'
import type { Workspace } from './types'
import './McpSettings.css'

type Server = { id: string; name: string; type: 'local' | 'remote'; enabled: boolean; source: 'meowtion' | 'config' }
type Definition = { name: string; type: 'local' | 'remote'; url: string; command: string; args: string[]; environment: Record<string, string>; headers: Record<string, string> }
type Check = { tools: string[]; count: number }
type View = { mode: 'list' } | { mode: 'edit'; server?: Server; definition?: Definition } | { mode: 'remove'; server: Server }
const blank: Definition = { name: '', type: 'remote', url: '', command: '', args: [], environment: {}, headers: {} }

function SetupGuide() {
  const [guide, setGuide] = useState<{ configUrl: string; json: string }>()
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const timer = useRef(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    rpc<{ configUrl: string; json: string }>('mcpGuide').then(result => {
      if (alive.current) setGuide(result)
    }).catch(() => { if (alive.current) setError('Couldn’t load setup guide.') })
    return () => { alive.current = false; clearTimeout(timer.current) }
  }, [])
  async function copy() {
    if (!guide?.json) return
    try {
      await navigator.clipboard.writeText(guide.json)
      if (!alive.current) return
      setError(''); setCopied(true); clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1800)
    } catch { if (alive.current) { clearTimeout(timer.current); setCopied(false); setError('Couldn’t copy. Try again.') } }
  }
  return <details className="nf-mcp-setup">
    <summary>Set up with JSON</summary>
    <p>Paste the JSON into OpenCode to transfer or install servers.</p>
    <div><code title={guide?.configUrl}>{guide?.configUrl ?? 'Loading…'}</code>
      <button type="button" disabled={!guide} aria-label="Copy MCP setup guide" onClick={() => void copy()}><FileCode size={14} aria-hidden />{copied ? 'Copied' : 'Copy JSON'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <span className="nf-mcp-sr" role="status">{copied ? 'Copied' : ''}</span>
  </details>
}

function ServerForm({ original = blank, editing, pending, error, back, save }: {
  original?: Definition; editing: boolean; pending: boolean; error: string; back: () => void; save: (value: Definition) => void
}) {
  const id = useId()
  const [value, setValue] = useState(original)
  const [args, setArgs] = useState(original.args.join('\n'))
  const [extra, setExtra] = useState(JSON.stringify(original.type === 'local' ? original.environment : original.headers, null, 2))
  const [issue, setIssue] = useState('')
  const remote = value.type === 'remote'
  const update = (field: keyof Definition, text: string) => setValue(v => ({ ...v, [field]: text }))
  return <form className="nf-mcp-form" aria-label={editing ? 'Edit MCP server' : 'Add MCP server'} autoComplete="off"
    onSubmit={event => {
      event.preventDefault()
      if (pending) return
      try {
        const map: unknown = JSON.parse(extra || '{}')
        if (!map || Array.isArray(map) || typeof map !== 'object' || Object.values(map).some(v => typeof v !== 'string')) throw Error()
        setIssue('')
        save({ ...value, args: args ? args.replace(/\r\n?/g, '\n').split('\n') : [],
          headers: remote ? map as Record<string, string> : {}, environment: remote ? {} : map as Record<string, string> })
      } catch { setIssue('Use a JSON object with string values for headers or environment variables.') }
    }} onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); if (!pending) back() }
    }}>
    <div className="nf-mcp-bar">
      <button type="button" className="nf-settings-icon" aria-label="Back to MCP servers" disabled={pending} onClick={back}><ArrowLeft size={16} /></button>
      <h3>{editing ? 'Edit server' : 'Add a server'}</h3>
    </div>
    <label htmlFor={`${id}-name`}>Server name</label>
    <input id={`${id}-name`} autoFocus required maxLength={100} placeholder="e.g. My research tools" disabled={pending}
      value={value.name} onChange={e => update('name', e.target.value)} />
    <span id={`${id}-transport`}>Connection</span>
    <div className="nf-mcp-transports" role="radiogroup" aria-labelledby={`${id}-transport`}>
      {(['remote', 'local'] as const).map(type => <label key={type}>
        <input type="radio" name={`${id}-type`} value={type} checked={value.type === type} disabled={pending}
          onChange={() => { setValue(v => ({ ...v, type })); setExtra('{}') }} />
        <span>{type === 'remote' ? <Globe size={15} /> : <TerminalWindow size={15} />}{type === 'remote' ? 'Remote HTTP' : 'Local command'}</span>
      </label>)}
    </div>
    {remote ? <>
      <label htmlFor={`${id}-url`}>Server URL</label>
      <input id={`${id}-url`} type="url" required spellCheck={false} placeholder="https://example.com/mcp" disabled={pending}
        value={value.url} onChange={e => update('url', e.target.value)} />
      <p className="nf-mcp-hint">Streamable HTTP. Public or header-authenticated endpoints; interactive OAuth sign-in is not supported here yet.</p>
    </> : <>
      <label htmlFor={`${id}-command`}>Executable</label>
      <input id={`${id}-command`} required spellCheck={false} placeholder="e.g. C:\\Tools\\node.exe" disabled={pending}
        value={value.command} onChange={e => update('command', e.target.value)} />
      <label htmlFor={`${id}-args`}>Arguments</label>
      <textarea id={`${id}-args`} rows={3} spellCheck={false} placeholder={'C:\\Tools\\my-mcp-server.mjs\n--stdio'} disabled={pending}
        value={args} onChange={e => setArgs(e.target.value)} />
      <p className="nf-mcp-hint">One argument per line. Paths with spaces need no quotes. No shell expansion.</p>
    </>}
    <details open={extra !== '{}'}>
      <summary>{remote ? 'Request headers' : 'Environment variables'} <small>optional · JSON</small></summary>
      <label className="nf-mcp-sr" htmlFor={`${id}-extra`}>{remote ? 'Headers JSON' : 'Environment JSON'}</label>
      <textarea id={`${id}-extra`} rows={3} spellCheck={false} disabled={pending} value={extra} onChange={e => setExtra(e.target.value)} />
      <small>Prefer environment references, e.g. {remote ? '"Authorization": "Bearer {env:MCP_API_KEY}"' : '"API_KEY": "{env:MCP_API_KEY}"'}. Saved settings are encrypted for your Windows user.</small>
    </details>
    <div className="nf-mcp-trust"><ShieldCheck size={17} aria-hidden /><p>Only add servers you trust. Local commands run with your Windows permissions; remote tools may send data outside your notebook. Saving a new server leaves it disabled.</p></div>
    {(issue || error) && <p role="alert">{issue || error}</p>}
    <footer><button type="button" disabled={pending} onClick={back}>Cancel</button><button type="submit" className="nf-mcp-primary" disabled={pending}>{pending ? 'Saving…' : 'Save server'}</button></footer>
  </form>
}

export default function McpSettings({ w }: { w: Workspace }) {
  const [servers, setServers] = useState<Server[] | null>(null)
  const [view, setView] = useState<View>({ mode: 'list' })
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const [checks, setChecks] = useState<Record<string, Check | string>>({})
  const gate = useRef(false)
  const alive = useRef(true)
  const root = useRef<HTMLElement>(null)
  const restore = useRef('')
  const busy = w.busyId !== null
  const disabled = !!pending || busy

  async function refresh() {
    if (gate.current) return
    gate.current = true; setPending('load'); setError('')
    try { const rows = await rpc<Server[]>('mcpServers'); if (alive.current) setServers(rows) }
    catch { if (alive.current) setError('Couldn’t load MCP servers. Refresh to try again.') }
    finally { gate.current = false; if (alive.current) setPending('') }
  }
  useEffect(() => { alive.current = true; void refresh(); return () => { alive.current = false } }, [])
  useLayoutEffect(() => {
    if (view.mode === 'edit') root.current?.closest('[role="tabpanel"]')?.scrollTo({ top: 0 })
    if (!pending && restore.current) {
      const target = [...(root.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(b => b.dataset.focus === restore.current)
      target?.focus({ preventScroll: true }); restore.current = ''
    }
  }, [view, pending])

  function back() { restore.current = view.mode !== 'list' && view.server ? `edit:${view.server.id}` : 'add'; setError(''); setView({ mode: 'list' }) }
  async function perform(op: string, args: Record<string, unknown>, focus: string) {
    if (gate.current || busy) return
    gate.current = true; setPending(`${op}:${args.id ?? ''}`); setError('')
    try {
      const result = await rpc<Server[]>(op, args)
      if (!alive.current) return
      setServers(result)
      if (op !== 'toggleMcp' && typeof args.id === 'string') setChecks(current => {
        const next = { ...current }; delete next[args.id as string]; return next
      })
      setView({ mode: 'list' }); restore.current = focus
    } catch (e) { if (alive.current) setError(String(e)) }
    finally { gate.current = false; if (alive.current) setPending('') }
  }
  async function edit(server: Server) {
    if (gate.current || busy) return
    gate.current = true; setPending(`edit:${server.id}`); setError('')
    try {
      const definition = await rpc<Definition>('mcpServer', { id: server.id })
      if (alive.current) setView({ mode: 'edit', server, definition })
    } catch { if (alive.current) setError('Couldn’t open this server’s settings.') }
    finally { gate.current = false; if (alive.current) setPending('') }
  }
  async function check(server: Server) {
    if (gate.current || busy) return
    gate.current = true; setPending(`check:${server.id}`)
    try {
      const result = await rpc<Check>('checkMcp', { id: server.id })
      if (alive.current) setChecks(c => ({ ...c, [server.id]: result }))
    } catch (e) { if (alive.current) setChecks(c => ({ ...c, [server.id]: String(e) })) }
    finally { gate.current = false; if (alive.current) setPending('') }
  }

  return <section ref={root} className="nf-mcp" aria-label="MCP servers">
    {view.mode === 'edit' ? <ServerForm original={view.definition} editing={!!view.server} pending={disabled} error={error} back={back}
      save={value => perform('saveMcp', { ...value, ...(view.server && { id: view.server.id }) }, view.server ? `edit:${view.server.id}` : 'add')} /> : <>
      <p className="nf-mcp-intro">Connect your AI to the tools you use.</p>
      <p className="nf-mcp-description">Add Model Context Protocol servers, then choose which ones are available in chat.</p>
      <div className="nf-mcp-bar nf-mcp-listbar">
        <h3>Your servers <span>{servers?.length ?? '—'}</span></h3>
        <button type="button" className="nf-settings-icon" aria-label="Refresh MCP servers" title="Refresh servers" aria-busy={pending === 'load'} disabled={!!pending} onClick={refresh}><ArrowsClockwise size={16} /></button>
        <button type="button" className="nf-mcp-add" data-focus="add" disabled={disabled || !servers || view.mode === 'remove'} onClick={() => { setError(''); setView({ mode: 'edit' }) }}><Plus size={14} />Add server</button>
      </div>
      {busy && <p className="nf-mcp-notice" role="status">Wait for the current reply to finish before changing or testing servers.</p>}
      {error && <p role="alert">{error}</p>}
      {!servers && pending && <p role="status">Loading servers…</p>}
      {servers?.length === 0 && <div className="nf-mcp-empty"><PlugsConnected size={29} weight="light" /><strong>A little more connected.</strong><p>No MCP servers yet. Add a local tool or a remote service to get started.</p></div>}
      {!!servers?.length && <ul className="nf-mcp-list">{servers.map(server => {
        const { id, name, type } = server
        const checked = Object.hasOwn(checks, id) ? checks[id] : undefined
        const testing = pending === `check:${id}`
        const confirming = view.mode === 'remove' && view.server.id === id
        return <li key={id} data-mcp-id={id}>
          {confirming ? <div className="nf-mcp-confirm"><p>Remove <strong>{name}</strong>? This won’t uninstall the server.</p><footer>
            <button type="button" className="nf-mcp-danger" disabled={disabled} onClick={() => perform('removeMcp', { id }, 'add')}>Remove server</button>
            <button type="button" autoFocus disabled={!!pending} onClick={back}>Cancel</button>
          </footer></div> : <>
            <div className="nf-mcp-serverline">
              <span className="nf-mcp-glyph" aria-hidden>{type === 'local' ? <TerminalWindow size={19} /> : <Globe size={19} />}</span>
              <span className="nf-mcp-name"><strong title={name}>{name}</strong><small>{type === 'local' ? 'Local · stdio' : 'Remote · HTTP'}{server.source === 'config' && ' · Config file'}</small></span>
              <button type="button" role="switch" className="nf-mcp-toggle" aria-checked={server.enabled} aria-label={`${server.enabled ? 'Disable' : 'Enable'} ${name}`}
                disabled={disabled || view.mode === 'remove'} data-focus={`toggle:${id}`} onClick={() => perform('toggleMcp', { id, enabled: !server.enabled }, `toggle:${id}`)}><span className="nf-settings-track" aria-hidden /></button>
            </div>
            <div className="nf-mcp-serverfoot"><span className="nf-mcp-state" data-enabled={server.enabled}><i />{server.enabled ? 'Enabled' : 'Disabled'}</span>
              <button type="button" className="nf-mcp-check" aria-busy={testing} disabled={disabled || view.mode === 'remove'} title={type === 'local' ? 'Start this command and list its tools. No tools will be executed.' : 'Contact this endpoint and list its tools. No tools will be executed.'} onClick={() => check(server)}>
                <ArrowsClockwise size={13} aria-hidden />{testing ? 'Checking…' : 'Check connection'}</button>
              {server.source === 'meowtion' && <>
                <button type="button" className="nf-settings-icon" data-focus={`edit:${id}`} aria-label={`Edit ${name}`} title="Edit server" disabled={disabled || view.mode === 'remove'} onClick={() => edit(server)}><PencilSimple size={14} /></button>
                <button type="button" className="nf-settings-icon nf-mcp-danger" aria-label={`Remove ${name}`} title="Remove server" disabled={disabled || view.mode === 'remove'} onClick={() => { setError(''); setView({ mode: 'remove', server }) }}><Trash size={14} /></button>
              </>}
            </div>
            {checked && <div className={`nf-mcp-result ${typeof checked === 'string' ? 'nf-mcp-failed' : ''}`} role={typeof checked === 'string' ? 'alert' : 'status'}>
              {typeof checked === 'string' ? <WarningCircle size={14} /> : <CheckCircle size={14} />}<span>{typeof checked === 'string' ? checked : <>Connection check passed · {checked.count} {checked.count === 1 ? 'tool' : 'tools'}<small title={checked.tools.join(', ')}>{checked.tools.slice(0, 4).join(', ')}{checked.count > 4 ? '…' : ''}</small></>}</span>
            </div>}
          </>}
        </li>
      })}</ul>}
      <SetupGuide />
      <section className="nf-mcp-levels" aria-label="MCP access levels">
        <h3>Levels</h3>
        <ol>
          <li><strong>Read only</strong> — blocked.</li>
          <li><strong>Ask first</strong> — approve each call.</li>
          <li><strong>Only Safe</strong> — automatic.</li>
          <li><strong>Auto approve</strong> — no approval.</li>
        </ol>
      </section>
    </>}
  </section>
}
