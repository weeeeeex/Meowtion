// Real React components in an isolated headless browser; native IPC is a fixture.
// No installed app, personal profile, MCP process, provider or system clipboard is used.
// Run: node qa/tutorial.mjs (uses installed Edge; QA_BROWSER_CHANNEL can override).
import assert from 'node:assert/strict'
import {mkdirSync, readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {resolve, sep} from 'node:path'
import {createServer} from 'vite'
import {chromium, expect} from '@playwright/test'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = resolve(process.env.MEOWTION_QA_OUTPUT || fileURLToPath(new URL('./.output/import-onboarding/', import.meta.url))) + sep
const moduleId = '\0virtual:meowtion-tutorial-qa'
const guide = JSON.parse(readFileSync(new URL('../../docs/mcp-setup.json', import.meta.url), 'utf8'))
const fixture = `
import React, {useState, useSyncExternalStore} from 'react'
import {createRoot} from 'react-dom/client'
import Guide from '/ui/Guide.tsx'
import Chat from '/ui/Chat.tsx'
import {useTooltips} from '/ui/tooltips.ts'
import '/ui/Shell.css'
import '/ui/Motion.css'
import '/ui/typography.css'
import '/ui/modals.css'

// Match Notebook's stable synchronous action and App's external-store updates.
// Queued useState toggles can see the same stale sidebar on successive frame
// measurements; the real store publishes each action synchronously.
const sidebarStore = {value: true, listeners: new Set()}
const subscribeSidebar = listener => {sidebarStore.listeners.add(listener);return () => sidebarStore.listeners.delete(listener)}
const sidebarSnapshot = () => sidebarStore.value
const toggleSidebar = () => {
  sidebarStore.value = !sidebarStore.value
  sidebarStore.listeners.forEach(listener => listener())
}

function Fixture() {
  useTooltips()
  const [tour, setTour] = useState(true)
  const sidebar = useSyncExternalStore(subscribeSidebar, sidebarSnapshot)
  const [access, setAccess] = useState('ask')
  const [draft, setDraft] = useState('')
  window.qa.sidebar = sidebar
  const w = {
    settings: {motion: true, mentions: false},
    busyId: null, sidebar, toggleSidebar,
    endGuide: completed => { window.qa.completed = completed; setTour(false) },
    refresh: () => {}, notify: text => window.qa.notices.push(text),
    access, setAccess, subscribeChat: () => () => {}, chatVersion: () => 0,
    chat: {id: 1, title: '', messages: [], draft, updated: 0},
    draft: setDraft, chats: [], pages: [], skills: [], profiles: [],
    profile: {name: 'Meowtion AI', accessory: 0},
    models: [], limits: {}, levels: [], modelLoading: false, loadingLevels: false,
    fullChat: false, floatingChat: false, current: null,
  }
  return React.createElement(React.Fragment, null,
    React.createElement('main', {className: 'shell'},
      React.createElement('div', {style: {height: '100%', width: 'min(400px, 100%)', flex: 'none'}}, React.createElement(Chat, {w}))),
    tour && React.createElement(Guide, {w}))
}
createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode, null, React.createElement(Fixture)))
`

const server = await createServer({
  root,
  logLevel: 'error',
  plugins: [{
    name: 'tutorial-qa-fixture',
    resolveId(id) { if (id === moduleId) return id },
    load(id) { if (id === moduleId) return fixture },
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url?.split('?')[0] !== '/__qa_tutorial.html') return next()
        const html = await vite.transformIndexHtml('/__qa_tutorial.html', `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:meowtion-tutorial-qa"></script></body></html>`)
        res.setHeader('Content-Type', 'text/html')
        res.end(html)
      })
    },
  }],
  server: {host: '127.0.0.1', port: 0, open: false},
})
let browser
let diagnosticPage
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await chromium.launch({channel: process.env.QA_BROWSER_CHANNEL ?? 'msedge', headless: true})
  for (const width of [1280, 320]) {
    const context = await browser.newContext({viewport: {width, height: 800}})
    const page = await context.newPage()
    diagnosticPage = page
    const errors = [], external = []
    page.on('pageerror', error => { errors.push(error.message); console.error(`Browser error: ${error.message}`) })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin || !['http:', 'https:'].includes(url.protocol)) return route.continue()
      external.push(url.origin)
      return route.abort()
    })
    await page.addInitScript(({guide}) => {
      window.qa = {calls: [], servers: [], notices: [], clipboard: []}
      Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => { window.qa.clipboard.push(text) }}})
      window.__TAURI_INTERNALS__ = {invoke: async (command, {op, args}) => {
        if (command !== 'notebook') throw Error(`Unexpected command ${command}`)
        window.qa.calls.push(op)
        if (op === 'mcpServers') return window.qa.servers
        if (op === 'mcpGuide') return {configUrl: 'file:///qa/opencode.json', json: JSON.stringify(guide)}
        if (op === 'saveMcp') {
          window.qa.servers.push({id: 'qa-only', name: args.name, type: args.type, enabled: false, source: 'meowtion'})
          return window.qa.servers
        }
        throw Error(`Unexpected operation ${op}`)
      }}
    }, {guide})

    const open = async () => {
      await page.goto(`${origin}/__qa_tutorial.html`, {timeout: 120000})
      // The unbundled local module graph includes thousands of URL modules.
      // Finish loading the fixture before the unchanged 5s behavior assertions.
      await page.locator('#root > .shell').waitFor({state: 'attached', timeout: 120000})
    }
    const tour = page.locator('.nf-guide[open]')
    const step = async title => {
      await expect(tour.getByRole('heading', {name: title, exact: true})).toBeVisible()
    }
    const nextStep = async () => {
      await expect(tour.locator('.nf-guide-card')).toBeVisible()
      const before = Number(await tour.getAttribute('data-step'))
      const total = await tour.locator('.nf-guide-dots i').count()
      assert.ok(before > 0 && total >= before, 'Tour exposes its current step and total')
      await tour.locator('.nf-guide-next').click()
      if (before === total) await expect(tour).toHaveCount(0)
      else {
        await expect(tour).toHaveAttribute('data-step', String(before + 1))
        await expect(tour.locator('.nf-guide-card')).toBeVisible()
      }
    }
    const advanceToMcp = async () => {
      await expect(tour.locator('.nf-guide-card')).toBeVisible()
      for (let i = 0; i < 20; i++) {
        if (await tour.getByRole('heading', {name: 'Connect your tools', exact: true}).count()) return step('Connect your tools')
        await nextStep()
      }
      assert.fail('MCP step was not found')
    }
    const onScreen = async locator => {
      const rect = await locator.boundingBox()
      assert.ok(rect && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width + 1 && rect.y + rect.height <= 801, `Card remains on screen: ${JSON.stringify(rect)}`)
    }

    await open()
    await step('Your notes, in your own space')
    assert.equal(await page.evaluate(() => window.qa.sidebar), width >= 920, 'Welcome sets the responsive sidebar before becoming visible')
    await nextStep()
    await step('Bring your notes along')
    await expect(tour).toContainText('Settings → Import')
    await expect(tour).toContainText('Notion ZIP exports, Markdown, HTML or CSV files, browser bookmarks and .url shortcuts')
    await expect(tour).toContainText('existing pages stay unchanged')
    await onScreen(tour.locator('.nf-guide-card'))
    mkdirSync(output, {recursive: true})
    await page.screenshot({path: output + `guide-import-${width}.png`, animations: 'disabled'})
    const importAction = tour.getByRole('button', {name: 'Import your notes', exact: true})
    await importAction.focus()
    await importAction.press('Enter')
    const importSettings = page.getByRole('dialog', {name: 'Settings', exact: true})
    await expect(importSettings.getByRole('tab', {name: 'Import', exact: true})).toHaveAttribute('aria-selected', 'true')
    await expect(importSettings.getByRole('tab', {name: 'Import', exact: true})).toBeFocused()
    await expect(importSettings.getByRole('button', {name: 'Choose files', exact: true})).toBeVisible()
    await expect(tour).toHaveCount(0)
    assert.deepEqual(await page.evaluate(() => window.qa.calls), [], 'Import action alone never reads or imports files')
    await onScreen(importSettings)
    await page.keyboard.press('Escape')
    await step('Bring your notes along')
    await expect(tour.locator('.nf-guide-next')).toBeFocused()
    assert.equal(await page.evaluate(() => window.qa.completed), undefined, 'Closing Import resumes the unfinished tour')
    await tour.getByRole('button', {name: 'Back', exact: true}).click()
    await step('Your notes, in your own space')
    await advanceToMcp()
    await onScreen(tour.locator('.nf-guide-card'))
    await expect(tour.getByRole('button', {name: 'Configure MCP', exact: true})).toBeVisible()
    await tour.getByRole('button', {name: 'Skip for now', exact: true}).click()
    await step('Tidy up without losing anything')
    assert.deepEqual(await page.evaluate(() => window.qa.calls), [], 'Skipping never loads, configures or starts MCP')
    await tour.getByRole('button', {name: 'Back', exact: true}).click()
    await step('Connect your tools')
    await tour.getByRole('button', {name: 'Configure MCP', exact: true}).click()
    const settings = page.getByRole('dialog', {name: 'Settings', exact: true})
    await expect(settings).toBeVisible()
    await expect(tour).toHaveCount(0)
    await expect(settings.getByRole('tab', {name: 'MCP', exact: true})).toHaveAttribute('aria-selected', 'true')
    await expect(settings.locator('.nf-mcp-levels li').nth(2)).toHaveText('Only Safe — automatic.')
    await settings.getByText('Set up with JSON', {exact: true}).click()
    await settings.getByRole('button', {name: 'Copy MCP setup guide', exact: true}).click()
    assert.deepEqual(JSON.parse((await page.evaluate(() => window.qa.clipboard))[0]), guide)
    await settings.getByRole('button', {name: 'Add server', exact: true}).click()
    await settings.getByLabel('Server name', {exact: true}).fill('Tutorial QA')
    await settings.getByLabel('Server URL', {exact: true}).fill('https://example.invalid/mcp')
    await settings.getByRole('button', {name: 'Save server', exact: true}).click()
    await expect(settings.getByText('Tutorial QA', {exact: true})).toBeVisible()
    await settings.getByRole('button', {name: 'Close settings', exact: true}).click()
    await step('Connect your tools')
    await expect(tour.locator('.nf-guide-next')).toBeFocused()
    await expect(tour.locator('.nf-guide-next')).toHaveText('Next')
    await onScreen(tour.locator('.nf-guide-card'))
    await tour.getByRole('button', {name: 'Configure MCP', exact: true}).click()
    await expect(settings.getByText('Tutorial QA', {exact: true})).toBeVisible()
    await page.keyboard.press('Escape')
    await step('Connect your tools')
    assert.equal(await page.evaluate(() => window.qa.completed), undefined, 'Escape closes configuration, not the tour')
    assert.equal((await page.evaluate(() => window.qa.servers))[0].enabled, false)
    assert.ok((await page.evaluate(() => window.qa.calls)).every(op => ['mcpServers', 'mcpGuide', 'saveMcp'].includes(op)))
    for (let i = 0; i < 20 && await tour.count(); i++) await nextStep()
    await expect(tour).toHaveCount(0)
    assert.equal(await page.evaluate(() => window.qa.completed), true)

    const access = page.getByRole('button', {name: 'Notebook access', exact: true})
    await access.click()
    await page.locator('.nc-approval .nc-options button[data-tooltip="Only Safe"]').click()
    await expect(access).toHaveAttribute('data-tooltip', 'Only Safe')
    await expect(access).toHaveText('Only Safe')
    assert.equal(await page.getByText('Edit notes', {exact: true}).count(), 0)

    await open()
    await advanceToMcp()
    await page.keyboard.press('Escape')
    await expect(tour).toHaveCount(0)
    assert.equal(await page.evaluate(() => window.qa.completed), false)
    assert.deepEqual(external, [], 'No external network requests')
    assert.deepEqual(errors, [], 'No uncaught browser errors')
    console.log(`PASS: ${width}px: accurate import step, keyboard action, usable Import modal, return/focus, navigation, optional MCP setup, completion/exit and Only Safe chat label`)
    await context.close()
  }
} catch (error) {
  if (diagnosticPage && !diagnosticPage.isClosed()) console.error(await diagnosticPage.evaluate(() => ({
    text: document.body.innerText, visibility: document.visibilityState, focused: document.hasFocus(),
    sidebar: window.qa?.sidebar,
    completed: window.qa?.completed,
    dialogs: [...document.querySelectorAll('dialog')].map(node => ({open: node.open, label: node.getAttribute('aria-label'), step: node.dataset.step})),
  })))
  throw error
} finally {
  await browser?.close()
  await server.close()
}
