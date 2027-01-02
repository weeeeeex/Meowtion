import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  CaretRight, DownloadSimple, Keyboard, NotePencil, Sparkle, Swatches, X, PlugsConnected, Folder, Info, ArrowsClockwise,
} from '@phosphor-icons/react'
import type { SettingsCategory, Workspace } from './types'
import Providers from './Providers'
import EngineSettings from './EngineSettings'
import LocalMcpSettings from './LocalMcpSettings'
import ImportPages from './ImportPages'
import McpSettings from './McpSettings'
import DataSettings from './DataSettings'
import UpdateSettings from './UpdateSettings'
import './Settings.css'
import fontLicense from '../../licenses/HarmonyOS-Sans.txt?raw'

const categories = [
  { name: 'Appearance', icon: Swatches },
  { name: 'Editor', icon: NotePencil },
  { name: 'AI', icon: Sparkle },
  { name: 'MCP', icon: PlugsConnected },
  { name: 'Import', icon: DownloadSimple },
  { name: 'Shortcuts', icon: Keyboard },
  { name: 'Storage', icon: Folder },
  { name: 'Update', icon: ArrowsClockwise },
  { name: 'Legal', icon: Info },
] as const
type Category = typeof categories[number]['name']

function Switch({ label, hint, enabled, toggle }: {
  label: string; hint?: string; enabled: boolean; toggle: () => void
}) {
  const description = useId()
  return <button type="button" className="nf-settings-row" role="switch" aria-checked={enabled}
    aria-label={label} aria-describedby={hint ? description : undefined} onClick={toggle}>
    <span>{label}{hint && <small id={description}>{hint}</small>}</span>
    <span className="nf-settings-track" aria-hidden />
  </button>
}

const backgrounds = [
  { value: 'mica', label: 'Windows Mica', hint: 'Wallpaper tint on Windows 11.' },
  { value: 'solid', label: 'Solid', hint: 'A uniform dark background.' },
  { value: 'grey', label: 'Soft grey', hint: 'A fixed charcoal gradient.' },
] as const

function WindowBackground({ w }: { w: Workspace }) {
  const id = useId()
  const active = backgrounds.find(option => option.value === w.backdrop)
  return <div className="nf-settings-row nf-settings-background">
    <div>
      <span id={id}>Window background</span>
      <small id={`${id}-hint`} aria-live="polite">{active?.hint}</small>
    </div>
    <div className="nf-settings-segments" role="radiogroup" aria-labelledby={id} aria-describedby={`${id}-hint`}>
      {backgrounds.map(({ value, label }) => <label key={value}
        title={value === 'mica' ? 'Requires Windows 11, version 22H2 or later.' : undefined}>
        <input type="radio" name="backdrop" value={value} checked={w.backdrop === value}
          onChange={() => w.setBackdrop(value)} />
        <span>{label}</span>
      </label>)}
    </div>
  </div>
}

function Shortcuts({ mentions }: { mentions: boolean }) {
  return <>
    <section>
      <h3>Workspace</h3>
      <div className="nf-settings-row">Open settings <kbd>Ctrl+,</kbd></div>
      <div className="nf-settings-row">Search or ask <kbd>Ctrl+K</kbd></div>
      <div className="nf-settings-row">Find in page or chat <kbd>Ctrl+F</kbd></div>
      <div className="nf-settings-row">Toggle AI chat <kbd>Ctrl+J</kbd></div>
      <div className="nf-settings-row">Manage MCP servers in chat <kbd>/mcp</kbd></div>
      <div className="nf-settings-row">Toggle sidebar outside the editor <kbd>Ctrl+B</kbd></div>
    </section>
    <section>
      <h3>Pages</h3>
      <div className="nf-settings-row">New page <kbd>Ctrl+N</kbd></div>
      <div className="nf-settings-row">New tab <kbd>Ctrl+T</kbd></div>
      <div className="nf-settings-row">Close tab <kbd>Ctrl+W</kbd></div>
      <div className="nf-settings-row">Back / forward <kbd>Mouse 4 / 5</kbd></div>
      <div className="nf-settings-row">Save page <kbd>Ctrl+S</kbd></div>
      <div className="nf-settings-row">Open a sidebar page in a new tab <kbd>Middle-click</kbd></div>
      <div className="nf-settings-row">Select or deselect a page <kbd>Ctrl+click</kbd></div>
      <div className="nf-settings-row">Select a range of pages <kbd>Shift+click</kbd></div>
      <div className="nf-settings-row">Undo a page move in the sidebar <kbd>Ctrl+Z</kbd></div>
      <div className="nf-settings-row">Mention a page{!mentions && ' (off)'} <kbd>@</kbd></div>
      <div className="nf-settings-row">Insert a block <kbd>/</kbd></div>
    </section>
  </>
}

export default function Settings({ w, close, initialCategory = 'Appearance' }: { w: Workspace; close: () => void; initialCategory?: SettingsCategory }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const panel = useId()
  const [category, setCategory] = useState<Category>(initialCategory)

  useLayoutEffect(() => { setCategory(initialCategory) }, [initialCategory])

  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])

  useLayoutEffect(() => {
    dialog.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus({preventScroll: true})
  }, [category])

  function setting(key: keyof typeof w.settings, label: string, hint?: string) {
    const enabled = w.settings[key]
    return <Switch label={label} hint={hint} enabled={enabled} toggle={() => w.configure(key, !enabled)} />
  }

  return <dialog ref={dialog} className="nf-settings" aria-label="Settings" data-motion={w.settings.motion}
    onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="nf-settings-layout">
      <div className="nf-settings-sidebar">
        <h2>Settings</h2>
        <div role="tablist" aria-label="Settings categories" aria-orientation="vertical" onKeyDown={event => {
          const index = categories.findIndex(item => item.name === category)
          let next: number
          switch (event.key) {
            case 'ArrowDown': next = (index + 1) % categories.length; break
            case 'ArrowUp': next = (index + categories.length - 1) % categories.length; break
            case 'Home': next = 0; break
            case 'End': next = categories.length - 1; break
            default: return
          }
          event.preventDefault()
          setCategory(categories[next].name)
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next].focus()
        }}>
           {categories.map(({ name, icon: Icon }) => <button type="button" role="tab" key={name}
             autoFocus={name === initialCategory}
            id={`${panel}-${name}`} aria-controls={panel} aria-selected={category === name}
            tabIndex={category === name ? 0 : -1} onClick={() => setCategory(name)}>
            <Icon size={17} aria-hidden />{name}
          </button>)}
        </div>
      </div>
      <div className="nf-settings-content">
        <header>
          <h2>{category}</h2>
          <button type="button" className="nf-settings-icon" title="Close settings (Esc)" aria-label="Close settings"
            onClick={close}><X size={16} aria-hidden /></button>
        </header>
        <div role="tabpanel" key={category} data-category={category} id={panel} aria-labelledby={`${panel}-${category}`}
          tabIndex={category === 'Shortcuts' ? 0 : undefined}>
          {category === 'Appearance' && <>
            <section>
              <h3>Getting started</h3>
              <button type="button" className="nf-settings-row" onClick={() => { close(); w.startGuide() }}>
                Quick tour <CaretRight size={16} aria-hidden />
              </button>
            </section>
            <section>
              <h3>Window</h3>
              <WindowBackground w={w} />
              {setting('motion', 'Interface animations', 'Use subtle transitions for controls and panels.')}
            </section>
          </>}
          {category === 'Editor' && <>
            <section>
              <h3>Blocks</h3>
              {setting('quietEditor', 'Quiet editor', 'Hide block handles and controls while writing.')}
              {setting('hideOnScroll','Hide block handles while scrolling')}
            </section>
          </>}
          {category === 'AI' && <>
            <EngineSettings w={w}/>
            <Providers w={w} />
            <section>
              <button type="button" className="nf-settings-row" onClick={() => { close(); w.personalize() }}>
                Personalize AI <CaretRight size={16} aria-hidden />
              </button>
              <button className="nf-settings-row" onClick={w.editSkills}>Manage skills <CaretRight size={16}/></button>
            </section>
            <section>
              <h3>Chat</h3>
              {setting('launcher', 'Show AI launcher')}
              {setting('headerNewChat', 'Show new chat button')}
              {setting('instructionPill', 'Show instruction page under the chat title')}
              {setting('suggestions', 'Show prompt suggestions')}
              {setting('compactApproval', 'Show only the access icon')}
              {setting('contextMeter', 'Show context meter')}
              {setting('wrapChatTables', 'Wrap text in chat tables')}
              {setting('showChanges', 'Show changes after AI edits')}
              {w.settings.showChanges && setting('compareVersions', 'Compare versions side by side', 'Turn off to see additions and deletions together.')}
            </section>
          </>}
          {category === 'MCP' && <><LocalMcpSettings/><McpSettings w={w} /></>}
          {category === 'Import' && <ImportPages w={w} close={close} />}
          {category === 'Shortcuts' && <Shortcuts mentions={w.settings.mentions} />}
          {category === 'Storage' && <DataSettings w={w} />}
          {category === 'Update' && <UpdateSettings w={w} />}
          {category === 'Legal' && <section>
            <h3>Meowtion</h3>
            <p>Copyright: weex | https://github.com/weeeeeex</p>
            <p>Original code: PolyForm Noncommercial 1.0.0. Third-party components retain their licenses; see the included notices.</p>
          </section>}
          {category === 'Legal' && <section>
            <h3>Third-party notices</h3>
            <p>HarmonyOS Sans © 2021–2025 Huawei Device Co., Ltd.</p>
            <details><summary>HarmonyOS Sans Fonts License Agreement</summary><pre className="nf-license">{fontLicense}</pre></details>
            <p>Google Noto 3D © 2022 Google Inc., SIL Open Font License 1.1.</p>
            <p>Font license: <code>licenses/Noto-3D-OFL-1.1.txt</code>.</p>
            <p>Full component licenses are included in the installation’s licenses folder.</p>
          </section>}
        </div>
      </div>
    </div>
  </dialog>
}
