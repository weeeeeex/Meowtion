import { invoke } from "@tauri-apps/api/core"
import { Agent } from "./agent"
import { moveTableWidths } from './tableWidths'
import { persist, readSetting, rpc, uploadData } from "./bridge"
import { importSettingsHref } from './appLinks'
import type { Doc, Page, Workspace, Settings, Skill, Change, Hit, SettingsCategory } from "./types"

type TrashItem = { title: string; id: string; original_file: string }
type Visit = { file: string; tab: number }
type Dialog =
  | { kind: "create" | "rename" | "trash"; file?: string; title: string }
  | { kind: "purge"; id:string; title:string }
  | { kind: "bin"; items: TrashItem[] }
  | { kind: "conflict" }
type View = {
  current?: string
  tabs: string[]
  pinnedCount?: number
  closedTabs?: (Visit & { pinned: boolean })[]
  activeTab?: number
  favorites: string[]
  recent: string[]
  archived?: string[]
  archivedAt?: Record<string,number>
  redirects?: Record<string, string>
  sidebar: boolean
  ai: boolean
  mica?: boolean
  softGrey?: boolean
}
function flatten(tree: Page[], result: Page[] = []): Page[] {
  for (const page of tree) {
    result.push(page)
    flatten(page.children, result)
  }
  return result
}
const unique = (files: string[]) => [...new Set(files)]
const defaultView = (): View => ({
  tabs: [],
  favorites: [],
  recent: [],
  sidebar: innerWidth >= 800,
  ai: innerWidth >= 1180,
  mica: false,
  softGrey: true,
})

export class Notebook {
  overlay: 'settings'|'personalize'|'skills'|'chats'|'archive'|'ai-setup'|null = null
  guideOpen = false
  private onboardingPending = false
  private guideRestoreSidebar?: boolean
  private settingsCategory: SettingsCategory = 'Appearance'
  private fullChat = false
  private creatingAgent=false
  private floatingChat = readSetting('floatingChat',false)
  private settings: Settings = {
    motion:true, quietEditor:false,
    launcher:true, wrapChatTables:true, suggestions:true, contextMeter:true,
    showChanges:true, hideOnScroll:true,
    compactApproval:false, compareVersions:true, headerNewChat:true, instructionPill:true,
    ...readSetting('settings',{}),
    // These are standard features, no longer optional user preferences.
    ...{centered:true, fitTables:true, showEdited:true, mentions:true, tabCompletion:true,
      sidebarSearch:true, chatTabs:true, showAgents:true, showFavorites:true},
  }
  private skills = readSetting<Skill[]>('skills',[])
  private listeners = new Set<() => void>()
  private version = 0
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  snapshot = () => this.version
  private update = () => {
    this.version++
    this.listeners.forEach((fn) => fn())
  }
  private view: View = { ...defaultView(), ...readSetting<Partial<View>>('view', {}) }
  private allTree: Page[] = []
  private hidden = new Set<string>()
  private archived: Workspace['archived'] = []
  // A preview is transient. Never put it in the saved tabs, history or recents.
  private preview?: Doc
  private tree: Page[] = []
  private pages: Page[] = []
  private byId = new Map<string, Page>()
  private ancestors = new Map<string, Page[]>()
  private doc: Doc | null = null
  private before: Visit[] = []
  private after: Visit[] = []
  private editorKey = 0
  private tabChange: Workspace['tabChange']
  private raw = false
  private backdrop: Workspace['backdrop'] = 'solid'
  private searchOpen = false
  private dirty = false
  private saving?: Promise<void>
  private saveTimer = 0
  private messageTimer = 0
  private status = ""
  private queue = Promise.resolve()
  dialog: Dialog | null = null
  message = ""
  ready = false
  private notify = (msg: string) => {
    this.message = msg
    this.update()
    clearTimeout(this.messageTimer)
    if (!this.ready) return // Keep startup errors and the Retry action visible.
    this.messageTimer = window.setTimeout(() => {
      this.message = ""
      this.update()
    }, 5000)
  }
  private agent = new Agent(this.update, () => this.refresh(), this.notify,()=>this.pages)
  private savePreference(key: string, value: unknown) {
    try {
      persist(key, value)
    } catch {
      this.notify("Workspace preferences could not be saved.")
    }
  }
  private remember() {
    this.savePreference('view', this.view)
    this.update()
  }
  private run(action: () => Promise<void>) {
    this.queue = this.queue.then(action).catch((e) => {
      this.notify(String(e))
    })
    return this.queue
  }
  private async index(moved?: Record<string, string>) {
    let tree: Page[]
    try {
      tree = await rpc<Page[]>('tree')
    } finally {
      // The disk operation is committed even if a subsequent scan fails.
      if (moved) this.relocate(moved)
    }
    this.allTree = tree
    this.byId = new Map(flatten(tree).map((p) => [p.file, p]))
    this.ancestors.clear()
    const visit = (nodes: Page[], parents: Page[]) =>
      nodes.forEach((page) => {
        this.ancestors.set(page.file, parents)
        visit(page.children, [...parents, page])
      })
    visit(tree, [])
    this.projectArchive()
    this.remap((f) => (this.byId.has(f) ? f : ""), this.hidden)
    // Reusing an old name must always open its new page.
    for (const [from, to] of Object.entries(this.view.redirects ?? {})) {
      if (this.byId.has(from) || !this.byId.has(to)) delete this.view.redirects![from]
    }
  }
  // The complete tree remains authoritative for moves, redirects and links.
  // A separately archived child stays archived when its parent is restored.
  private projectArchive() {
    const roots = new Set(this.view.archived ?? [])
    this.hidden = new Set()
    this.archived = []
    const visit = (nodes:Page[]):Page[] => nodes.flatMap(page => {
      if (!roots.has(page.file)) return [{...page,children:visit(page.children)}]
      const descendants = flatten(page.children)
      this.hidden.add(page.file)
      for (const child of descendants) this.hidden.add(child.file)
      const path = this.ancestors.get(page.file)?.map(p=>p.title).join(' / ') || 'Private'
      this.archived.push({page,path,descendants})
      return []
    })
    this.tree = visit(this.allTree)
    this.pages = flatten(this.tree)
    const order = new Map((this.view.archived ?? []).map((key,i)=>[key,i]))
    this.archived.sort((a,b)=>order.get(b.page.file)!-order.get(a.page.file)!)
  }
  private closeArchivePreview = () => {
    if (!this.preview) return
    this.preview = undefined
    this.editorKey++
    this.update()
  }
  private async readArchive(file: string, fromDialog = false) {
    const doc = await rpc<Doc>('read', { file })
    if (fromDialog && this.overlay !== 'archive') return
    if (this.dirty) throw new Error('The page changed. Try again once saved.')
    if (!this.hidden.has(file)) throw new Error('This page is no longer archived.')
    this.preview = doc
    this.editorKey++
    this.fullChat = false
    if (window.innerWidth < 730) this.view.ai = false
    this.showOverlay(null)
  }
  private openArchived = async (file:string) => {
    let failure: unknown
    await this.run(async () => {
      if (this.overlay !== 'archive') return
      try {
        await this.save()
        await this.readArchive(file, true)
      } catch (error) { failure = error }
    })
    if (failure) throw failure
  }
  private changeArchive = (files:string[], restore=false, linked?:string) => this.run(async()=>{
    await this.save()
    const roots = new Set(this.view.archived ?? [])
    const requested = unique(files).filter(id=>this.byId.has(id) && (restore ? roots.has(id) : !this.hidden.has(id)))
    if(!requested.length)return
    const selected = new Set(requested)
    const targets=requested.filter(id=>!this.ancestors.get(id)?.some(p=>selected.has(p.file)))
    const hidden = new Set(this.hidden)
    for(const id of targets){
      if(restore){roots.delete(id);continue}
      roots.add(id)
      for(const page of flatten([this.byId.get(id)!]))hidden.add(page.file)
    }
    const view=this.view
    const removed = view.tabs.flatMap((file,i)=>hidden.has(file)?[i]:[])
    const switchPage = !!this.doc && hidden.has(this.doc.file)
    const active=view.activeTab ?? -1
    const keep = view.tabs.map((_,i)=>i).filter(i=>!hidden.has(view.tabs[i]))
    const next=keep.find(i=>i>active) ?? keep.at(-1)
    const openLinked=restore && linked && this.ancestors.get(linked)?.some(p=>p.file===targets[0]) &&
      !roots.has(linked) && !this.ancestors.get(linked)?.some(p=>roots.has(p.file))
    const destination=restore ? (openLinked ? linked : targets[0]) :
      switchPage ? (next===undefined ? this.pages.find(p=>!hidden.has(p.file))?.file : view.tabs[next]) : undefined
    const incoming=destination ? await rpc<Doc>('read',{file:destination}) : null
    if(this.dirty)throw new Error('The page changed. Try again once saved.')
    // Persist before hiding anything so a failed save leaves the page accessible.
    const archived=[...roots]
    const archivedAt = {...view.archivedAt}
    for (const file of targets) {
      if (restore) delete archivedAt[file]
      else archivedAt[file] = Date.now()
    }
    persist('view',{...view,archived,archivedAt})
    view.archived=archived
    view.archivedAt=archivedAt
    this.projectArchive()
    this.remap(file=>file,this.hidden)
    if(removed.length)this.tabChange={kind:'close',removed}
    if(restore || switchPage){
      const index=next!==undefined && !restore ? keep.indexOf(next) : incoming ? view.tabs.length : -1
      if(incoming && index===view.tabs.length)view.tabs.push(incoming.file)
      this.displayTab(index,incoming)
    }
    if(restore)this.overlay=null
    this.remember()
    this.notify(restore ? 'Restored from Archive' : targets.length===1 ? 'Page archived' : `${targets.length} pages archived`)
  })
  private remap(fn: (f: string) => string, hidden?:Set<string>) {
    const visible=(file:string)=>{const id=fn(file);return hidden?.has(id)?'':id}
    const map = (items: string[]) => unique(items.map(fn).filter(Boolean))
    const active=this.view.activeTab ?? this.view.tabs.indexOf(this.view.current??'')
    const mapped=this.view.tabs.map(visible)
    this.view.activeTab=active>=0 && mapped[active] ? mapped.slice(0,active).filter(Boolean).length : -1
    this.view.pinnedCount = mapped.slice(0, this.view.pinnedCount ?? 0).filter(Boolean).length
    this.view.tabs = mapped.filter(Boolean)
    this.view.closedTabs = this.view.closedTabs?.map(v => ({ ...v, file: visible(v.file) })).filter(v => v.file)
    if(this.view.archived)this.view.archived=map(this.view.archived)
    if (this.view.archivedAt) {
      const dates = Object.entries(this.view.archivedAt).map(([file, date]) => [fn(file), date] as const)
      this.view.archivedAt = Object.fromEntries(dates.filter(([file]) => !!file))
    }
    if (this.preview) {
      const file = fn(this.preview.file)
      if (!file || (hidden && !hidden.has(file))) {
        this.preview = undefined
        this.editorKey++
      } else if (file !== this.preview.file) {
        this.preview = {...this.preview, file}
        this.editorKey++
      }
    }
    this.view.favorites = map(this.view.favorites)
    this.view.recent = map(this.view.recent).filter(file=>!hidden?.has(file))
    const indexes:number[]=[]
    let kept=0
    for(const id of mapped)indexes.push(id?kept++:-1)
    const visits=(history:Visit[])=>history.map(({file,tab})=>({file:visible(file),tab:indexes[tab]??-1})).filter(v=>v.file)
    this.before = visits(this.before)
    this.after = visits(this.after)
    if (this.view.current) this.view.current = visible(this.view.current)
    this.agent.remapPages(fn)
  }
  private relocate(paths: Record<string, string>) {
    try { moveTableWidths(paths) } catch { this.notify('Could not carry over table widths.') }
    const map = (file: string) => paths[file] ?? file
    const redirects = this.view.redirects ??= {}
    for (const [old, target] of Object.entries(redirects)) redirects[old] = map(target)
    Object.assign(redirects, paths)
    if (this.doc && paths[this.doc.file]) {
      const file = map(this.doc.file)
      // Moving preserves the bytes and revision. Keep the editor, scroll position
      // and any new input unless a name collision changed its fallback title.
      if (file.split('/').at(-1) !== this.doc.file.split('/').at(-1)) this.editorKey++
      this.doc = { ...this.doc, file }
    }
    this.remap(map)
    let changed = false
    for (const chat of this.agent.chats) {
      for (const message of chat.messages) {
        for (const change of message.changes ?? []) {
          if (paths[change.file]) { change.file = map(change.file); changed = true }
        }
      }
    }
    if (changed) this.agent.persist()
  }
  private async load(file?: string, add = false, history = true, tab?:number) {
    if(file && this.hidden.has(file))return this.readArchive(file)
    this.fullChat = false
    const previous = this.doc
    const old = previous?.file
    const incoming = file ? await rpc<Doc>("read", { file }) : null
    if (this.dirty || this.doc !== previous) throw new Error("The page changed. Try again once saved.")
    if (file) {
      if (old && !this.hidden.has(old) && old !== file && history) {
        this.before.push({file:old,tab:this.view.activeTab??-1})
        this.after = []
      }
      const tabs = this.view.tabs
      const active=this.view.activeTab??-1
      let index=tab!==undefined && tabs[tab]===file ? tab : tabs[active]===file ? active : tabs.indexOf(file)
      if (index < 0 || (add && history && old)) {
        index=!this.preview && !add && old && active>=(this.view.pinnedCount ?? 0) ? active : tabs.length
        // Signal only a navigation that reuses an occupied slot. Renames,
        // new tabs, reordering and switching to an open page bypass this.
        if (tabs[index] && tabs[index] !== file) this.tabChange = { kind: 'replace' }
        tabs[index]=file
      }
      this.displayTab(index, incoming)
    } else this.displayTab(-1, null)
    this.remember()
  }
  start = () =>
    this.run(async () => {
      if (this.ready) return
      this.message = ''
      this.update()
      document.documentElement.dataset.motion = this.settings.motion?'on':'off'
      const onboarding = readSetting<'pending'|'done'|null>('onboarding', null)
      const firstLaunch = onboarding === null
        ? readSetting('view', null) === null && readSetting('history', null) === null
        : onboarding === 'pending'
      if (onboarding === null) this.savePreference('onboarding', firstLaunch ? 'pending' : 'done')
      void this.agent.loadModels(false)
      // Older views without an explicit backdrop choice use the new default.
      // Normalize the opaque preference so a temporary Mica toggle returns grey.
      if (typeof this.view.mica !== 'boolean') {
        this.view.mica = false
        this.view.softGrey = true
      }
      await this.applyBackdrop(this.view.mica === true ? 'mica' : this.view.softGrey ? 'grey' : 'solid')
      await this.index()
      const empty = !this.view.tabs.length && this.view.closedTabs?.length
      const first = empty ? undefined : this.view.current || this.view.tabs[0] ||
        this.pages.reduce<Page | undefined>((best, page) =>
          !best || (page.modified ?? 0) > (best.modified ?? 0) ? page : best, undefined)?.file
      try {
        await this.load(first, true)
      } catch (error) {
        // A single unreadable file must not lock the user out of the notebook.
        this.displayTab(-1, null)
        this.notify(String(error))
      }
      this.ready = true
      if (this.message) this.notify(this.message)
      if (firstLaunch) {
        this.onboardingPending = true
        this.view.ai = false
        this.startGuide()
        return
      }
      this.update()
      void this.agent.waitForModels().then(() => {
        if (this.ready && !this.guideOpen && this.view.ai && !this.agent.modelLoading &&
            !this.agent.models.length && !this.overlay) this.showProviderSetup()
      })
    })
  refresh = () =>
    this.run(async () => {
      if (!this.ready || this.dirty || this.saving || this.dialog) return
      await this.index()
      if (this.dirty) return
      if (this.preview) {
        const showing = this.preview
        const latest = await rpc<Doc>('read', {file: showing.file})
        if (this.preview === showing && showing.revision !== latest.revision) {
          this.preview = latest
          this.editorKey++
        }
        if (!this.view.current && this.preview) { this.doc = null; this.update(); return }
      }
      if (!this.view.current && !this.view.tabs.length && this.view.closedTabs?.length) {
        if (this.doc) this.displayTab(-1, null)
        this.update()
        return
      }
      if (!this.view.current) await this.load(this.view.tabs.at(-1) ?? this.pages[0]?.file, true, false)
      else {
        const showing = this.doc
        const latest = await rpc<Doc>("read", { file: this.view.current })
        if (!this.dirty && this.doc === showing && latest.revision !== showing?.revision) {
          this.doc = latest
          this.editorKey++
          this.status = ""
        }
        this.update()
      }
    })
  private edit = (body: string) => {
    if (this.preview || !this.doc || this.doc.body === body) return
    const statusChanged = this.status !== 'Saving…'
    this.doc = { ...this.doc, body }
    this.dirty = true
    this.status = "Saving…"
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => void this.save().catch((e) => this.notify(String(e))), 400)
    // The native editing surface already owns its text and caret.
    if(statusChanged)this.update()
  }
  private save = async (): Promise<void> => {
    clearTimeout(this.saveTimer)
    while (this.saving) await this.saving
    if (!this.dirty || !this.doc) return
    this.saving = this.flush().finally(() => {
      this.saving = undefined
    })
    await this.saving
  }
  // Blur and debounce can both arrive during an ID or revision change. Wait for
  // the new target even when the operation fails; its caller reports that error.
  private async changingTarget<T>(action: () => Promise<T>): Promise<T> {
    const task = action()
    this.saving = task.then(() => {}, () => {})
    try { return await task } finally { this.saving = undefined }
  }
  private async flush() {
    while (this.dirty && this.doc) {
      const writing: Doc = this.doc
      try {
        const saved = await rpc<Doc>("write", { ...writing })
        if (this.doc.file !== saved.file) throw new Error("Save target changed.")
        this.dirty = this.doc.body !== writing.body
        // A newly typed frontmatter block stays visible until this editor is
        // replaced. Tell the next save which bytes are already in its text.
        const inlineHeader = saved.body !== writing.body && writing.body.endsWith(saved.body)
          ? writing.body.slice(0, writing.body.length - saved.body.length) : undefined
        this.doc = { ...this.doc, revision: saved.revision, icon: saved.icon, inlineHeader }
        const page=this.byId.get(saved.file)
        if (page) {
          page.modified = Date.now()
          if (page.icon !== saved.icon) {
            page.icon = saved.icon
            this.projectArchive()
          }
        }
        this.status = this.dirty ? "Saving…" : ""
      } catch (e) {
        this.status = "Unsaved"
        this.dialog = { kind: "conflict" }
        clearTimeout(this.saveTimer)
        throw e
      } finally {
        this.update()
      }
    }
  }
  private open = (file: string, newTab = false, tab?:number) => {
    void this.run(async () => {
      await this.save()
      await this.load(this.view.redirects?.[file] ?? file, newTab, true, tab)
    })
  }
  private lastMove?: Record<string,string>
  private movePages: Workspace['movePages'] = async (files, parent) => {
    const undo = !files.length
    let moved: Record<string, string> | undefined
    await this.run(async () => {
      await this.save()
      // A blur or autosave during the move must wait for the new document ID.
      await this.changingTarget(async () => {
        const paths = await rpc<Record<string, string>>(undo ? 'undoMove' : 'moveBatch', { files, parent })
        if (!Object.keys(paths).length) return
        moved = paths
        this.lastMove = paths
        try { await this.index(paths) } finally { this.remember() }
        const file = files[0], name = paths[file]?.split('/').at(-1)
        if (undo) this.notify('Move undone')
        else if (files.length > 1) this.notify('Pages moved · Ctrl+Z to undo')
        else if (name && name !== file.split('/').at(-1)) this.notify(`Moved as “${name.slice(0, -3)}” · Ctrl+Z to undo`)
        else this.notify('Page moved · Ctrl+Z to undo')
      })
    })
    return moved
  }
  private move = (back: boolean) =>
    this.run(async () => {
      await this.save()
      const from = back ? this.before : this.after
      const dest = back ? this.after : this.before
      const visit = from.at(-1)
      const old = this.doc?.file
      const tab = this.view.activeTab??-1
      if (!visit) return
      await this.load(visit.file, false, false, visit.tab)
      from.pop()
      if (old) dest.push({file:old,tab})
      this.update()
    })
  private closeTab = (at: number) => this.tabAction(at, 'close')

  // Map positions rather than filenames: two tabs may point to the same page.
  private arrangeTabs(order: number[], pinned: number, inserted?: string) {
    const view = this.view
    const indexes = new Map(order.map((old, i) => [old, i]))
    indexes.delete(-1)
    view.tabs = order.map(i => i < 0 ? inserted! : view.tabs[i])
    view.activeTab = indexes.get(view.activeTab ?? -1) ?? -1
    view.pinnedCount = pinned
    for (const stack of [this.before, this.after]) {
      for (const visit of stack) visit.tab = indexes.get(visit.tab) ?? -1
    }
  }

  private tabAction: Workspace['tabAction'] = (at, action) => {
    void this.run(async () => {
      await this.save()
      const view = this.view, tabs = view.tabs, active = view.activeTab ?? -1
      const pins = view.pinnedCount ?? 0
      const order = tabs.map((_, i) => i)
      const closed = view.closedTabs ??= []
      if (action !== 'reopen' && !tabs[at]) return
      if (action === 'pin') {
        const unpin = at < pins
        order.splice(at, 1)
        order.splice(unpin ? pins - 1 : pins, 0, at)
        this.arrangeTabs(order, pins + (unpin ? -1 : 1))
      } else if (action === 'duplicate' || action === 'reopen') {
        const item = action === 'reopen' ? closed.at(-1) : { file: tabs[at], tab: at + 1, pinned: false }
        if (!item) return
        const pos = item.pinned ? Math.min(item.tab, pins) : Math.max(pins, Math.min(item.tab, tabs.length))
        const incoming = await rpc<Doc>('read', { file: item.file })
        if (this.dirty) throw new Error('The page changed. Try again once saved.')
        if (this.doc && this.doc.file !== item.file) {
          this.before.push({file: this.doc.file, tab: active})
          this.after = []
        }
        order.splice(pos, 0, -1)
        this.arrangeTabs(order, pins + Number(item.pinned), item.file)
        if (action === 'reopen') closed.pop()
        this.displayTab(pos, incoming)
      } else {
        const remove = (i: number) => action === 'close' ? i === at :
          i >= pins && i !== at && (action === 'others' || (action === 'left' ? i < at : i > at))
        const keep = order.filter(i => !remove(i))
        if (keep.length === tabs.length) return
        const next = action === 'close' ? (tabs[at+1] ? at+1 : at-1) : at
        const switchPage = remove(active)
        const incoming = switchPage && tabs[next] ? await rpc<Doc>('read', {file: tabs[next]}) : null
        if (this.dirty) throw new Error('The page changed. Try again once saved.')
        this.tabChange = { kind: 'close', removed: order.filter(remove) }
        // Removing right to left lets successive reopens restore the original order.
        for (const i of order.reverse()) if (remove(i)) closed.push({ file: tabs[i], tab:i, pinned:i<pins })
        if (closed.length > 50) closed.splice(0, closed.length-50)
        this.arrangeTabs(keep, keep.filter(i => i < pins).length)
        if (switchPage) this.displayTab(keep.indexOf(next), incoming)
      }
      this.remember()
    })
  }

  private displayTab(index: number, incoming: Doc | null) {
    this.preview = undefined
    this.view.activeTab = index
    this.doc = incoming
    this.view.current = incoming?.file
    if (incoming) this.view.recent = unique([incoming.file, ...this.view.recent]).slice(0, 30)
    this.fullChat = false
    this.searchOpen = false
    this.status = ''
    this.editorKey++
  }
  private popup = (dialog: Dialog | null) => {
    this.dialog = dialog
    this.searchOpen = false
    this.update()
  }
  dismiss = () => this.popup(null)
  purgeTrash = (item:TrashItem) => this.popup({kind:'purge',id:item.id,title:item.title})
  confirm = (value: string) => {
    const dialog = this.dialog
    if (!dialog) return
    const original = this.doc
    this.dismiss()
    void this.run(async () => {
      if (dialog.kind === "conflict") {
        this.message = ""
        if (!original || this.doc !== original) throw new Error('The page changed. Your latest edits are still open.')
        if (value === "copy") {
          const file = await rpc<string>("create", {
            title: "Recovered " + (this.byId.get(original.file)?.title || 'page'),
          })
          const copy = await rpc<Doc>("read", { file })
          const saved = await rpc<Doc>("write", { ...copy, body: original.body })
          await this.index()
          if (this.doc !== original) {
            this.notify('A copy was saved. Newer edits are still open on the original page.')
            return
          }
          this.dirty = false
          if (this.view.current) this.before.push({file: original.file, tab: this.view.activeTab ?? -1})
          this.after = []
          this.view.tabs.push(file)
          this.displayTab(this.view.tabs.length - 1, saved)
          this.remember()
        } else if (value === "reload") {
          const fresh = await rpc<Doc>("read", { file: original.file })
          if (this.doc !== original) throw new Error('The page changed. Your latest edits are still open.')
          this.dirty = false
          this.doc = fresh
          this.status = ""
          this.editorKey++
          this.update()
        }
        return
      }
      await this.save()
      if(dialog.kind==='purge'){
        await rpc('purgeTrash',{id:dialog.id})
        this.popup({kind:'bin',items:await rpc('trashList')})
        this.notify('Permanently deleted')
        return
      }
      if (dialog.kind === "trash") {
        await rpc("trash", { file: dialog.file })
        await this.index()
        if (!this.view.current) await this.load(this.view.tabs.at(-1) ?? this.pages[0]?.file, true, false)
        this.remember()
        this.notify("Moved to Trash")
        return
      }
      const name = value.trim()
      if (!name) return
      const file = await this.changingTarget(async () => {
        if (dialog.kind === 'bin') return rpc<string>('restore', { id: name })
        const file = dialog.kind === "create"
          ? await rpc<string>("create", { title: name, parent: dialog.file ?? null })
          : await rpc<string>("rename", { title: name, file: dialog.file })
        const old = dialog.file
        if (!old) return file
        const next =
          dialog.kind === "rename" ? file : file.slice(0, file.lastIndexOf("/") + 1) + old.split("/").at(-1)
        const folder = old.slice(0, old.lastIndexOf("/") + 1)
        const newFolder = next.slice(0, next.lastIndexOf("/") + 1)
        if (old !== next) {
          const paths: Record<string, string> = { [old]: next }
          if (dialog.kind === 'rename' && folder !== newFolder) {
            for (const p of this.byId.values()) {
              if (p.file !== old && p.file.startsWith(folder)) paths[p.file] = newFolder + p.file.slice(folder.length)
            }
          }
          this.relocate(paths)
        }
        return file
      })
      await this.index()
      await this.load(file, dialog.kind !== "rename", false)
    })
  }
  private rename = (file: string, title?: string) => {
    this.popup({ kind: "rename", file, title: this.byId.get(file)?.title ?? "" })
    if (title?.trim()) this.confirm(title)
  }
  private showSearch = () => {
    this.searchOpen = true
    this.update()
  }
  private showProviderSetup = () => {
    this.overlay = 'ai-setup'
    this.searchOpen = false
    this.update()
  }
  private withChat = (action: () => void) => {
    const commit = () => {
      if (this.agent.busyId === null && !this.agent.models.length) {
        this.showProviderSetup()
        return
      }
      action()
    }
    // Search hands focus to the composer on unmount, so ready actions must be synchronous.
    if (!this.agent.modelLoading) {
      commit()
      return
    }
    void this.run(async () => {
      await this.agent.waitForModels()
      commit()
    })
  }
  startGuide = () => {
    if (this.guideOpen) return
    this.guideRestoreSidebar = this.view.sidebar
    this.view.sidebar = true
    this.overlay = null
    this.searchOpen = false
    this.fullChat = false
    this.guideOpen = true
    this.update()
    // Startup can auto-close a sidebar while the window is still settling.
    requestAnimationFrame(() => {
      if (this.guideOpen && !this.view.sidebar) {
        this.view.sidebar = true
        this.update()
      }
    })
  }
  endGuide = (completed: boolean) => {
    if (!this.guideOpen) return
    this.guideOpen = false
    if (this.guideRestoreSidebar !== undefined) this.view.sidebar = this.guideRestoreSidebar
    this.guideRestoreSidebar = undefined
    const firstRun = this.onboardingPending
    if (firstRun) {
      this.onboardingPending = false
      this.savePreference('onboarding', 'done')
    }
    this.remember()
    if (firstRun && completed) {
      void this.run(async () => {
        await this.agent.waitForModels()
        if (!this.agent.models.length && !this.overlay) this.showProviderSetup()
      })
    }
  }
  finishSetup = () => {
    if (this.overlay !== 'ai-setup' || !this.agent.models.length) return
    this.overlay = null
    this.fullChat = false
    this.view.ai = true
    this.remember()
  }
  private openSettings = (category: SettingsCategory = 'Appearance') => {
    this.settingsCategory = category
    this.showOverlay('settings')
  }
  private toggleAI = () => {
    if (this.view.ai) {
      this.fullChat = false
      this.view.ai = false
      this.remember()
      return
    }
    this.fullChat = false
    this.withChat(() => {
      this.view.ai = true
      this.remember()
    })
  }
  private toggleSidebar = () => {
    this.view.sidebar = !this.view.sidebar
    this.remember()
  }
  private async applyBackdrop(mode: Workspace['backdrop']) {
    const enabled = mode === 'mica'
    const active = await invoke<boolean>('set_mica', { enabled }).catch(() => false)
    if (enabled && !active) return false
    this.backdrop = mode
    document.documentElement.classList.toggle('mica', enabled)
    document.documentElement.classList.toggle('soft-grey', mode === 'grey')
    return true
  }
  private setBackdrop = (mode: Workspace['backdrop']) =>
    this.run(async () => {
      if (mode === this.backdrop) return
      if (!await this.applyBackdrop(mode)) {
        this.notify('Windows Mica requires Windows 11 version 22H2 or later.')
        return
      }
      // Keep legacy true/false profiles and remember the preferred opaque
      // background when the sidebar shortcut temporarily switches Mica on.
      this.view.mica = mode === 'mica'
      if (mode !== 'mica') this.view.softGrey = mode === 'grey'
      this.remember()
    })
  private toggleMica = () => this.setBackdrop(this.backdrop !== 'mica' ? 'mica' : this.view.softGrey ? 'grey' : 'solid')
  private create = (parent?: string) => this.popup({ kind: "create", file: parent, title: "" })
  private windowAction: Workspace["windowAction"] = (action) => {
    if (action === "close")
      void this.run(async () => {
        await this.save()
        this.agent.persist()
        await invoke("window_action", { action })
      })
    else void invoke("window_action", { action }).catch((e) => this.notify(String(e)))
  }
  private follow = (href: string) => {
    if (href === importSettingsHref) {
      this.endGuide(false)
      this.openSettings('Import')
      return
    }
    const link=href.match(/^(?:#(?:meowtion|notionify)-chat-|(?:meowtion|notionify):\/\/chat\/)(\d+)$/i)
    if(link){
      const chat=this.agent.chats.find(c=>c.id===Number(link[1]))
      if(!chat)return this.notify('This chat is no longer in this workspace.')
      this.withChat(() => {
        this.agent.select(chat.id)
        this.view.ai=true
        this.searchOpen=false
        this.remember()
      })
      return
    }
    return this.run(async () => {
      if (/^https?:\/\//i.test(href)) {
        await invoke('open_target',{target:href})
        return
      }
      const source = this.preview?.file ?? this.doc?.file ?? 'pages/Untitled.md'
      if (/^(?:\.\.\/)*assets\//.test(href)) {
        await invoke('open_target', {page:source,target:this.attachmentPath(source, href)})
        return
      }
      let file = await rpc<string | null>("follow", { file: source, href })
      if (!file && this.view.redirects) {
        file = await rpc<string | null>('followMoved', { file: source, href, paths: this.view.redirects })
      }
      if (!file) {
        this.notify("This link does not point to a page in the notebook.")
        return
      }
      this.open(file)
    })
  }
  private search: Workspace['search'] = async q => {
    const hits=await rpc<Hit[]>('search',{q})
    return hits.filter(hit=>!this.hidden.has(hit.file))
  }
  private attachmentPath(file: string | undefined, url: string) {
    const up = url.match(/^(?:\.\.\/)+(?=assets\/)/)?.[0]
    // A page moved towards the root can still contain links from its old depth.
    if (up && Object.entries(this.view.redirects ?? {}).some(([old, next]) =>
      next === file && old.split('/').length === up.split('/').length)) url = url.slice(up.length)
    return url
  }
  private assetUrl: Workspace["assetUrl"] = (url) => {
    const file = this.preview?.file ?? this.doc?.file
    return rpc('asset', { url: this.attachmentPath(file, url), file })
  }
  private upload: Workspace["upload"] = async (blob) => {
    if (this.preview) throw new Error('Unarchive this page to attach files.')
    return rpc("upload", { file: this.doc?.file, name: blob.name, data: await uploadData(blob) })
  }
  private send = (text: string) => {
    if (text.trim().toLowerCase() === '/mcp') {
      if (this.agent.current.draft.trim().toLowerCase() === '/mcp') this.agent.draft('')
      this.openSettings('MCP')
      return
    }
    const chat = this.agent.current
    const draft = chat.draft
    return this.run(async () => {
      await this.save()
      if (chat !== this.agent.current || chat.draft !== draft) {
        this.notify('Chat or draft changed. Message was not sent.')
        return
      }
      void this.agent.send(text, this.preview?.file ?? this.doc?.file,this.settings.showChanges)
    })
  }
  private revert = async (change:Change) => {
    await this.save()
    await rpc('revert',{...change})
    change.reverted=true
    this.agent.change()
    await this.refresh()
  }
  private jumpToEdit=(file:string,phrase?:string)=>this.run(async()=>{
    await this.save()
    await this.load(file)
    if(!phrase)return
    requestAnimationFrame(()=>{
      if(this.doc?.file!==file)return
      const editor=document.querySelector('.bn-editor')
      if(!editor)return
      const walker=document.createTreeWalker(editor,NodeFilter.SHOW_TEXT)
      for(let node=walker.nextNode();node;node=walker.nextNode()){
        const start=node.textContent?.indexOf(phrase)??-1
        if(start<0)continue
        const range=document.createRange()
        range.setStart(node,start)
        range.setEnd(node,start+phrase.length)
        node.parentElement?.scrollIntoView({block:'center',behavior:this.settings.motion && !matchMedia('(prefers-reduced-motion: reduce)').matches?'smooth':'instant'})
        if(CSS.highlights){
          const mark=new Highlight(range)
          CSS.highlights.set('notionify-edit',mark)
          window.setTimeout(()=>{if(CSS.highlights.get('notionify-edit')===mark)CSS.highlights.delete('notionify-edit')},3200)
        }
        break
      }
    })
  })
  showOverlay = (overlay:Notebook['overlay']) => {
    if (overlay!=='personalize') this.creatingAgent=false
    this.overlay=overlay
    this.searchOpen=false
    this.update()
  }
  close = () => this.windowAction("close")
  quit = () => this.run(async () => {
    try {
      await this.save()
      this.agent.persist()
      await invoke('window_action', { action: 'quit' })
    } catch (error) {
      await invoke('window_action', { action: 'restore' })
      throw error
    }
  })
  shortcut = (e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      this.dialog ||
      this.overlay || this.guideOpen || document.querySelector('dialog[open]') ||
      this.searchOpen ||
      !e.ctrlKey ||
      e.altKey ||
      (e.shiftKey && e.code !== "KeyT")
    )
      return
    const actions: Record<string, () => void> = {
      Comma: () => this.openSettings(),
      KeyK: this.showSearch,
      KeyP: this.showSearch,
      KeyT: () => e.shiftKey ? this.tabAction(-1, 'reopen') : document.querySelector<HTMLButtonElement>(".shell-new")?.click(),
      KeyJ: this.toggleAI,
      KeyN: () => this.create(),
      KeyS: () => this.run(this.save),
      KeyW: () => this.preview ? this.closeArchivePreview() : this.doc && this.closeTab(this.view.activeTab??-1),
    }
    if (!(e.target instanceof Element && e.target.closest("input,textarea,[contenteditable=true]"))) {
      actions.KeyB = this.toggleSidebar
      if (!this.preview && !e.repeat) actions.KeyZ = () => this.movePages([], null)
    }
    const fn = actions[e.code]
    if (fn) {
      e.preventDefault()
      e.stopPropagation()
      fn()
    }
  }
  workspace(): Workspace {
    const { view, agent, editorKey } = this
    const current = this.byId.get(this.preview?.file ?? view.current ?? '') ?? null
    const lineage = current ? [...(this.ancestors.get(current.file) ?? []), current] : []
    const covering = this.preview ? lineage.filter(p => view.archived?.includes(p.file)) : []
    const root = covering[0]
    return {
      settings: this.settings,
      flushWorkspace: async () => { await this.queue; await this.save(); this.agent.persist(true) },
      configure: (key,enabled)=>{
        if (['centered','fitTables','showEdited','mentions','tabCompletion','sidebarSearch','chatTabs','showAgents','showFavorites'].includes(key)) return
        this.settings={...this.settings,[key]:enabled}
        document.documentElement.dataset.motion=this.settings.motion?'on':'off'
        this.savePreference('settings',this.settings)
        this.update()
      },
      fullChat:this.fullChat, floatingChat:this.floatingChat,
      setFullChat:(flag)=>{ if(flag && !this.agent.models.length){this.showProviderSetup();return} this.fullChat=flag; if(flag){this.floatingChat=false;this.savePreference('floatingChat',false)} this.update() },
      setFloatingChat:(flag)=>{ this.floatingChat=flag; this.fullChat=false;this.savePreference('floatingChat',flag);this.update() },
      openSettings:this.openSettings, settingsCategory:this.settingsCategory,
      guideOpen:this.guideOpen, startGuide:this.startGuide, endGuide:this.endGuide, finishSetup:this.finishSetup,
      manageChats:()=>this.showOverlay('chats'),
      renameChat:agent.renameChat,removeChat:agent.removeChat,
      personalize:()=>this.showOverlay('personalize'),
      editSkills:()=>this.showOverlay('skills'),
      skills:this.skills,
      saveSkills:(skills)=>{persist('skills',skills); this.skills=skills; this.update()},
      profile:this.creatingAgent ? {name:'',accessory:0} : agent.profile,
      profiles:agent.profiles,
      switchAgent:(profile)=>{this.withChat(()=>{agent.switchAgent(profile);view.ai=true;this.remember()})},
      removeAgent:agent.removeAgent,
      newAgent:()=>{this.creatingAgent=true;this.showOverlay('personalize')},
      setProfile:(profile,instruction)=>{
        const created=this.creatingAgent
        if(created){
          if(agent.profiles.some(p=>p.name.toLowerCase()===profile.name.toLowerCase()))throw new Error('Choose a unique agent name.')
          agent.newChat(); view.ai=true
        }
        agent.setProfile(profile,instruction,created)
        this.remember()
        if(created && !agent.models.length){
          view.ai=false
          void this.run(async()=>{await agent.waitForModels();if(!agent.models.length && !this.overlay)this.showProviderSetup()})
        }
      },
      loadModels:agent.loadModels, modelLoading:agent.modelLoading,limits:agent.limits,
      levels:agent.levels,level:agent.level,loadingLevels:agent.loadingLevels,setLevel:agent.setLevel,
      levelName:agent.levelName,levelCurrent:agent.levelCurrent,levelSource:agent.levelSource,levelWarning:agent.levelWarning,
      prepareLevels:agent.prepareLevels,
      subscribeChat:agent.subscribeChat,chatVersion:agent.chatVersion,
      access:agent.access,setAccess:agent.setAccess,permission:agent.permissions[0],decide:agent.decide,
      refresh:this.refresh, revert:this.revert,jumpToEdit:this.jumpToEdit,
      archived:this.archived,
      archivePreview:root ? {root, at:view.archivedAt?.[root.file], separate:covering.length>1} : undefined,
      openArchived:this.openArchived, closeArchivePreview:this.closeArchivePreview,
      archive:files=>this.changeArchive(files),restoreArchived:(file,opened)=>this.changeArchive([file],true,opened),
      showArchive:()=>this.showOverlay('archive'),
      tree: this.tree,
      pages: this.pages,
      current,
      doc: this.preview ?? this.doc,
      breadcrumbs: lineage,
      tabs: view.tabs.flatMap((f) => this.byId.get(f) ?? []),
      activeTab:this.preview ? view.tabs.length : view.activeTab??-1,
      tabChange: this.tabChange,
      favorites: view.favorites,
      recent: view.recent,
      open: this.open,
      closeTab: this.closeTab,
      pinnedCount: view.pinnedCount ?? 0,
      canReopenTab: !!view.closedTabs?.length,
      tabAction: this.tabAction,
      back: this.preview ? this.closeArchivePreview : () => this.move(true),
      forward: () => this.move(false),
      canBack: !!this.preview || !!this.before.length,
      canForward: !this.preview && !!this.after.length,
      create: this.create,
      movePages: this.movePages, lastMove:this.lastMove,
      rename: this.rename,
      duplicate: (file) =>
        this.run(async () => {
          await this.save()
          const copy = await rpc<string>("duplicate", { file })
          await this.index()
          await this.load(copy, true)
        }),
      trash: (file) => {
        if(this.archived.some(item=>this.ancestors.get(item.page.file)?.some(p=>p.file===file))) {
          this.notify('Restore archived subpages before moving this page to Trash.')
          return
        }
        this.popup({ kind: 'trash', title: this.byId.get(file)?.title ?? '', file })
      },
      showTrash: () => this.run(async () => this.popup({ kind: "bin", items: await rpc("trashList") })),
      favorite: (file) => {
        view.favorites = view.favorites.includes(file)
          ? view.favorites.filter((f) => f !== file)
          : [...view.favorites, file]
        this.remember()
      },
      setIcon: (icon) =>
        this.run(async () => {
          if (this.preview) return
          await this.save()
          const file = this.doc?.file
          if (file) {
            await this.changingTarget(async () => {
              const saved = await rpc<Doc>("icon", { file, icon, revision: this.doc?.revision })
              if (this.doc?.inlineHeader && !this.dirty) {
                this.doc = saved
                this.editorKey++
              } else if (this.doc) this.doc = { ...this.doc, icon: saved.icon, revision: saved.revision }
            })
            await this.index()
            this.update()
          }
        }),
      // A delayed upload/change event can outlive the editor that created it.
      edit: body => { if (this.editorKey === editorKey) this.edit(body) },
      save: this.save,
      saveStatus: this.status,
      editorKey: this.editorKey,
      raw: !this.preview && this.raw,
      toggleRaw: () =>
        this.run(async () => {
          await this.save()
          if (this.doc?.inlineHeader) {
            this.doc = { ...this.doc, body: this.doc.body.slice(this.doc.inlineHeader.length), inlineHeader: undefined }
          }
          this.raw = !this.raw
          this.editorKey++
          this.update()
        }),
      upload: this.upload,
      assetUrl: this.assetUrl,
      follow: this.follow,
      sidebar: view.sidebar,
      toggleSidebar: this.toggleSidebar,
      backdrop: this.backdrop,
      setBackdrop: this.setBackdrop,
      mica: this.backdrop === 'mica',
      toggleMica: this.toggleMica,
      ai: view.ai,
      toggleAI: this.toggleAI,
      searchOpen: this.searchOpen,
      showSearch: this.showSearch,
      hideSearch: () => {
        this.searchOpen = false
        this.update()
      },
      search: this.search,
      chats: agent.chats,
      chat: agent.current,
      newChat: () => {
        this.withChat(()=>{agent.newChat();view.ai=true;this.remember()})
      },
      selectChat: (id) => {
        this.withChat(()=>{agent.select(id);view.ai=true;this.remember()})
      },
      draft: agent.draft,
      send: this.send,
      stop: agent.stop,
      busyId: agent.busyId,
      models: agent.models,
      setModel: agent.setModel,
      ask: (text) => {
        this.withChat(()=>{view.ai=true;this.searchOpen=false;agent.draft(text);this.remember()})
      },
      windowAction: this.windowAction,
      notify: this.notify,
    }
  }
}
