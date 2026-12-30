// Real Welcome, Editor, Notebook, Settings and PageGlyph; disposable headless IPC only.
// Run: node qa/importOnboarding.mjs. QA_SERVE_ONLY=1 exposes the local fixture for review (?raw or ?tour).
import assert from 'node:assert/strict'
import {mkdirSync, readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {resolve, sep} from 'node:path'
import {build, createServer} from 'vite'
import {chromium, expect} from '@playwright/test'
import ts from 'typescript'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = resolve(process.env.MEOWTION_QA_OUTPUT || fileURLToPath(new URL('./.output/import-onboarding/', import.meta.url))) + sep
const welcome = readFileSync(new URL('../resources/Welcome.md', import.meta.url), 'utf8')
const preview = 'data:image/webp;base64,' + readFileSync(new URL('../ui/noto3d/emoji_u1f600.webp', import.meta.url)).toString('base64')
const id = '\0virtual:meowtion-import-onboarding-qa.jsx'
const fixture = `
import React, {useSyncExternalStore} from 'react'
import {createRoot} from 'react-dom/client'
import {Notebook} from '/ui/controller.ts'
import Editor from '/ui/Editor.tsx'
import Settings from '/ui/Settings.tsx'
import Guide from '/ui/Guide.tsx'
import {PageGlyph, pageIconKey} from '/ui/PageGlyph.tsx'
import {pageIcons, loadIcons} from '/ui/pageIcons.ts'
import {hasImportLink} from '/ui/editorMarkdown.ts'
import {loadCatalog} from '/ui/emojiCatalog.ts'
import '/ui/Shell.css'
import '/ui/Motion.css'
import '/ui/typography.css'
const book = new Notebook()
window.qa.hasImportLink = hasImportLink
window.qa.catalog = loadCatalog
window.qa.iconCount = Object.keys(pageIcons).length
delete pageIcons[pageIconKey('🦄')]
window.qa.follow = href => book.workspace().follow(href)
window.qa.settings = category => book.workspace().openSettings(category)
window.qa.toggleRaw = () => book.workspace().toggleRaw()
const icons = [['grin','😀',24], ['heart','❤️',24], ['heart-text','❤',24],
  ['keycap','#️⃣',24], ['skin-zwj','👩🏽‍💻',24], ['flag','🇺🇦',24],
  ['private-small','🌟',24], ['private-large','🌟',78], ['custom','assets/QA.webp',24], ['fallback','🦄',24]]
function Fixture() {
  useSyncExternalStore(book.subscribe, book.snapshot)
  const w = book.workspace()
  window.qa.overlay = book.overlay
  return <>
    <aside id="qa-icons" aria-label="Icon fixtures" style={{display:'flex', flexWrap:'wrap', gap:8, padding:12}}>
      {icons.map(([id,icon,size]) => <span key={id} data-icon={id}><PageGlyph icon={icon} size={size}/></span>)}
    </aside>
    <main style={{height:'calc(100dvh - 120px)'}}>{book.ready && <Editor w={w}/>}</main>
    {book.overlay === 'settings' && <Settings w={w} initialCategory={w.settingsCategory} close={() => book.showOverlay(null)}/>}
    {book.guideOpen && <Guide w={w}/>}
  </>
}
await loadIcons()
await book.start()
if (new URLSearchParams(location.search).has('raw')) book.workspace().toggleRaw()
if (new URLSearchParams(location.search).has('tour')) book.workspace().startGuide()
createRoot(document.getElementById('root')).render(<Fixture/> )
`

const fixtureModule = {
  name: 'import-onboarding-qa',
  resolveId(value) {if (value === id) return id},
  load(value) {if (value === id) return ts.transpileModule(fixture, {compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
  }}).outputText},
}
// Match the shipped build's URL index. Unbundled dev mode creates thousands of URL
// modules, which can exhaust Chromium's request-interception queue on reload.
// This is a real Vite build, not a replacement icon loader or mocked component.
const bundle = await build({root, logLevel: 'error', plugins: [fixtureModule], build: {
  write: false, reportCompressedSize: false,
  rollupOptions: {input: id, output: {entryFileNames: 'fixture.js'}},
}})
const outputs = new Map((Array.isArray(bundle) ? bundle : [bundle]).flatMap(result => result.output).map(item =>
  ['/' + item.fileName, {body: item.type === 'chunk' ? item.code : item.source,
    type: item.fileName.endsWith('.js') ? 'text/javascript' : item.fileName.endsWith('.css') ? 'text/css' : item.fileName.endsWith('.webp') ? 'image/webp' : 'application/octet-stream'}]))
const styles = [...outputs.keys()].filter(path => path.endsWith('.css')).map(path => `<link rel="stylesheet" href="${path}">`).join('')
const server = await createServer({root, logLevel: 'error', plugins: [{
  name: 'import-onboarding-fixture-server',
  configureServer(vite) {vite.middlewares.use(async (req, res, next) => {
    const asset = outputs.get(req.url?.split('?')[0])
    if (asset) {res.setHeader('Content-Type', asset.type); res.end(asset.body); return}
    if (req.url?.split('?')[0] !== '/__qa_import_onboarding.html') return next()
    res.setHeader('Content-Type', 'text/html')
    res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}</head><body><div id="root"></div><script>
      localStorage.setItem('nf:onboarding', JSON.stringify('done'));
      localStorage.setItem('nf:view', JSON.stringify({ai:false,sidebar:true}));
      window.qa = {body:${JSON.stringify(welcome)}, preview:${JSON.stringify(preview)}, calls:[], edits:[], copied:[]};
      Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text => {window.qa.copied.push(text)}}});
      window.__TAURI_INTERNALS__ = {invoke:async(command, payload={}) => {
        if (command === 'set_mica') return false;
        if (command !== 'notebook') throw Error('Unexpected native command: ' + command);
        const {op,args={}} = payload;
        window.qa.calls.push({op,args});
        if (op === 'tree') return [{file:'pages/Welcome.md',title:'Welcome to Meowtion',icon:null,children:[]}];
        if (op === 'read') return {file:args.file,body:window.qa.body,revision:'fixture-r1',icon:null};
        if (op === 'models') return {models:[],current:'',limits:{}};
        if (op === 'pageIcons') return {'🌟':window.qa.preview};
        if (op === 'pageIconLarge' || op === 'iconAsset') return window.qa.preview;
        if (op === 'follow') return null;
        if (op === 'write') {window.qa.edits.push(args);return {...args,revision:'fixture-r2'}};
        throw Error('Unexpected fixture operation: ' + op);
      }};
    </script><script type="module" src="/fixture.js"></script></body></html>`)
  })},
}], server: {host: '127.0.0.1', port: 0, open: false}})

await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
if (process.env.QA_SERVE_ONLY === '1') {
  console.log(`LOCAL QA: ${origin}/__qa_import_onboarding.html (add ?raw for source or ?tour for Guide; all IPC is fake)`)
} else {
  let browser
  try {
    mkdirSync(output, {recursive: true})
    browser = await chromium.launch({channel: process.env.QA_BROWSER_CHANNEL ?? 'msedge', headless: true})
    for (const width of [1280, 320]) {
      const context = await browser.newContext({viewport: {width, height: 800}})
      const page = await context.newPage(), errors = [], external = [], decoded = new Set()
      page.on('pageerror', error => {errors.push(error.message); console.error(error.message)})
      page.on('request', request => {
        if (request.resourceType() === 'image' && new URL(request.url()).pathname.endsWith('.webp')) decoded.add(new URL(request.url()).pathname)
      })
      await context.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.origin === origin || !['http:', 'https:'].includes(url.protocol)) return route.continue()
        external.push(url.href)
        return route.abort()
      })
      const settings = page.getByRole('dialog', {name: 'Settings', exact: true})
      for (const raw of [false, true]) {
        await page.goto(`${origin}/__qa_import_onboarding.html${raw ? '?raw' : ''}`, {timeout: 120000})
        const action = page.getByRole('link', {name: 'Import your notes', exact: true})
        try {await expect(action).toHaveCount(1, {timeout: 15000})}
        catch (error) {
          console.error({width, raw, errors, state: await page.evaluate(() => ({calls: window.qa.calls, text: document.body.innerText}))})
          throw error
        }
        await expect(action).toHaveAttribute('href', '#meowtion-settings-import')
        await expect(raw ? page.getByRole('textbox', {name: 'Markdown source', exact: true}) : page.getByRole('textbox', {name: 'Page content', exact: true})).toBeVisible()
        if (!raw) {
          await expect(page.getByRole('textbox', {name: 'Page title', exact: true})).toHaveValue('Welcome to Meowtion')
          await expect(page.locator('.bn-editor')).not.toContainText('Welcome to Meowtion')
          await expect(action).toHaveAttribute('contenteditable', 'false')
          await expect(action).toHaveAttribute('tabindex', '0')
          await page.getByRole('textbox', {name: 'Page content', exact: true}).focus()
          await page.keyboard.press('Tab')
          await expect(action).toBeFocused()
        }
        await action.focus()
        await expect(action).toBeFocused()
        await action.press('Enter')
        try {await expect(settings.getByRole('tab', {name: 'Import', exact: true})).toHaveAttribute('aria-selected', 'true')}
        catch (error) {
          console.error({width, raw, errors, state: await page.evaluate(() => ({overlay: window.qa.overlay, calls: window.qa.calls, text: document.body.innerText, active: document.activeElement?.outerHTML.slice(0, 800)}))})
          await page.screenshot({path: output + `failure-${width}-${raw ? 'source' : 'rich'}.png`})
          throw error
        }
        await expect(settings.getByRole('tab', {name: 'Import', exact: true})).toBeFocused()
        await expect(settings.getByRole('button', {name: 'Choose files', exact: true})).toBeVisible()
        const pick = await settings.getByRole('button', {name: 'Choose files', exact: true}).boundingBox()
        assert.ok(pick && pick.height <= 56, 'Choose files stays on one readable line on narrow screens')
        await expect(page.locator('dialog[open]')).toHaveCount(1)
        const bounds = await settings.evaluate(el => ({width: el.clientWidth, scroll: el.scrollWidth, x: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right}))
        assert.ok(bounds.scroll <= bounds.width + 1 && bounds.x >= 0 && bounds.right <= width + 1, 'Import fits without horizontal overflow')
        assert.equal(await page.evaluate(() => window.qa.calls.filter(call => call.op === 'follow').length), 0, 'The exact route never reaches filesystem link resolution')
        assert.deepEqual(await page.evaluate(() => window.qa.edits), [], 'Following Welcome never rewrites the page')
        await page.screenshot({path: output + `import-${width}-${raw ? 'source' : 'rich'}.png`, animations: 'disabled'})
        await settings.getByRole('button', {name: 'Close settings', exact: true}).click()
        await action.click()
        await expect(settings.getByRole('tab', {name: 'Import', exact: true})).toHaveAttribute('aria-selected', 'true')
        await page.keyboard.press('Escape')
        await expect(settings).toHaveCount(0)
      }

      // Programmatic category changes must also reach a Settings dialog already mounted.
      await page.evaluate(() => window.qa.settings('Appearance'))
      await expect(settings.getByRole('tab', {name: 'Appearance', exact: true})).toHaveAttribute('aria-selected', 'true')
      await page.evaluate(() => window.qa.follow('#meowtion-settings-import'))
      await expect(settings.getByRole('tab', {name: 'Import', exact: true})).toHaveAttribute('aria-selected', 'true')
      await page.keyboard.press('Escape')

      const checks = await page.evaluate(async () => {
        const exact = '[Import your notes](#meowtion-settings-import)'
        const sourceChecks = [exact, '[Import](#meowtion-settings-import/)', '[Import](#meowtion-settings-import?x=1)',
          '![Import](#meowtion-settings-import)', '\x60' + exact + '\x60', '\x60\x60\x60md\n' + exact + '\n\x60\x60\x60']
        const catalog = await window.qa.catalog()
        return {links: sourceChecks.map(window.qa.hasImportLink), iconCount: window.qa.iconCount,
          catalog: ['heart', 'cat', ':rocket:', 'flag-ua'].map(query => catalog.search(query).length)}
      })
      assert.deepEqual(checks.links, [true, false, false, false, false, false])
      assert.ok(checks.iconCount > 3000, 'The vendored Noto catalog is available')
      assert.ok(checks.catalog.every(count => count > 0), 'Emoji catalog names, aliases and search remain compatible')
      await expect.poll(() => page.locator('#qa-icons img').evaluateAll(images => images.every(image => image.complete && image.naturalWidth > 0))).toBe(true)
      const src = id => page.locator(`[data-icon="${id}"] img`).getAttribute('src')
      assert.equal(await src('heart'), await src('heart-text'), 'FE0F and text-presentation lookup share Noto artwork')
      for (const id of ['grin', 'heart', 'keycap', 'skin-zwj', 'flag']) assert.match(await src(id), /\/assets\/emoji_u[\da-f_]+-[\w-]+\.webp$/)
      for (const id of ['private-small', 'private-large', 'custom']) assert.equal(await src(id), preview, 'Private/custom artwork takes precedence')
      await expect(page.locator('[data-icon="fallback"] span.nb-page-glyph')).toHaveText('🦄')
      assert.ok(decoded.size <= 5, `Only displayed Noto images decode, not ${checks.iconCount} URL entries: ${decoded.size}`)
      const calls = await page.evaluate(() => window.qa.calls)
      assert.ok(calls.some(call => call.op === 'iconAsset' && call.args.url === 'assets/QA.webp'))
      assert.ok(calls.some(call => call.op === 'pageIconLarge' && call.args.key === '🌟'))
      await page.evaluate(() => window.qa.toggleRaw())
      await expect(page.getByRole('textbox', {name: 'Page title', exact: true})).toBeVisible()
      await page.screenshot({path: output + `welcome-${width}.png`, animations: 'disabled'})
      assert.deepEqual(external, [])
      assert.deepEqual(errors, [])
      console.log(`PASS: ${width}px rich/source Welcome click + Enter, precise local route, Import layout, mounted Settings update, Noto decoding/normalization, catalog and private/custom/native fallback; no external requests`)
      await context.close()
    }
  } finally {await browser?.close(); await server.close()}
}
