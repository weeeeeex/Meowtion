import { readSetting, persist, rpc } from "./bridge"
import type { Chat, Msg, Profile, Change, Access, Permission, Page, ThinkingControls } from "./types"
import { plainMentions } from './Mentions'
import { invoke } from '@tauri-apps/api/core'

// Generated titles are UI labels. Keep manually named chats, drafts, and messages verbatim.
const displayTitle = (title: string) => title.replace(/\bNotionify\b/g, 'Meowtion')

function fresh(): Chat {
  return { id: Date.now(), title: "New AI chat", messages: [], updated: Date.now(), draft: "" }
}

export class Agent {
  chats = readSetting<Chat[]>("history", [])
  models = readSetting<[string, string][]>("models", [])
  limits: Record<string,number> = {}
  modelLoading = false
  private modelsTask?: Promise<void>
  levels:[string,string][]=[]
  levelCurrent:string|null=null
  levelSource:ThinkingControls['source']|null=null
  levelWarning:string|null=null
  loadingLevels=false
  private levelsReady=false
  private levelsTask?:Promise<boolean>
  private prepared=''
  private generation=0
  private levelsByModel=readSetting<Record<string,string>>('thinking',{})
  private levelSources=readSetting<Record<string,ThinkingControls['source']>>('thinkingSources',{})
  private chatListeners=new Set<()=>void>()
  private chatRevision=0
  subscribeChat=(fn:()=>void)=>{
    this.chatListeners.add(fn)
    return ()=>{this.chatListeners.delete(fn)}
  }
  chatVersion=()=>this.chatRevision
  private renderChat=()=>{
    this.chatRevision++
    this.chatListeners.forEach(fn=>fn())
  }
  get level(){
    if(!this.levelsReady)return null
    const saved=this.levelsByModel[this.current.model??'']
    if(this.levels.some(([id])=>id===saved))return saved
    return this.levels.some(([id])=>id===this.levelCurrent)?this.levelCurrent:null
  }
  get levelName(){return this.levels.find(([id])=>id===this.level)?.[1]??null}
  setLevel=(id:string)=>{
    const model=this.current.model
    if(!model||this.modelLoading||!this.levelsReady||!this.levels.some(([value])=>value===id))return
    this.levelsByModel[model]=id
    if(this.levelSource)this.levelSources[model]=this.levelSource
    this.change()
  }
  prepareLevels=()=>{
    if(!this.modelLoading && this.prepared!==this.current.model)void this.loadLevels()
  }
  private loadLevels():Promise<boolean>{
    const model=this.current.model
    if(this.loadingLevels&&this.prepared===model&&this.levelsTask)return this.levelsTask
    this.prepared=model??''
    const generation=++this.generation
    this.levels=[]
    this.levelCurrent=null
    this.levelSource=null
    this.levelWarning=null
    this.levelsReady=false
    this.loadingLevels=!!model
    if(!model)return Promise.resolve(false)
    this.update()
    this.levelsTask=(async()=>{
      try {
        const data=await rpc<ThinkingControls>('levels',{model})
        if(generation!==this.generation)return false
        this.levels=data.levels
        this.levelCurrent=data.currentValue
        this.levelSource=data.source
        this.levelWarning=data.warning
        const previousSource=this.levelSources[model]??'provider'
        if(previousSource!==data.source || !this.levels.some(([key])=>key===this.levelsByModel[model])){
          delete this.levelsByModel[model]
          delete this.levelSources[model]
        }
        if(data.models.length)this.models=data.models
        this.levelsReady=true
        return true
      } catch(e){
        if(generation===this.generation)this.notify(`Thinking levels: ${String(e)}`)
        return false
      } finally {
        if(generation===this.generation){this.loadingLevels=false; this.change()}
      }
    })()
    return this.levelsTask
  }
  profile = readSetting<Profile>('profile',{name:'Meowtion AI', accessory:0})
  profiles = readSetting<Profile[]>('profiles',[{name:'Meowtion AI',accessory:0,instruction:null}])
  defaultInstruction = readSetting<string|null>('instruction',null)
  access = readSetting<Access>('access',readSetting('readOnly',false)?'read':'review')
  permissions:Permission[]=[]
  private preferred = readSetting<string>('model', '')
  private defaultModel = ''
  selected = readSetting<number>("selected", 0)
  busyId: number | null = null
  private activeAccess: Access | null = null
  private cancelling = false
  private turn?: number
  private running = false
  private persistTimer = 0
  constructor(
    private update: () => void,
    private refresh: () => void,
    private notify: (s: string) => void,
    private pages: ()=>Page[],
  ) {
    // Only migrate the built-in agent identity. Leave user-written text alone.
    const legacy = 'Notionify AI'
    const builtin = 'Meowtion AI'
    const names = new Set(this.profiles.map(p => p.name))
    if (names.has(legacy) || this.profile.name === legacy) {
      // A custom agent could already have the new name. Keep both profiles.
      let custom = builtin
      for (let i = 2; names.has(custom); i++) custom = `${builtin} (${i})`
      const migrate = (name: string) => name === legacy ? builtin : name === builtin ? custom : name
      this.profile.name = migrate(this.profile.name)
      for (const p of this.profiles) p.name = migrate(p.name)
      for (const c of this.chats) if (c.agent) c.agent = migrate(c.agent)
    }
    if (!this.chats.length) this.chats = [fresh()]
    for (const c of this.chats) {
      if(!c.renamed && c.title.includes('[[pages/'))c.title=plainMentions(c.messages[0]?.text||c.title,[]).split('\n')[0].slice(0,60)
      if (!c.renamed) c.title = displayTitle(c.title)
      if (!c.agent) c.agent=this.profile.name
      if (c.instruction === undefined) c.instruction = this.defaultInstruction
      if (this.preferred) c.model = this.preferred
      const last = c.messages.at(-1)
      if (last?.role === "assistant" && last.activity) {
        last.activity = undefined
        last.error = "Interrupted when the app closed."
      }
    }
  }
  get current() {
    return this.chats.find((c) => c.id === this.selected) ?? this.chats[0]
  }
  loadModels = (refresh=true) => {
    if (this.modelLoading || this.busyId!==null) return this.modelsTask ?? Promise.resolve()
    this.modelLoading = true
    this.generation++
    this.loadingLevels=false
    this.levels=[]
    this.levelsReady=false
    this.levelCurrent=null
    this.levelSource=null
    this.levelWarning=null
    this.update()
    this.modelsTask = (async () => {
      try {
        const info = await rpc<{models:[string,string][];current:string;limits:Record<string,number>}>('models',{refresh})
        this.models = info.models
        this.limits = info.limits
        this.defaultModel = this.models.some(([id])=>id===info.current) ? info.current : this.models[0]?.[0] ?? ''
        if (this.preferred && !this.models.some(([id])=>id===this.preferred)) this.preferred=''
        for (const chat of this.chats) chat.model = this.preferred || this.defaultModel || undefined
        this.prepared=''
        this.levels=[]
      } catch (e) { this.notify(String(e)) }
      finally { this.modelLoading = false; this.change() }
    })()
    return this.modelsTask
  }
  waitForModels = async () => {
    if (this.modelLoading) await this.modelsTask
  }
  setAccess = (value:Access) => {
    this.access=value
    this.change()
  }
  decide = async (allow:boolean)=>{
    const item=this.permissions.shift()
    const turn=this.turn
    if(!item)return
    this.update()
    try { await rpc('decide',{access:this.activeAccess??this.access,request:item.request,allow}) }
    catch(e){ if(this.busyId!==null && this.turn===turn && !this.cancelling)this.permissions.unshift(item); this.notify(String(e)) }
  }
  setProfile = (profile:Profile, instruction:string|null, creating=false) => {
    const old=this.profile.name
    if(!creating && old!==profile.name && old!=='Meowtion AI') {
      this.profiles=this.profiles.filter(p=>p.name!==old)
      for(const chat of this.chats) if(chat.agent===old) chat.agent=profile.name
    }
    this.defaultInstruction=instruction
    this.current.agent=profile.name
    this.current.instruction=instruction
    this.profile={...profile,instruction}
    this.profiles=[...this.profiles.filter(p=>p.name!==profile.name),this.profile]
    this.change()
  }
  switchAgent = (profile:Profile) => {
    this.profile=profile
    this.defaultInstruction=profile.instruction??null
    this.newChat()
  }
  removeAgent = () => {
    const old=this.profile.name
    if(old==='Meowtion AI')return
    const fallback=this.profiles.find(p=>p.name==='Meowtion AI')??{name:'Meowtion AI',accessory:0}
    for(const chat of this.chats) if(chat.agent===old) {
      chat.agent=fallback.name
      chat.instruction=fallback.instruction??null
    }
    this.profiles=this.profiles.filter(p=>p.name!==old)
    this.profile=fallback
    this.defaultInstruction=fallback.instruction??null
    this.change()
  }
  remapPages(fn:(file:string)=>string) {
    const map = (value?:string|null) => value ? fn(value)||null : null
    const previous=this.defaultInstruction
    this.defaultInstruction=map(this.defaultInstruction)
    let changed=previous!==this.defaultInstruction
    for(const item of [...this.chats,...this.profiles,this.profile]) {
      const next=map(item.instruction)
      if(next!==item.instruction) {item.instruction=next;changed=true}
    }
    for(const chat of this.chats){
      const draft=chat.draft.replace(/\[\[(pages\/[^\n]*?\.md)\]\]/g,(match,file)=>{
        const next=fn(file)
        return next?`[[${next}]]`:match
      })
      if(draft!==chat.draft){chat.draft=draft;changed=true}
    }
    if(changed)this.persist()
  }
  persist = (strict=false) => {
    clearTimeout(this.persistTimer)
    try {
      persist("history", this.chats)
      persist("selected", this.current.id)
      persist("models", this.models)
      persist('profile',this.profile)
      persist('profiles',this.profiles)
      persist('access',this.access)
      persist('instruction',this.defaultInstruction)
      persist('model',this.preferred)
      persist('thinking',this.levelsByModel)
      persist('thinkingSources',this.levelSources)
    } catch {
      this.notify("Chat history could not be saved. Local storage is full.")
      if(strict)throw new Error('Chat history could not be saved. Free some local storage before moving data.')
    }
  }
  change = (chatOnly=false) => {
    if(chatOnly)this.renderChat();else this.update()
    clearTimeout(this.persistTimer)
    this.persistTimer = window.setTimeout(this.persist, 300)
  }
  newChat = () => {
    const empty = this.chats.find((c) => !c.messages.length && !c.draft && !c.renamed)
    if (empty) {empty.agent=this.profile.name;empty.instruction=this.defaultInstruction;return this.select(empty.id)}
    const chat = fresh()
    while (this.chats.some(existing => existing.id === chat.id)) chat.id++
    chat.agent=this.profile.name
    chat.model = this.preferred || this.defaultModel || undefined
    chat.instruction = this.defaultInstruction
    this.chats = [chat, ...this.chats]
    this.select(chat.id)
  }
  select = (id: number) => {
    this.selected = id
    const selected=this.profiles.find(p=>p.name===this.current.agent)
    if(selected && selected.name!==this.profile.name){
      this.profile=selected
      this.defaultInstruction=selected.instruction??null
    }
    this.change()
  }
  renameChat=(id:number,title:string)=>{
    const chat=this.chats.find(c=>c.id===id)
    if(!chat||!title.trim()||id===this.busyId)return
    chat.title=title.trim()
    chat.renamed=true
    this.change()
  }
  removeChat=(id:number)=>{
    if(id===this.busyId)return
    const active=this.current.id
    this.chats=this.chats.filter(c=>c.id!==id)
    if(!this.chats.length)this.newChat()
    else if(active===id)this.select(this.chats[0].id)
    else this.change()
  }
  draft = (s: string) => {
    this.current.draft = s
    this.change(true)
  }
  setModel = (id: string) => {
    this.preferred=id
    for (const chat of this.chats) chat.model = id || this.defaultModel || undefined
    void this.loadLevels()
    this.change()
  }
  async send(text: string, file?: string, review = true) {
    if (!text.trim() || this.busyId !== null || this.modelLoading) return
    const compact = text.trim().toLowerCase() === '/compact'
    if (compact) {
      if (!this.current.session) return this.notify('Send a message in this chat before compacting its context.')
      text = '/compact'
      review = false
    }
    const requestedChat=this.current
    const requestedModel=requestedChat.model
    const requestedDraft=requestedChat.draft
    if(!requestedModel)return this.notify('Add or enable an API provider in Settings → AI first.')
    if(!compact && (this.prepared!==this.current.model || !this.levelsReady)){
      if(!await this.loadLevels())return
      // Another send/model switch can win while discovery is pending.
      if(this.busyId!==null || this.modelLoading || this.current!==requestedChat || this.current.model!==requestedModel || this.prepared!==this.current.model)return
      if(requestedChat.draft!==requestedDraft)return this.notify('Draft changed. Message was not sent.')
    }
    const chat = this.current
    const access=this.access
    const answer: Msg = { role: "assistant", text: "", startedAt:Date.now(), activity: compact ? 'Compacting context…' : 'Thinking', ...(compact ? { compact: true } : {}) }
    this.busyId = chat.id
    this.activeAccess=access
    this.cancelling = false
    if (!chat.messages.length && !chat.renamed) chat.title = displayTitle(plainMentions(text.trim(),this.pages()).split("\n")[0].slice(0, 60))
    chat.draft = ""
    chat.updated = Date.now()
    chat.messages = [...chat.messages, { role: "user", text }, answer]
    this.chats = [chat, ...this.chats.filter((c) => c.id !== chat.id)]
    this.change()
    try {
      const now=new Date()
      const date = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} (${now.toLocaleDateString('en',{weekday:'long'})}, ${Intl.DateTimeFormat().resolvedOptions().timeZone})`
      this.turn = await rpc<number>("ask", { text, file, id: chat.id, model: chat.model, effort:this.level??undefined, manualEffort:this.levelSource==='manual'&&this.level!==null, session: chat.session, access:this.access, review, instruction:this.pages().some(p=>p.file===chat.instruction)?chat.instruction:null, name:this.profile.name, date })
      if (this.cancelling) this.cancelTurn(this.turn)
      await this.collect(chat, answer, review && access!=='read')
    } catch (e) {
      this.finish(answer, String(e))
    }
  }
  stop = () => {
    if (this.busyId === null || this.cancelling) return
    this.cancelling = true
    const answer = this.chats.find(c => c.id === this.busyId)?.messages.at(-1)
    // A quick acknowledgement replaces the current activity in place. Show an
    // interim label only when the provider actually takes a while to stop.
    if (answer) window.setTimeout(() => {
      if (this.cancelling && answer.activity) {
        answer.activity = 'Stopping…'
        this.renderChat()
      }
    }, 220)
    this.permissions=[]
    this.update()
    if (this.turn !== undefined) this.cancelTurn(this.turn)
  }
  private cancelTurn(turn: number) {
    void rpc('stop', {turn}).catch(e => {
      if (this.turn !== turn) return
      this.cancelling = false
      this.notify(String(e))
    })
  }
  private finish(answer: Msg, error?: string, reason?: string) {
    error ??= answer.error
    this.permissions=[]
    this.busyId = null
    this.activeAccess=null
    if(answer.startedAt)answer.elapsedMs=Date.now()-answer.startedAt
    this.turn = undefined
    answer.activity = undefined
    const stopped = reason === 'cancelled' || (this.cancelling && (!error || /cancelled|canceled|aborted/i.test(error)))
    if (stopped) answer.stopped = true
    else if (error) answer.error = error
    else if (!answer.text && answer.compact) answer.error = 'The engine did not confirm compaction. Try /compact again.'
    else if (!answer.text) answer.text = 'OpenCode returned no text.'
    // Distinguish a literal reply from the placeholder in older chat logs.
    else if (answer.text === 'Stopped.') answer.stopped = false
    this.cancelling = false
    this.change()
    this.persist()
    this.refresh()
    if(!stopped)void invoke('request_attention').catch(()=>{})
  }
  private async collect(chat: Chat, answer: Msg, review:boolean) {
    if (this.running) return
    this.running = true
    let compactId: string | undefined
    try {
      while (this.busyId === chat.id) {
        const events = await rpc<Array<{ type: string; data: any }>>("events", {access:this.activeAccess??this.access})
        for (const { type, data } of events) {
          if (data?.chat_id && data.chat_id !== chat.id) continue
          if (!chat.session && data?.session_id && type!=='SessionCreated' && type!=='TurnDone') continue
          if (chat.session && data?.session_id && data.session_id !== chat.session) continue
          switch (type) {
            case 'Compaction':
              if (!this.cancelling && data.status === 'started') {
                answer.activity = 'Compacting context…'
                compactId = data.compaction_id
              }
              if (answer.compact && compactId && data.compaction_id === compactId && data.status === 'failed') answer.error = data.error || 'Context compaction failed. Try again.'
              // Session resume can replay old completed compactions. Only a
              // matching live start/completion confirms this command.
              if (!this.cancelling && answer.compact && compactId && data.compaction_id === compactId && data.status === 'completed') answer.text = 'Chat context compacted. Your pages and chat history are unchanged.'
              break
            case 'Permission':
              this.permissions.push(data)
              if(this.cancelling)void this.decide(false)
              else answer.activity='Waiting for approval'
              break
            case "SessionCreated":
              chat.session = data.session_id
              chat.model = this.preferred || data.current_model
              if (data.models?.length) this.models = data.models
              break
            case "ModelChanged":
              chat.model = this.preferred || data.value
              break
            case 'Usage':
              chat.usage={used:data.used,size:data.size,model:chat.model}
              break
            case "SessionTitle":
              if(!chat.renamed)chat.title = displayTitle(plainMentions(data.title,this.pages()))
              break
            case "MessageDelta":
              if (this.cancelling || answer.compact) break
              answer.text += data.text
              answer.activity = "Writing"
              break
            case "ToolCall":
              if (this.cancelling) break
              answer.activity = data.status==='completed' ? 'Thinking'
                : (typeof data.title==='string' && data.title.trim()) ||
                (data.path ? `${["edit","delete","move"].includes(data.kind)?'Updating':'Reading'} ${data.path}` :
                  ({edit:'Updating pages',delete:'Deleting page',move:'Moving page',search:'Searching notes',fetch:'Fetching web page',websearch:'Searching the web',read:'Reading page',execute:'Running tool'} as Record<string,string>)[data.kind] || `Using ${data.kind || 'tool'}`)
              break
            case "TurnDone":
              if (review) answer.changes=await rpc<Change[]>('review').catch(()=>{this.notify('Could not load changes.');return []})
              this.finish(answer, data.error, data.stop_reason)
              return
            case "Error":
              this.finish(answer, data)
              return
            case "Status":
              if (data === "disconnected") {
                this.finish(answer, "OpenCode disconnected. Check your notes before retrying.")
                return
              }
              if (!this.cancelling && data.startsWith("OpenCode retry")) answer.activity = data
          }
        }
        if (events.length) {
          chat.messages = [...chat.messages]
          this.change(events.every(e=>e.type==='MessageDelta'||e.type==='ToolCall'||e.type==='Usage'))
        }
        await new Promise((resolve) => window.setTimeout(resolve, answer.activity==='Writing'?36:70))
      }
    } finally {
      this.running = false
    }
  }
}
