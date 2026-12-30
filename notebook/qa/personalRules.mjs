// Real Personalize dialog, synthetic notebook IPC and a disposable, local-only Edge context.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(root, 'qa/.output/personalRules')
await mkdir(scratch, { recursive: true })
process.env.TMP = process.env.TEMP = scratch
const initialRules = await readFile(join(root,'resources/AGENTS.md'),'utf8')
const fixture = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div>
<script type="module">
  import { createElement as el, useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import '/ui/Shell.css'
  import '/ui/Motion.css'
  import '/ui/typography.css'
  import Personalize from '/ui/Personalize.tsx'
  const w = {
    profile: { name: 'Meowtion AI', accessory: 2 }, profiles: [], chat: {}, settings: {motion: false},
    pages: [{ file: 'pages/Journal.md', title: 'Journal' }], save: async () => {}, refresh: async () => {},
    async setProfile(profile, instruction) {
      window.qa.profiles.push({profile, instruction})
      w.profile = profile
      w.chat.instruction = instruction
    },
  }
  function Fixture() {
    const [open, setOpen] = useState(true)
    return open ? el(Personalize, {w, close: () => setOpen(false)}) : el('button', {onClick: () => setOpen(true)}, 'Reopen')
  }
  createRoot(document.getElementById('root')).render(el(Fixture))
</script></body></html>`

const server = await createServer({
  root, configFile: false, envFile: false, publicDir: false, cacheDir: join(scratch, 'vite'), logLevel: 'error', esbuild: {jsx: 'automatic'},
  server: {host: '127.0.0.1', port: 0, open: false, watch: null, hmr: false},
  optimizeDeps: {noDiscovery: true, include: [
    'react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client',
    'react-markdown', '@phosphor-icons/react', '@tauri-apps/api/core',
  ]},
  plugins: [{
    name: 'personal-rules-qa',
    // Synthetic pages have no emoji. Avoid eagerly serving the entire local emoji catalog.
    load(id) {
      if (id.endsWith('/ui/pageIcons.ts')) return 'export const pageIcons = {}, personalIcons = new Map(), largeIcon = async () => undefined, offered = () => false'
    },
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url !== '/personalRules.html') return next()
        res.setHeader('Content-Type', 'text/html')
        res.end(await vite.transformIndexHtml(req.url, fixture))
      })
    },
  }],
})

function mockNotebook(rules) {
  const qa = window.qa = {global: {body: '', rules, revision: 'r1'}, saves: [], profiles: [], pages: []}
  window.__TAURI_INTERNALS__ = {invoke: async (command, {op, args}) => {
    if (command !== 'notebook') throw Error('Unexpected IPC')
    switch (op) {
      case 'instructions':
        if (qa.failRead) { qa.failRead = false; throw Error('Try loading again') }
        return {...qa.global}
      case 'saveInstructions':
        if (args.revision !== qa.global.revision) throw Error('File changed')
        qa.saves.push(args)
        qa.global = {...args, revision: 'r' + (qa.saves.length + 1)}
        return null
      case 'read': return {file: args.file, icon: null, body: 'Journal style', revision: 'p1'}
      case 'write': qa.pages.push(args); return {...args, revision: 'p2'}
      default: throw Error('Unexpected operation ' + op)
    }
  }}
}

async function checkLayout(page) {
  const issues = await page.evaluate(() => {
    const dialog = document.querySelector('.nf-personalize')
    const problems = []
    for (const node of [dialog, ...dialog.querySelectorAll('fieldset,.np-content,.np-panel,.np-row,textarea,.np-reference,button,.np-warning[open]')]) {
      if (node.scrollWidth > node.clientWidth + 1) problems.push(`${node.className || node.tagName} is too wide: ${node.scrollWidth}/${node.clientWidth}`)
      if (node.scrollHeight > node.clientHeight + 1 && !['auto','scroll'].includes(getComputedStyle(node).overflowY)) problems.push(`${node.className || node.tagName} clips vertically: ${node.scrollHeight}/${node.clientHeight}`)
    }
    const done = dialog.querySelector('.np-done').getBoundingClientRect()
    const content = dialog.querySelector('.np-content').getBoundingClientRect()
    if (done.bottom > innerHeight || done.top < content.bottom) problems.push('Done is obscured')
    return problems
  })
  assert.deepEqual(issues, [])
}

async function exercise(page, size) {
  const button = name => page.getByRole('button', {name, exact: true})
  const dialog = page.getByRole('dialog', {name: 'Personalize AI'})
  const global = button('Global')
  const personal = page.getByRole('textbox', {name: 'Global instructions'})
  const rules = page.getByRole('textbox', {name: 'Meowtion Default Rules'})
  const preview = page.getByRole('region', {name: 'Meowtion Default Rules'})
  const warning = page.getByRole('alertdialog', {name: 'Edit Meowtion Rules?'})
  const edit = button('Edit instructions').first()
  const editRules = button('Edit Meowtion Rules')
  const toggleRules = button('Meowtion Default Rules')
  const screenshot = name => size && page.screenshot({path: join(scratch, `personalize-${size}-${name}.png`), animations: 'disabled'})
  const saves = () => page.evaluate(() => window.qa.saves)

  await expect(global).toHaveAttribute('aria-expanded', 'false')
  await global.click()
  await expect(personal).toHaveValue('')
  await expect(personal).toHaveAttribute('placeholder', 'Add instructions on top of the global prompt')
  await expect(dialog).not.toContainText('Global · All chats')
  await expect(dialog).not.toContainText('Actions & sources')
  await expect(toggleRules).toHaveAttribute('aria-expanded', 'true')
  await expect(rules).toHaveCount(0)
  await expect(preview.getByRole('heading')).toHaveText(initialRules.split('\n').filter(line=>line.startsWith('#')).map(line=>line.replace(/^#+ /,'')))
  await expect(preview.getByRole('listitem')).toHaveCount(24)
  await expect(preview.locator('code').first()).toHaveText('<meowtion-context>')
  await expect(preview.getByRole('listitem').last()).toContainText('unless the user configured the MCP for this.')
  assert.equal(await preview.evaluate(el => getComputedStyle(el).userSelect), 'text')
  await page.evaluate(() => document.fonts.ready)
  await checkLayout(page)
  const [top, lower] = await Promise.all([edit.boundingBox(), editRules.boundingBox()])
  assert.ok(Math.abs(top.x + top.width - lower.x - lower.width) <= 1, 'aligned edit buttons')
  await screenshot('expanded')
  const boxes=()=>dialog.evaluate(el=>{
    const content=el.querySelector('.np-content')
    const rect=node=>{const {x,y,width,height}=node.getBoundingClientRect();return {x,y,width,height}}
    return [content.scrollTop,...[el,...el.querySelectorAll('.np-global > textarea,.np-rules > :is(textarea,.np-reference),.np-row,.np-done')].map(rect)]
  })
  const bounds=await dialog.boundingBox(),layout=await boxes()
  assert.ok(bounds.height<=760 && bounds.height<page.viewportSize().height)
  assert.ok(await preview.evaluate(el=>el.clientHeight<=360 && el.scrollHeight>el.clientHeight*2 && el.scrollTop===0))
  if(page.viewportSize().width>=375){
    await expect(personal).toBeInViewport({ratio:0.99})
    await expect(button('Add instructions')).toBeInViewport({ratio:0.99})
    await expect(preview).toBeInViewport({ratio:0.99})
  }
  await expect(preview.getByRole('listitem').last()).not.toBeInViewport()
  await preview.evaluate(el=>el.scrollTop=el.scrollHeight)
  if(page.viewportSize().width<375) await preview.scrollIntoViewIfNeeded()
  await expect(preview.getByRole('listitem').last()).toBeInViewport()
  if(page.viewportSize().width>=375)assert.deepEqual(await boxes(),layout)
  await screenshot('scrolled')
  await preview.evaluate(el=>el.scrollTop=0)
  await personal.fill('Make answers concise.\nKeep the original language of quotes.\n'.repeat(20))
  await personal.evaluate(el=>el.scrollTop=el.scrollHeight/2)
  assert.ok(await personal.evaluate(el=>el.scrollTop>0 && el.clientHeight<=134))
  const personalTop=await personal.evaluate(el=>el.scrollTop)
  if(page.viewportSize().width>=375){
    await preview.hover();await page.mouse.wheel(0,180)
    await expect.poll(()=>preview.evaluate(el=>el.scrollTop)).toBeGreaterThan(0)
    assert.equal(await personal.evaluate(el=>el.scrollTop),personalTop)
    assert.deepEqual(await boxes(),layout)
    await screenshot('independent')
  }
  await personal.fill('');await preview.evaluate(el=>el.scrollTop=0)

  await editRules.click()
  await expect(warning).toHaveAccessibleDescription('This action may have a negative impact on the Meowtion user experience.')
  await expect(button('Cancel')).toBeFocused()
  await checkLayout(page)
  await screenshot('warning')
  await page.keyboard.press('Shift+Tab')
  await expect(button('Edit anyway')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(button('Cancel')).toBeFocused()
  await button('Cancel').click()
  await expect(editRules).toBeFocused()
  await editRules.press('Enter')
  await expect(button('Cancel')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(warning).toBeHidden()
  await expect(editRules).toBeFocused()
  await expect(rules).toHaveCount(0)
  await toggleRules.click()
  await expect(preview).toBeHidden()
  await expect(personal).toBeVisible()
  await toggleRules.click()
  await expect(preview).toBeVisible()
  await edit.click()
  await expect(personal).toBeFocused()
  await personal.fill('Draft only')
  await editRules.click()
  await button('Edit anyway').click()
  await expect(rules).toBeFocused()
  assert.ok(await rules.evaluate(el=>el.scrollHeight>el.clientHeight*2 && el.clientHeight<=360))
  const editLayout=await boxes()
  await rules.press('Control+End')
  await expect.poll(()=>rules.evaluate(el=>el.scrollTop)).toBeGreaterThan(0)
  assert.deepEqual(await boxes(),editLayout)
  await screenshot('editor')
  await rules.fill('Discard this draft too')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  assert.deepEqual(await saves(), [])
  assert.deepEqual(await page.evaluate(() => window.qa.profiles), [])

  await button('Reopen').click()
  await edit.click()
  await expect(personal).toBeFocused()
  await expect(personal).toHaveValue('')
  await personal.fill('Answer in short paragraphs.')
  await editRules.click()
  await button('Edit anyway').click()
  await expect(rules).toBeFocused()
  await button('Done').click()
  assert.deepEqual(await saves(), [{body: 'Answer in short paragraphs.', rules: initialRules, revision: 'r1'}])

  await button('Reopen').click()
  await global.press('Enter')
  await expect(preview).toBeVisible()
  await expect(global).toBeFocused()
  await global.press('Enter')
  await expect(personal).toBeHidden()
  await expect(preview).toBeHidden()
  await edit.press('Enter')
  await expect(personal).toBeFocused()
  await expect(personal).toHaveValue('Answer in short paragraphs.')
  await personal.fill('Use bullet points.')
  await toggleRules.click()
  await editRules.click()
  await button('Edit anyway').press('Enter')
  await expect(rules).toBeFocused()
  await expect(rules).toHaveValue(initialRules.replaceAll('\r\n', '\n'))
  const changed = '# Updated rules\n\n- Keep `a_b*c` intact.\n\n'
  await rules.fill(changed)
  await toggleRules.click()
  await toggleRules.click()
  await expect(rules).toHaveValue(changed)
  await button('Done').click()
  assert.deepEqual((await saves())[1], {body: 'Use bullet points.', rules: changed, revision: 'r2'})

  await button('Reopen').click()
  await page.evaluate(() => { window.qa.failRead = true })
  await global.click()
  await button('Retry').click()
  await expect(personal).toHaveValue('Use bullet points.')
  await expect(preview.locator('code')).toHaveText('a_b*c')
  await expect(rules).toHaveCount(0)
  await editRules.click()
  await button('Edit anyway').click()
  await rules.fill('Local change')
  await page.evaluate(() => { window.qa.global = {revision: 'external', body: '', rules: 'Other edit'} })
  await button('Done').click()
  await expect(page.getByRole('alert')).toContainText('File changed')
  await expect(rules).toHaveValue('Local change')
  await button('Discard draft and reload').click()
  await expect(preview).toHaveText('Other edit')
  await expect(rules).toHaveCount(0)
  const longRules = '## Details\n\n- `' + 'abc'.repeat(100) + '`\n' + '- A detailed note.\n'.repeat(120)
  await editRules.click()
  await button('Edit anyway').click()
  await rules.fill(longRules)
  await checkLayout(page)
  await button('Done').click()
  assert.deepEqual((await saves())[2], {body: '', rules: longRules, revision: 'external'})

  await button('Reopen').click()
  await global.click()
  await expect(preview.getByRole('listitem')).toHaveCount(121)
  await expect(editRules).toBeInViewport()
  await checkLayout(page)
  await personal.fill('A long personal note.\n'.repeat(100))
  await checkLayout(page)
  await editRules.click()
  await button('Edit anyway').click()
  await expect(rules).toBeFocused()
  await expect(editRules).toBeInViewport()
  await checkLayout(page)
  await button('Close').click()
  assert.equal((await saves()).length, 3)

  await button('Reopen').click()
  await button('Add instructions').click()
  const picker = page.getByRole('combobox', {name: 'Search pages'})
  await picker.fill('Journal')
  await picker.press('Enter')
  await button('Edit instructions').last().click()
  const pageField = page.getByRole('textbox', {name: 'Page instructions'})
  await expect(pageField).toHaveValue('Journal style')
  await pageField.fill('Page-specific preference')
  await checkLayout(page)
  await button('Done').click()
  await expect(dialog).toBeHidden()
  assert.equal((await saves()).length, 3)
  assert.deepEqual(await page.evaluate(() => window.qa.pages), [{file: 'pages/Journal.md', body: 'Page-specific preference', revision: 'p1', icon: null}])
  assert.equal(await page.evaluate(() => window.qa.profiles.at(-1).instruction), 'pages/Journal.md')
}

let browser
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await chromium.launch({channel: process.env.QA_BROWSER_CHANNEL ?? 'msedge', headless: true, ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-background-networking']})
  for (const [size, width, height] of [['desktop', 1280, 900], ['laptop', 1366, 768], ['narrow', 375, 844], [null, 320, 568]]) {
    const context = await browser.newContext({viewport: {width, height}, reducedMotion: 'reduce', serviceWorkers: 'block'})
    const errors = []
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin) return route.continue()
      errors.push(`Unexpected request: ${url.origin}`)
      return route.abort()
    })
    await context.addInitScript(mockNotebook, initialRules)
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin + '/personalRules.html', {timeout: 45000})
    assert.deepEqual(errors, [])
    await exercise(page, size)
    assert.deepEqual(errors, [])
    console.log(`PASS ${width}px: independently scrolling instructions and rules preview/editor, warning, draft safety, save, retry, page picker and layout`)
    await context.close()
  }
} finally {
  await browser?.close()
  await server.close()
}
