// Exercise the real controller with deterministic IPC delays and disposable data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const compiled = new Map()
function load(name, imports = {}, globals = {}) {
  if (!compiled.has(name)) {
    const source = readFileSync(new URL(`../ui/${name}.ts`, import.meta.url), 'utf8')
    compiled.set(name, ts.transpileModule(source, {compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    }}).outputText)
  }
  const exports = {}
  vm.runInNewContext(compiled.get(name), {exports, ...globals, require(id) {
    assert.ok(id in imports, `Unexpected import: ${id}`)
    return imports[id]
  }}, {filename: `${name}.ts`})
  return exports
}

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return {promise, resolve, reject}
}

const file = 'pages/A.md'
const first = {file, body: 'initial', revision: 'r1', icon: null}
function fixture(extra = {}, initial = {}) {
  const storage = {onboarding: 'done', ...initial}
  const writes = [], calls = [], clipboard = [], opened = [], timers = new Map()
  let timer = 0
  const bridge = {
    readSetting: (key, fallback) => storage[key] ?? fallback,
    persist: (key, value) => { storage[key] = structuredClone(value) },
    rpc: async (op, args = {}) => {
      calls.push(op)
      if (op === 'write') writes.push(args)
      if (extra[op]) return extra[op](args)
      if (op === 'tree') return [{file, title: 'A', children: []}]
      if (op === 'models') return {models: [['local/test','Test']], current: 'local/test', limits: {}}
      if (op === 'read') return {...first, file: args.file}
      if (op === 'write') return {...args, revision: `saved-${writes.length}`}
      throw Error(`Unexpected IPC: ${op}`)
    },
  }
  const globals = {
    innerWidth: 950, document: {documentElement: {dataset: {}, classList: {toggle() {}}}},
    window: {innerWidth: 950, setTimeout(fn, delay) { timers.set(++timer, {fn, delay}); return timer }},
    clearTimeout: id => timers.delete(id), requestAnimationFrame: () => {},
    navigator: {clipboard: {writeText: async text => {clipboard.push(text)}}},
  }
  const agent = load('agent', {'./bridge': bridge, './Mentions': {plainMentions: text => text},'@tauri-apps/api/core':{invoke:async()=>{}}}, globals)
  const {Notebook} = load('controller', {
    './agent': agent, './bridge': bridge, './tableWidths': {moveTableWidths() {}},
    './appLinks': load('appLinks'),
    '@tauri-apps/api/core': {invoke: async (op,args) => {if(op==='open_target'){opened.push(structuredClone(args));return}return false}},
  }, globals)
  return {book: new Notebook(), storage, calls, writes, timers, bridge, clipboard, opened}
}

test('failed startup retains the retry action and a successful retry clears the error', async () => {
  let fail = true
  const {book, timers} = fixture({tree: () => { if (fail) throw Error('tree unavailable'); return [] }})
  await book.start()
  for (const {fn, delay} of [...timers.values()]) if (delay === 5000) fn()
  assert.match(book.message, /tree unavailable/)
  fail = false
  await book.start()
  assert.equal(book.ready, true)
  assert.equal(book.message, '')
})

test('/mcp opens its settings without saving or sending a model request', async () => {
  const {book, calls} = fixture({models: () => ({models: [], current: '', limits: {}})})
  await book.start()
  book.workspace().draft(' /MCP  ')
  const before = calls.length
  book.workspace().send(' /MCP  ')
  assert.equal(book.overlay, 'settings')
  assert.equal(book.workspace().settingsCategory, 'MCP')
  assert.equal(book.workspace().chat.draft, '')
  assert.equal(calls.length, before)
})

test('standard editor/sidebar features override old disabled preferences and cannot be disabled', async () => {
  const keys=['centered','fitTables','showEdited','mentions','tabCompletion','sidebarSearch','chatTabs','showAgents','showFavorites']
  const {book}=fixture({}, {settings:Object.fromEntries(keys.map(key=>[key,false]))})
  await book.start()
  for(const key of keys){
    assert.equal(book.workspace().settings[key],true,key)
    book.workspace().configure(key,false)
    assert.equal(book.workspace().settings[key],true,key)
  }
  book.workspace().configure('motion',false)
  assert.equal(book.workspace().settings.motion,false,'unrelated switches remain configurable')
})

test('storage flush waits for queued writes and propagates save failures before restart', async () => {
  const write=deferred()
  const {book,writes}=fixture({write:()=>write.promise})
  await book.start()
  book.workspace().edit('unsaved before relocation')
  let finished=false
  const flush=book.workspace().flushWorkspace().then(()=>{finished=true})
  await new Promise(done=>setImmediate(done))
  assert.equal(writes.length,1)
  assert.equal(finished,false)
  write.reject(Error('storage unavailable'))
  await assert.rejects(flush,/storage unavailable/)
})

test('storage flush refuses relocation when chat history cannot be persisted', async () => {
  const {book,bridge}=fixture()
  await book.start()
  const persist=bridge.persist
  bridge.persist=(key,value)=>{if(key==='history')throw Error('quota full');persist(key,value)}
  await assert.rejects(book.workspace().flushWorkspace(),/Chat history could not be saved/)
})

test('/mcp is available while model discovery is pending', async () => {
  const models = deferred()
  const {book, calls} = fixture({models: () => models.promise})
  await book.start()
  assert.equal(book.workspace().modelLoading, true)
  const before = calls.length
  book.workspace().send('/mcp')
  assert.equal(book.workspace().settingsCategory, 'MCP')
  assert.equal(calls.length, before)
  models.resolve({models: [], current: '', limits: {}})
})

test('opening MCP settings programmatically retains an unrelated draft', async () => {
  const {book} = fixture()
  await book.start()
  book.workspace().draft('keep these thoughts')
  book.workspace().send('/mcp')
  assert.equal(book.workspace().settingsCategory, 'MCP')
  assert.equal(book.workspace().chat.draft, 'keep these thoughts')
})

test('the exact Welcome import route opens Import locally without saving or model requests', async () => {
  const {book, calls, writes} = fixture()
  await book.start()
  book.workspace().edit('keep this unsaved note')
  book.workspace().draft('keep this draft')
  const before = calls.length
  book.workspace().follow('#meowtion-settings-import')
  assert.equal(book.overlay, 'settings')
  assert.equal(book.workspace().settingsCategory, 'Import')
  assert.equal(book.workspace().doc.body, 'keep this unsaved note')
  assert.equal(book.workspace().chat.draft, 'keep this draft')
  assert.equal(calls.length, before)
  assert.equal(writes.length, 0)
})

test('Welcome import routing is exact; near matches and other page links keep their existing resolution', async () => {
  const resolved = []
  const {book} = fixture({follow: args => {resolved.push(args.href); return null}})
  await book.start()
  const links = [
    '#meowtion-settings-import/', '#meowtion-settings-import?file=other',
    '#meowtion-settings-import#other', '#Meowtion-settings-import',
    ' #meowtion-settings-import', '#meowtion-settings-import ',
    'meowtion://settings/import', '#notionify-settings-import', 'Other.md',
  ]
  for (const href of links) {
    await book.workspace().follow(href)
    assert.equal(book.overlay, null, href)
  }
  assert.deepEqual(resolved, links)
})

test('an external URL containing the import fragment opens in the browser without triggering Import', async () => {
  const {book, clipboard, calls, opened} = fixture()
  await book.start()
  const before = calls.length
  const href = 'https://example.invalid/#meowtion-settings-import'
  await book.workspace().follow(href)
  assert.deepEqual(clipboard, [])
  assert.deepEqual(opened,[{target:href}])
  assert.equal(book.overlay, null)
  assert.equal(calls.length, before)
})

test('an explicit import route safely exits the first-run guide, persists dismissal and can be replayed', async () => {
  const {book, storage, calls} = fixture({}, {onboarding: 'pending'})
  await book.start()
  assert.equal(book.guideOpen, true)
  const before = calls.length
  book.workspace().follow('#meowtion-settings-import')
  assert.equal(book.guideOpen, false)
  assert.equal(storage.onboarding, 'done')
  assert.equal(book.overlay, 'settings')
  assert.equal(book.workspace().settingsCategory, 'Import')
  assert.equal(calls.length, before)
  book.workspace().startGuide()
  assert.equal(book.guideOpen, true)
  assert.equal(book.overlay, null)
  book.workspace().endGuide(false)
  assert.equal(book.guideOpen, false)
  assert.equal(storage.onboarding, 'done')
})

test('one unreadable document leaves the notebook usable', async () => {
  const {book} = fixture({read: () => { throw Error('unreadable document') }})
  await book.start()
  assert.equal(book.ready, true)
  assert.equal(book.workspace().doc, null)
  assert.equal(book.workspace().pages.length, 1)
  assert.match(book.message, /unreadable/)
})

test('an unmounted editor cannot change the next page', async () => {
  const {book, writes} = fixture()
  await book.start()
  const previous = book.workspace()
  previous.open('pages/B.md')
  await book.queue
  previous.edit('delayed change from A')
  await book.workspace().save()
  assert.equal(book.workspace().doc.file, 'pages/B.md')
  assert.equal(book.workspace().doc.body, 'initial')
  assert.equal(writes.length, 0)
})

test('unavailable preference storage does not block startup or motion changes', async () => {
  const {book, bridge} = fixture({}, {onboarding: null})
  bridge.persist = () => {throw Error('storage full')}
  await book.start()
  assert.equal(book.ready, true)
  book.workspace().configure('motion', false)
  assert.equal(book.workspace().settings.motion, false)
})

test('an older refresh cannot roll back an edit that has already finished saving', async () => {
  const read = deferred(), started = deferred()
  let reads = 0
  const {book} = fixture({read: () => {
    if (!reads++) return first
    started.resolve()
    return read.promise
  }})
  await book.start()
  const pending = book.refresh()
  await started.promise
  book.workspace().edit('latest')
  await book.workspace().save()
  read.resolve(first)
  await pending
  assert.equal(book.workspace().doc.body, 'latest')
  assert.equal(book.workspace().doc.revision, 'saved-1')
})

test('blur and debounce wait for an icon revision and write the text only once', async () => {
  const icon = deferred(), started = deferred()
  const {book, writes} = fixture({icon: () => { started.resolve(); return icon.promise }})
  await book.start()
  const updating = book.workspace().setIcon('🌱')
  await started.promise
  book.workspace().edit('new text')
  const blur = book.workspace().save(), debounce = book.workspace().save()
  icon.resolve({...first, icon: '🌱', revision: 'r2'})
  await Promise.all([updating, blur, debounce])
  assert.equal(writes.length, 1)
  assert.equal(writes[0].revision, 'r2')
  assert.equal(writes[0].body, 'new text')
})

test('simultaneous saves after a move use the new page ID exactly once', async () => {
  const move = deferred(), started = deferred()
  let current = file
  const {book, writes} = fixture({tree: () => [{file:current,title:'A',children:[]}],
    moveBatch: () => { started.resolve(); return move.promise }})
  await book.start()
  const action = book.workspace().movePages([file], 'pages/Box.md')
  await started.promise
  book.workspace().edit('typing')
  const blur = book.workspace().save(), debounce = book.workspace().save()
  current = 'pages/Box/A.md'
  move.resolve({[file]: current})
  await Promise.all([action, blur, debounce])
  assert.equal(writes.length, 1)
  assert.equal(writes[0].file, current)
})

for (const choice of ['copy', 'reload']) test(`conflict ${choice} preserves typing after confirmation`, async () => {
  const started = deferred(), operation = deferred()
  let reads = 0
  const copy = 'pages/Recovered A.md'
  const {book} = fixture({
    create: () => copy,
    read: args => {
      if (!reads++ || args.file === copy) return {...first, file: args.file}
      started.resolve()
      return operation.promise
    },
    write: args => {
      if (args.file === file) throw Error('conflict')
      started.resolve()
      return operation.promise
    },
  })
  await book.start()
  book.workspace().edit('unsaved')
  await assert.rejects(book.workspace().save(), /conflict/)
  book.confirm(choice)
  await started.promise
  book.workspace().edit('newer typing')
  operation.resolve({...first, file: choice === 'copy' ? copy : file})
  await book.queue
  assert.equal(book.workspace().doc.body, 'newer typing')
  assert.equal(book.workspace().doc.file, file)
  assert.equal(book.dirty, true)
})

test('switching chats during a save cannot send a message into the new chat', async () => {
  const save = deferred(), started = deferred()
  const {book, calls} = fixture({write: () => {started.resolve(); return save.promise}})
  await book.start()
  const w = book.workspace()
  w.edit('new text')
  w.draft('message')
  const sending = w.send('message')
  await started.promise
  w.newChat()
  save.resolve({...first, revision: 'r2'})
  await sending
  assert.notEqual(book.workspace().chat.id, w.chat.id)
  assert.equal(w.chat.draft, 'message')
  assert.ok(!calls.includes('levels') && !calls.includes('ask'))
})

test('moving toward root allows opening a linked attachment from its old depth', async () => {
  const urls = []
  const {book,opened} = fixture({asset: args => urls.push(args.url)},
    {view:{current:file, tabs:[file], redirects:{'pages/Box/A.md':file}}})
  await book.start()
  await book.workspace().follow('../../assets/doc.pdf')
  await book.workspace().assetUrl('../../assets/test.png')
  assert.deepEqual(opened,[{page:file,target:'assets/doc.pdf'}])
  assert.deepEqual(urls, ['assets/test.png'])
})

test('the page title parser keeps prose between horizontal rules visible', () => {
  const {splitPage} = load('editorMarkdown', {'@blocknote/core': {}, './appLinks': load('appLinks'), unified: {unified: () => ({use(){return this}})}, 'remark-parse': {}, 'remark-gfm': {}})
  const text = '---\nVisible text\n---\n# More\n'
  const page = splitPage(text, 'Page')
  assert.equal(page.body, text)
  assert.equal(page.join(page.title, page.body), text)
  const original = '\ufeff---\r\ntags:\r\n  - sample\r\n---\r\n# Title\r\nText'
  const meta = splitPage(original, 'Page')
  assert.equal(meta.title, 'Title')
  assert.equal(meta.join(meta.title, meta.body), original)
})

test('CSV preserves inch marks, multiline values and a final quoted empty record', () => {
  const {csv, safeUrl} = load('importText')
  const rows = csv('size,label\r\n12",small\r\n"a,b","two\nlines"\r\n""')
  assert.deepEqual(structuredClone(rows), [['size','label'],['12"','small'],['a,b','two\nlines'],['']])
  assert.equal(safeUrl('A\u00a0B (1).md'), 'A%C2%A0B%20%281%29.md')
})
