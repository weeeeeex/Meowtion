import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { FileCode, Sparkle, X } from '@phosphor-icons/react'
import { rpc } from './bridge'
import type { Workspace } from './types'
import Providers from './Providers'
import EngineSettings from './EngineSettings'
import './AiSetup.css'

type ProviderGuide = { configUrl: string; json: string }

export default function AiSetup({ w, close }: { w: Workspace; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [guide, setGuide] = useState<ProviderGuide | null>(null)
  const [guideError, setGuideError] = useState('')
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const timer = useRef(0)
  const alive = useRef(true)
  const ready = w.models.length > 0 && !w.modelLoading && w.busyId === null

  useLayoutEffect(() => {
    const node = dialog.current!
    if (!node.open) node.showModal()
    return () => { if (node.open) node.close() }
  }, [])

  useEffect(() => {
    alive.current = true
    let active = true
    rpc<ProviderGuide>('providerGuide').then(result => {
      if (active) setGuide(result)
    }).catch(() => {
      if (active) setGuideError('Couldn’t load JSON setup. You can still add a provider above.')
    })
    return () => { active = false; alive.current = false; clearTimeout(timer.current) }
  }, [])

  async function copy() {
    if (!guide?.json) return
    try {
      await navigator.clipboard.writeText(guide.json)
      if (!alive.current) return
      setCopyError('')
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      if (!alive.current) return
      clearTimeout(timer.current)
      setCopied(false)
      setCopyError('Couldn’t copy JSON. Try again.')
    }
  }

  return <dialog ref={dialog} className="nf-settings nf-ai-setup" aria-label="Set up API providers" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="nf-ai-setup-inner">
      <header>
        <div className="nf-ai-setup-title">
          <span className="nf-ai-setup-icon" aria-hidden="true"><Sparkle size={20} weight="fill" /></span>
          <div>
            <h2 id={title}>Set up API providers</h2>
            <p>Add a provider to chat with your notes. Your key is stored on this PC.</p>
          </div>
        </div>
        <button type="button" className="nf-settings-icon" title="Close provider setup (Esc)" aria-label="Close provider setup"
          onClick={close}><X size={16} aria-hidden="true" /></button>
      </header>
      <div className="nf-ai-setup-providers"><EngineSettings w={w}/><Providers w={w} /></div>
      <section className="nf-ai-guide" aria-label="JSON setup guide">
        <div className="nf-ai-guide-heading"><FileCode size={16} aria-hidden="true" /><h3>Set up with JSON</h3></div>
        <p>Copy the JSON guide to set up providers with another AI.</p>
        {guideError
          ? <div className="nf-ai-guide-error" role="alert">{guideError}</div>
          : <>
            <span className="nf-ai-guide-label">Provider JSON</span>
            <div className="nf-ai-guide-json">
              <code title={guide?.configUrl}>{guide?.configUrl ?? 'Loading provider JSON URL…'}</code>
            </div>
            <div className="nf-ai-guide-actions">
              <button type="button" disabled={!guide?.json} aria-label="Copy JSON setup guide" title="Copy the full JSON guide to paste into another AI"
                onClick={() => void copy()}><FileCode size={14} aria-hidden="true" />{copied ? 'Copied' : 'Copy JSON'}</button>
              <span role="status" aria-live="polite">{copyError || (copied ? 'JSON guide copied.' : '')}</span>
            </div>
          </>}
      </section>
      <footer>
        <button type="button" onClick={close}>Not now</button>
        <button type="button" className="nf-ai-setup-continue" disabled={!ready} onClick={w.finishSetup}>
          {w.modelLoading && w.models.length === 0 ? 'Loading models…' : 'Continue to chat'}
        </button>
      </footer>
    </div>
  </dialog>
}
