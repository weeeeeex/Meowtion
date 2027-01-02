import { memo, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowUpIcon, ArrowDownIcon, CardsIcon, CaretDoubleRightIcon, CaretDownIcon, ChatCircleIcon,
  CheckIcon, CopyIcon, DotsThreeIcon, FileTextIcon, MagnifyingGlassIcon, LinkSimpleIcon,
  PlusIcon, SquareIcon, TextAlignLeftIcon, TranslateIcon, QuotesIcon,
   SlidersHorizontalIcon, SidebarSimpleIcon, CornersOutIcon, CardsThreeIcon, AtIcon, MagicWandIcon, GearSixIcon, ArrowsClockwiseIcon, UserCircleIcon, PlugsConnectedIcon,
} from '@phosphor-icons/react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Workspace,Access,Page,Msg } from './types'
import './Chat.css'
import Composer from './Composer'
import Review from './Review'
import { Mascot } from './Mascot'
import { PageGlyph } from './PageGlyph'
import { MentionText,plainMentions } from './Mentions'
import { useChatScroll, streamWords } from './chatMotion'
import { useSendMotion } from './sendMotion'
import { useReplyMotion } from './typingMotion'
import { AccessIcon, ThoughtIcon } from './ChatIcons'

const modes:Record<Access,string>={ask:'Ask first',review:'Only Safe',allow:'Auto approve',read:'Read only'}
const accessHints:Record<Access,string>={ask:'Confirm each edit',review:'Auto-save notes; ask for other edits',allow:'Edit without asking',read:'Never change notes'}

type Choice = {
  key: string | number
  label: string
  icon?: ReactNode
  selected?: boolean
  action: () => void
  detail?:string
  group?:string
  hint?:string
}

function Picker({ label, position, choices, children, disabled, content,manage,tooltip,warning }: {
  label: string
  position: 'history' | 'actions' | 'pages' | 'model' | 'agent' | 'instructions' | 'approval' | 'usage' | 'effort'
  choices: () => Choice[]
  children: ReactNode
  disabled?: boolean
  content?:ReactNode
  manage?:()=>void
  tooltip?:string
  warning?:string|null
}) {
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [searching, setSearching] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const warningId = useId()

  useEffect(() => {
    if (!open) return
    const el = popup.current!
    const initial = el.querySelector<HTMLElement>('input, [aria-current="true"]') ?? el.querySelector('button')
    ;(initial??el).focus({preventScroll:true})
    el.querySelector('[aria-current="true"]')?.scrollIntoView({block:'nearest'})
    function dismiss(e: PointerEvent) {
      const target = e.target as Node
      if (!el.contains(target) && !trigger.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  const [limit,setLimit] = useState(25)
  const options = open ? choices() : []
  const query = filter.trim().toLowerCase()
  const matched = query ? options.filter(c => `${c.label} ${c.detail??''} ${c.key}`.toLowerCase().includes(query)) : options
  const visible = position==='history'? matched.slice(0,limit):matched
  const control = position==='model' || position==='effort' || position==='approval'
  return (
    <div className={`nc-picker nc-${position}${control?' nc-control-picker':''}`} onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
    }}>
      <button ref={trigger} aria-label={label} aria-description={position==='effort'?[tooltip,warning].filter(Boolean).join('. '):undefined}
        aria-describedby={open&&warning?warningId:undefined} title={tooltip??label} disabled={disabled} aria-expanded={open}
        onClick={() => { setFilter('');setSearching(false);setLimit(25); setOpen(!open) }}>{children}</button>
      {open && <div className="nc-popup" ref={popup} role="group" aria-label={label} tabIndex={-1} onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          setOpen(false)
          trigger.current?.focus()
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const elements = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input, button'))
          const next = elements.indexOf(e.target as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)
          elements[(next + elements.length) % elements.length]?.focus()
        }
      }}>
        {position==='history' && <strong className="nc-menu-title">Chats
          <button aria-label="Search history" aria-expanded={searching} onClick={()=>{setSearching(!searching);setFilter('')}}><MagnifyingGlassIcon size={16}/></button>
        </strong>}
        {position==='agent' && <strong className="nc-menu-title">Agents</strong>}
        {position==='approval' && <strong className="nc-menu-title">Notebook access</strong>}
        {position==='effort' && <strong className="nc-menu-title">Thinking level</strong>}
        {position==='effort' && warning && <p id={warningId} className="nc-level-warning" role="note">{warning}</p>}
        {(position==='history'?searching:(options.length > 6 && position!=='actions' && position!=='effort') || position==='instructions' || position==='model') && <label className="nc-filter">
          <MagnifyingGlassIcon size={16} />
          <input value={filter} autoFocus={searching} placeholder="Search…" aria-label={`Filter ${label.toLowerCase()}`}
            onChange={e => setFilter(e.target.value)} onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                // Selecting a chat focuses the composer in this same key event.
                e.preventDefault()
                if(!e.repeat)popup.current?.querySelector<HTMLButtonElement>('.nc-options button')?.click()
              }
            }} />
        </label>}
        {content??<div className="nc-options">
          {visible.map((choice,i) => <div key={choice.key}>{choice.group && choice.group!==visible[i-1]?.group && <div className="nc-group">{choice.group}</div>}<button title={choice.detail?`${choice.label} · ${choice.detail}`:choice.label} aria-current={choice.selected}
            onClick={() => {
              setOpen(false)
              trigger.current?.focus()
              choice.action()
            }}>
            {position==='effort' ? <span className="nc-option-label">{choice.label}</span> : control ? <>
              <span className="nc-option-icon" aria-hidden>{choice.icon}</span>
              <span className="nc-option-copy"><span className="nc-option-label">{choice.label}{choice.hint && <small>{choice.hint}</small>}</span>{choice.detail && <small className="nc-option-detail">{choice.detail}</small>}</span>
              <span className="nc-option-check" aria-hidden>{choice.selected && <CheckIcon size={15}/>}</span>
            </> : <>{choice.icon}<span className="nc-option-label">{choice.label}{choice.hint && <small>{choice.hint}</small>}</span>{choice.detail && <small>{choice.detail}</small>}{choice.selected && <CheckIcon size={15}/>}</>}
          </button></div>)}
          {matched.length>visible.length && <button onClick={()=>setLimit(limit+25)}>Show more</button>}
          {!visible.length && <div className="nc-empty">{filter ? 'No matches' : 'No items yet'}</div>}
        </div>}
        {manage&&<button className="nc-manage" onClick={()=>{setOpen(false);manage()}}>Manage chats</button>}
      </div>}
    </div>
  )
}

// Only the artwork settles after a real change. The outer slot stays fixed;
// opening a picker, typing, or remounting the chat never starts this animation.
function AccessTriggerIcon({access,motion}:{access:Access;motion:boolean}) {
  const glyph=useRef<HTMLSpanElement>(null)
  const previous=useRef(access)
  useEffect(()=>{
    const changed=previous.current!==access
    previous.current=access
    const reduced=matchMedia('(prefers-reduced-motion: reduce)')
    if(!changed || !motion || reduced.matches || !glyph.current)return
    const animation=glyph.current.animate([
      {opacity:.62,transform:'scale(.92) rotate(-5deg)'},
      {opacity:1,transform:'scale(1) rotate(0deg)'},
    ],{duration:180,easing:'cubic-bezier(.22,.8,.26,1)'})
    const stop=()=>{if(reduced.matches)animation.cancel()}
    reduced.addEventListener('change',stop)
    return ()=>{animation.cancel();reduced.removeEventListener('change',stop)}
  },[access,motion])
  return <span className="nc-access-slot" aria-hidden><span className="nc-access-motion" ref={glyph}><AccessIcon access={access}/></span></span>
}

const suggestions = [
  [CardsIcon, 'Make flashcards', 'Make a set of question-and-answer flashcards from this page.'],
  [UserCircleIcon, 'Create custom agent', ''],
  [TextAlignLeftIcon, 'Summarize this page', 'Summarize this page in a few bullet points, highlighting the key ideas.'],
  [TranslateIcon, 'Translate this page', 'Translate this page into English, preserving its formatting.'],
] as const

const components: Components = {
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => <div className="nc-table"><table>{children}</table></div>,
}

const Answer = memo(function Answer({ text, pages, streaming }: { text: string; pages:Page[]; streaming:boolean }) {
  return <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={streaming?[streamWords]:[]} components={components}>
    {plainMentions(text,pages)}
  </Markdown>
})

// Older chats stored cancellation as answer text. An explicit flag always wins.
function messageContent({ role, text, stopped, activity, error }: Msg, active: boolean) {
  const legacy = role === 'assistant' && stopped === undefined && text === 'Stopped.' && !active && !activity && !error
  return { text: legacy ? '' : text, stopped: legacy || (role === 'assistant' && stopped === true) }
}

function Elapsed({ startedAt, elapsedMs, active }: { startedAt?: number; elapsedMs?: number; active: boolean }) {
  const fallback = useRef(Date.now())
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active, startedAt])
  const seconds = Math.max(0, Math.floor((active ? now - (startedAt ?? fallback.current) : elapsedMs ?? 0) / 1000))
  const minutes = Math.floor(seconds / 60)
  const label = `${minutes}:${String(seconds % 60).padStart(2, '0')}`
  return <time className="nc-elapsed" dateTime={`PT${seconds}S`} aria-live="off" aria-label={`Elapsed time ${label}`}>{label}</time>
}

// The agent mutates an answer in place. Snapshot its fields as memo props so
// even a status-only update reaches the row without reparsing the Markdown.
const Message = memo(function Message(props: Msg & {
  w: Workspace; active: boolean; fresh: boolean; append: (s: string) => void; copy: (s: string) => void
}) {
  const { w, role, activity, error, changes, active, fresh, append, copy } = props
  const { text, stopped } = messageContent(props, active)
  const reveal = role === 'assistant' && fresh && !stopped && !error && w.settings.motion
  const article = useReplyMotion(reveal, text)
  const status = stopped ? 'Stopped' : active ? activity || (text ? 'Writing…' : 'Thinking…') : null
  return <article ref={article} className={`nc-${role}`} aria-label={role === 'user' ? 'You' : 'AI'} data-fresh={fresh || undefined}>
    {role === 'user' ? <MentionText text={text} w={w}/> :
      text && <Answer text={text} pages={w.pages} streaming={reveal}/>}
    {changes && w.settings.showChanges && <Review w={w} changes={changes}/>}
    {status && <div role="status" className={stopped ? 'nc-stopped' : 'nc-activity'}>
      <span key={status} title={stopped ? undefined : activity}>{status}</span>
      {(active || props.elapsedMs !== undefined) && <Elapsed startedAt={props.startedAt} elapsedMs={props.elapsedMs} active={active}/>}
    </div>}
    {!status && error && <div role="alert" className="nc-error">{error}</div>}
    {!status && text && <div className="nc-message-tools">
      <button title="Copy message" aria-label="Copy message" onClick={()=>copy(plainMentions(text,w.pages))}><CopyIcon size={15}/></button>
      <button title="Quote in reply" aria-label="Quote in reply" onClick={()=>append(text.replace(/^/gm,'> ')+'\n\n')}><QuotesIcon size={15}/></button>
      {role === 'assistant' && props.elapsedMs !== undefined && <Elapsed elapsedMs={props.elapsedMs} active={false}/>}
    </div>}
  </article>
})

export default function Chat({ w }: { w: Workspace }) {
  useSyncExternalStore(w.subscribeChat,w.chatVersion)
  useEffect(()=>{if(w.ai)w.prepareLevels()},[w.prepareLevels,w.ai,w.modelLoading,w.chat.model])
  const { chat, busyId } = w
  const { messages, draft } = chat
  const busy = busyId === chat.id
  const last = messages.at(-1)
  const previous = messages.at(-2)
  const input = useRef<HTMLTextAreaElement>(null)
  const {scroll,showJump,jump,beginSend}=useChatScroll(chat.id,w.ai,!!messages.length,w.settings.motion)
  const { rememberDraft, freshIndex } = useSendMotion(w, scroll, input, beginSend)
  const model = w.models.find(([id]) => id === chat.model)?.[1] || chat.model || (w.modelLoading?'Loading…':'Choose model')
  const label = model.split(' / ').at(-1)!
  const levelName = w.levelName
  const selected = w.pages.find(p=>p.file===chat.instruction)
  const size = w.limits[chat.model??''] || (chat.model===chat.usage?.model?chat.usage?.size:0) || 0
  const used = chat.usage?.used ?? 0
  const percent = size ? Math.min(100, Math.round(used/size*100)) : 0
  const compact = (n:number) => new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1}).format(n).toLowerCase()
  const show = (token:'mention'|'command') => input.current?.dispatchEvent(new Event(`notionify-${token}`,{bubbles:true}))
  const instructions = (): Choice[] => [
    { key:'none',label:'No instruction',selected: !chat.instruction,action:()=>w.setProfile(w.profile,null) },
    ...w.pages.map(p => ({
      key: p.file, label: p.title, icon: p.icon ? <PageGlyph icon={p.icon} size={16}/> : <FileTextIcon size={16}/>,
      detail: p.file.split('/').slice(1,-1).join(' / '), selected: p.file === chat.instruction, action: () => w.setProfile(w.profile,p.file),
    }))
  ]

  const append = useCallback((text: string) => {
    const draft=w.chat.draft
    w.ask(draft.trim() ? `${draft.trimEnd()}\n${text}` : text)
    input.current?.focus()
  },[w])

  function submit() {
    const text = draft.trim()
    if (text.toLowerCase() === '/mcp') { w.draft(''); w.openSettings('MCP'); return }
    if (!text || busyId !== null || w.modelLoading) return
    rememberDraft(text)
    jump()
    w.send(text)
    input.current?.focus()
  }

  const copy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      w.notify('Copied to clipboard')
    } catch {
      w.notify('Couldn’t copy to the clipboard')
    }
  },[w.notify])

  const actions: Choice[] = []
  if(!w.settings.headerNewChat)actions.push({key:'new',label:'Start new chat',icon:<PlusIcon size={17}/>,action:w.newChat})
  actions.push({key:'link',label:'Copy link',icon:<LinkSimpleIcon size={17}/>,action:()=>copy(`[${chat.title.replace(/[\[\]\\]/g,'\\$&')}](#meowtion-chat-${chat.id})`)},
    {key:'personal',label:'Personalize AI',icon:<SlidersHorizontalIcon size={17}/>,action:w.personalize},
     {key:'skills',label:'Manage skills',icon:<MagicWandIcon size={17}/>,action:w.editSkills},
     {key:'mcp',label:'MCP servers',icon:<PlugsConnectedIcon size={17}/>,action:()=>w.openSettings('MCP')},
    {key:'settings',label:'Settings',icon:<GearSixIcon size={17}/>,action:w.openSettings})
  if (messages.length) actions.push({ key: 'copy', label: 'Copy conversation', icon: <CopyIcon size={16} />,
    action: () => copy(messages.map(m => {
      const { text, stopped } = messageContent(m, busy && m === last)
      const body = [plainMentions(text, w.pages), stopped && 'Stopped'].filter(Boolean).join('\n\n')
      return `**${m.role === 'user' ? 'You' : 'AI'}**\n\n${body}`
    }).join('\n\n')) })
  if (draft) actions.push({ key: 'draft', label: 'Copy draft', icon: <CopyIcon size={16} />, action: () => copy(plainMentions(draft,w.pages)) })
  const current = w.current
  if (current) actions.push({ key: 'page', label: 'Insert current page reference', icon: <FileTextIcon size={16} />,
    action: () => append(`[[${current.file}]]`) })
  actions.push({key:'dock',group:'Display',label:'Sidebar',selected:!w.fullChat&&!w.floatingChat,icon:<SidebarSimpleIcon size={17}/>,action:()=>w.setFloatingChat(false)},
    {key:'float',group:'Display',label:'Floating',selected:w.floatingChat,icon:<CardsThreeIcon size={17}/>,action:()=>w.setFloatingChat(true)},
    {key:'full',group:'Display',label:'Full screen',selected:w.fullChat,icon:<CornersOutIcon size={17}/>,action:()=>w.setFullChat(true)})

  return (
    <section className="nc-chat" aria-label="AI chat" data-wrap={w.settings.wrapChatTables}>
      <header className="nc-top">
        <Picker position="agent" label="Agents" tooltip={w.profile.name} choices={()=>[
          {key:'current',label:w.profile.name,icon:<Mascot size={19} accessory={w.profile.accessory}/>,selected:true,action:w.personalize},
          ...w.profiles.filter(p=>p.name!==w.profile.name).map(p=>({key:`agent-${p.name}`,label:p.name,icon:<Mascot size={19} accessory={p.accessory}/>,action:()=>w.switchAgent(p)})),
          {key:'new',label:'New agent',icon:<UserCircleIcon size={17}/>,action:w.newAgent},
          {key:'personal',label:'Personalize AI',icon:<SlidersHorizontalIcon size={17}/>,action:w.personalize},
          {key:'skills',label:'Manage skills',icon:<MagicWandIcon size={17}/>,action:w.editSkills},
        ]}><Mascot size={25} accessory={w.profile.accessory}/></Picker>
        <Picker position="history" label="Chat history" manage={w.manageChats} choices={() => [...w.chats].sort((a, b) => b.updated - a.updated).map(c => ({
          key: c.id, label: c.title || 'New AI chat', icon: <ChatCircleIcon size={16} />, selected: c.id === chat.id,
          group:Date.now()-c.updated < Date.now()-new Date().setHours(0,0,0,0)?'Today':Date.now()-c.updated<604800000?'Past week':Date.now()-c.updated<2592000000?'Past 30 days':'Older',
          detail:new Date(c.updated).toLocaleString(undefined,new Date(c.updated).toDateString()===new Date().toDateString()?{hour:'2-digit',minute:'2-digit'}:{month:'short',day:'numeric'}),
          action: () => { w.selectChat(c.id); input.current?.focus() },
        }))}>
          <span key={chat.title}>{chat.title || 'New AI chat'}</span><CaretDownIcon size={12} />
        </Picker>
        {w.settings.headerNewChat && <button title="Start new chat" aria-label="Start new chat" onClick={() => { w.newChat(); input.current?.focus() }}>
          <svg width={19} height={19} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M18 9c0 4.1-3.6 7-8 7a9 9 0 0 1-2.8-.4L2.5 18l1.4-4.2A6.4 6.4 0 0 1 2 9c0-4 3.6-7 8-7s8 3 8 7Z"/><path d="M7 9h6m-3-3v6"/></svg>
        </button>}
        {!!actions.length && <Picker position="actions" label="Chat actions" choices={() => actions}><DotsThreeIcon size={20} weight="bold" /></Picker>}
        <button title="Hide chat (Ctrl+J)" aria-label="Hide chat" onClick={w.toggleAI}><CaretDoubleRightIcon size={17} /></button>
      </header>
      {w.settings.instructionPill && <Picker label="Instruction page" tooltip={selected?.title??'Choose instruction page'} position="instructions" choices={instructions}>
        <span key={selected?.file}>{selected?.title??'None'}</span><CaretDownIcon size={11}/>
      </Picker>}
      <div ref={scroll} className="nc-scroll">
        {!messages.length && !busy ? <div className="nc-welcome">
          <button className="nc-hero" title={w.profile.name} aria-label="Personalize AI" onClick={w.personalize}><Mascot size={51} accessory={w.profile.accessory}/></button>
          <h2>{w.profile.name==='Meowtion AI'?'What are we sketching out first?':w.profile.name}</h2>
          {w.settings.suggestions && <div className="nc-suggestions">
            {suggestions.map(([Icon, label, prompt]) => <button key={label} onClick={() => prompt ? append(prompt) : w.newAgent()}>
              <Icon size={19} />{label}
            </button>)}
          </div>}
        </div> : <div className="nc-log" role="log" aria-label="Conversation" aria-busy={busy} onClick={e => {
          const link = (e.target as Element).closest('a')
          if (!link) return
          e.preventDefault()
          const href = link.getAttribute('href')
          if (href) w.follow(href)
        }}>
          {messages.map((msg, i) => <Message key={`${chat.id}:${i}`} {...msg} w={w}
            active={busy && msg === last && msg.role === 'assistant'} fresh={freshIndex !== undefined && (i === freshIndex || i === freshIndex + 1)}
            append={append} copy={copy}/>)}
          {busyId === null && last?.error && !last.stopped && previous?.role === 'user' &&
            <button className="nc-retry" onClick={() => append(previous.text)}>Edit and retry</button>}
        </div>}
      </div>
      <div className="nc-composer">
        {w.permission && <div className="nc-permission" role="group" aria-label="Approval required">
          {busy ? <><strong>Allow this action?</strong><div>{w.permission.title}</div>
            <footer><button onClick={()=>w.decide(false)}>Decline</button><button onClick={()=>w.decide(true)}>Allow once</button></footer></> :
            <button onClick={()=>w.selectChat(w.busyId!)}>Open chat waiting for approval</button>}
        </div>}
        {showJump && messages.length>0 && <button className="nc-jump" title="Scroll to bottom" aria-label="Scroll to bottom" onClick={jump}><ArrowDownIcon size={16}/></button>}
        <Composer w={w} input={input} submit={submit}/>
        <div className="nc-tools">
          <Picker label="Add context and skills" position="pages" choices={()=>[
            ...(w.settings.mentions?[{key:'page',label:'Mention a page',icon:<AtIcon size={17}/>,action:()=>show('mention')}]:[]),
            {key:'command',label:'Use a skill',icon:<MagicWandIcon size={17}/>,action:()=>show('command')},
            {key:'skill',label:'Manage skills',icon:<PlusIcon size={17}/>,action:w.editSkills},
          ]}><PlusIcon className="nc-context-plus" size={17}/></Picker>
          <Picker label="Notebook access" tooltip={`${modes[w.access]}${busyId !== null ? ' · Applies to the next message' : ''}`} position="approval" choices={()=>(Object.keys(modes) as Access[]).map(key=>({
            key,label:modes[key],hint:accessHints[key],icon:<AccessIcon access={key}/>,selected:w.access===key,action:()=>w.setAccess(key)
          }))}><AccessTriggerIcon access={w.access} motion={w.settings.motion}/>{!w.settings.compactApproval&&<span className="nc-access-label"><span className="nc-control-label">{modes[w.access]}</span></span>}</Picker>
          <Picker label="Choose AI model" tooltip={busyId !== null ? 'Choose AI model · Applies to the next message' : undefined} position="model" disabled={w.modelLoading} choices={() => [ ...w.models.map(([id, name]) => ({
            key: id, label: (name || id).split(' / ').at(-1)!, detail:id.split('/')[0], selected: (chat.model || '') === id, action: () => w.setModel(id),
          })),{key:'refresh',label:w.modelLoading?'Loading…':'Refresh models',icon:<ArrowsClockwiseIcon size={18}/>,action:w.loadModels},
          {key:'settings',label:'Settings',icon:<GearSixIcon size={18}/>,action:w.openSettings} ]}>
             <span className="nc-control-label" key={model} title={model}>{label}</span><CaretDownIcon className="nc-control-chevron" size={11} />
          </Picker>
          {w.loadingLevels && <span className="nc-level-loading" role="status" aria-label="Loading thinking levels" title="Loading thinking levels…"><ThoughtIcon/></span>}
          {!!w.levels.length && <Picker label="Thinking level" tooltip={`${levelName!==null?`Thinking level · ${levelName}`:'Thinking level'}${busyId !== null ? ' · Applies to the next message' : ''}`} position="effort" warning={w.levelWarning}
            choices={()=>w.levels.map(([key,name])=>({key,label:name,selected:w.level===key,action:()=>w.setLevel(key)}))}>
            <ThoughtIcon/><span className="nc-control-label" key={w.level} title={levelName??undefined}>{levelName??'Thinking'}</span>
          </Picker>}
          {w.settings.contextMeter && <Picker label="Context window" position="usage" choices={()=>[]} content={<div className="nc-meter">
            <strong>Context window</strong><span>{compact(used)} {size?`/ ${compact(size)} · ${percent}%`:'tokens used'}</span>
            {size>0 ? <progress aria-label="Context usage" value={percent} max={100}/> : <small>This model has no reported limit.</small>}
            {!!size && !!chat.usage?.size && chat.usage.size!==size && <small>Last request limit: {compact(chat.usage.size)}</small>}
          </div>}><svg className="nc-context-ring" width="16" height="16" viewBox="0 0 20 20" aria-hidden><circle cx="10" cy="10" r="7" stroke="#555" strokeWidth="2.5" fill="none"/><circle cx="10" cy="10" r="7" stroke="#75b9e8" strokeWidth="2.5" fill="none" pathLength="100" strokeDasharray={`${percent} 100`} transform="rotate(-90 10 10)"/></svg></Picker>}
          {busy ? <button className="nc-send" title="Stop response" aria-label="Stop response" onClick={w.stop}>
            <ArrowUpIcon aria-hidden className="nc-leaving-arrow" size={17} weight="bold" />
            <SquareIcon size={12} weight="fill" />
          </button> : <button className="nc-send" title={busyId !== null ? 'Waiting for another chat to finish' : 'Send (Enter)'}
            aria-label="Submit AI message" disabled={!draft.trim() || (draft.trim().toLowerCase() !== '/mcp' && (busyId !== null || w.modelLoading))} onClick={submit}>
            <ArrowUpIcon size={17} weight="bold" />
          </button>}
        </div>
      </div>
    </section>
  )
}
