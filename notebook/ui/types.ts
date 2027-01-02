export type Page = { file: string; title: string; icon: string | null; children: Page[]; modified?: number }
export type Doc = { file: string; body: string; revision: string; icon: string | null; inlineHeader?: string }
export type Change = { file: string; before: string | null; after: string; reverted?: boolean }
export type Profile = { name: string; accessory: number; instruction?:string|null }
export type Skill = { name: string; prompt: string }
export type SettingsCategory = 'Appearance'|'Editor'|'AI'|'MCP'|'Import'|'Shortcuts'|'Storage'|'Update'|'Legal'
export type Access = 'read'|'ask'|'review'|'allow'
export type Permission = {request:number; title:string}
export type ThinkingControls = {
  levels: [string,string][]
  currentValue: string|null
  source: 'provider'|'manual'
  warning: string|null
  models: [string,string][]
}
export type Settings = Record<
  'motion'|'centered'|'fitTables'|'quietEditor'|'mentions'|'tabCompletion'|'launcher'|'chatTabs'|
  'wrapChatTables'|'suggestions'|'contextMeter'|'showChanges'|'showAgents'|'showFavorites'|
  'sidebarSearch'|'hideOnScroll'|'showEdited'|'compactApproval'|'compareVersions'|'headerNewChat'|'instructionPill',boolean>
export type Chat = {
  id: number
  title: string
  renamed?: boolean
  messages: Msg[]
  model?: string
  agent?: string
  instruction?: string | null
  usage?: { used: number; size: number; model?: string }
  session?: string
  updated: number
  draft: string
}
export type Msg = { role: "user" | "assistant"; text: string; error?: string; activity?: string; startedAt?:number; elapsedMs?:number; stopped?: boolean; compact?: boolean; changes?: Change[] }
export type Hit = { file: string; title: string; icon: string | null; snippet: string }
export type ArchivedPage = { page: Page; path: string; descendants: Page[] }
export type Workspace = {
  archived: ArchivedPage[]
  archivePreview?: { root: Page; at?: number; separate: boolean }
  closeArchivePreview: () => void
  openArchived: (file: string) => Promise<void>
  archive: (files: string[]) => void
  restoreArchived: (file: string, opened?: string) => void
  showArchive: () => void
  settings: Settings
  configure: (key: keyof Settings, enabled:boolean)=>void
  flushWorkspace: () => Promise<void>
  openSettings: (category?: SettingsCategory)=>void
  settingsCategory: SettingsCategory
  guideOpen: boolean
  startGuide: ()=>void
  endGuide: (completed: boolean)=>void
  finishSetup: ()=>void
  manageChats:()=>void
  removeChat:(id:number)=>void
  renameChat:(id:number,title:string)=>void
  fullChat: boolean
  setFullChat: (flag:boolean)=>void
  floatingChat: boolean
  setFloatingChat: (flag:boolean)=>void
  profile: Profile
  profiles: Profile[]
  newAgent: ()=>void
  switchAgent: (profile:Profile)=>void
  removeAgent: ()=>void
  setProfile: (profile:Profile, instruction:string|null)=>void
  personalize: ()=>void
  skills: Skill[]
  editSkills: ()=>void
  saveSkills: (skills:Skill[])=>void
  refresh: ()=>void
  revert: (change:Change)=>Promise<void>
  jumpToEdit:(file:string,phrase?:string)=>void
  loadModels: ()=>void
  modelLoading: boolean
  levels: [string,string][]
  level: string|null
  levelName: string|null
  levelCurrent: string|null
  levelSource: ThinkingControls['source']|null
  levelWarning: string|null
  loadingLevels: boolean
  prepareLevels: ()=>void
  setLevel: (id:string)=>void
  subscribeChat: (fn:()=>void)=>()=>void
  chatVersion: ()=>number
  limits: Record<string,number>
  access: Access
  setAccess: (value:Access)=>void
  permission?: Permission
  decide: (allow:boolean)=>void
  tree: Page[]
  pages: Page[]
  current: Page | null
  doc: Doc | null
  breadcrumbs: Page[]
  tabs: Page[]
  pinnedCount: number
  canReopenTab: boolean
  tabAction: (index: number, action: 'duplicate'|'pin'|'close'|'others'|'left'|'right'|'reopen') => void
  favorites: string[]
  recent: string[]
  activeTab: number
  tabChange?: { kind: 'replace' } | { kind: 'close'; removed: number[] }
  open: (file: string, newTab?: boolean, tabIndex?:number) => void
  closeTab: (index: number) => void
  back: () => void
  forward: () => void
  canBack: boolean
  canForward: boolean
  create: (parent?: string) => void
  movePages: (files: string[], parent: string | null) => Promise<Record<string, string> | undefined>
  lastMove?: Record<string, string>
  rename: (file: string, title?: string) => void
  duplicate: (file: string) => void
  trash: (file: string) => void
  showTrash: () => void
  favorite: (file: string) => void
  setIcon: (icon: string | null) => void
  edit: (body: string) => void
  save: () => Promise<void>
  saveStatus: string
  editorKey: number
  raw: boolean
  toggleRaw: () => void
  upload: (file: File) => Promise<string>
  assetUrl: (url: string) => Promise<string>
  follow: (href: string) => void
  sidebar: boolean
  toggleSidebar: () => void
  backdrop: 'mica' | 'solid' | 'grey'
  setBackdrop: (mode: Workspace['backdrop']) => void
  mica: boolean
  toggleMica: () => void
  ai: boolean
  toggleAI: () => void
  searchOpen: boolean
  showSearch: () => void
  hideSearch: () => void
  search: (q: string) => Promise<Hit[]>
  chats: Chat[]
  chat: Chat
  newChat: () => void
  selectChat: (id: number) => void
  draft: (text: string) => void
  send: (text: string) => void
  stop: () => void
  busyId: number | null
  models: [string, string][]
  setModel: (id: string) => void
  ask: (text: string) => void
  windowAction: (action: "close" | "minimize" | "maximize" | "drag") => void
  notify: (msg: string) => void
}
