// Pure local module fixtures: no browser, native profile or image decoding.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

function fixture(handlers = {}) {
  const images = {
    './noto3d/emoji_u1f600.webp': '/local/grin.webp',
    './noto3d/emoji_u2764_fe0f.webp': '/local/heart.webp',
    './noto3d/emoji_u0023_fe0f_20e3.webp': '/local/hash-keycap.webp',
    './noto3d/emoji_u0031_20e3.webp': '/local/one-keycap.webp',
    './noto3d/emoji_u1f469_1f3fd_200d_1f4bb.webp': '/local/technologist.webp',
    './noto3d/emoji_u1f3f3_fe0f_200d_1f308.webp': '/local/rainbow-flag.webp',
    './noto3d/emoji_u1f1fa_1f1e6.webp': '/local/flag.webp',
    './noto3d/emoji_u1f3f4_e0067_e0062_e0065_e006e_e0067_e007f.webp': '/local/england.webp',
  }
  const source = readFileSync(new URL('../ui/pageIcons.ts', import.meta.url), 'utf8')
    .replace('import.meta.glob<string>', 'qaGlob')
  const code = ts.transpileModule(source, {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText
  const exports = {}, calls = []
  vm.runInNewContext(code, {exports, qaGlob(pattern, options) {
    assert.equal(pattern, './noto3d/emoji_u*.webp')
    assert.equal(options.eager, true)
    assert.equal(options.query, '?url&no-inline')
    assert.equal(options.import, 'default')
    return images
  }, require(id) {
    assert.equal(id, './bridge')
    return {rpc: async (op, args) => {
      calls.push({op, args})
      if (handlers[op]) return handlers[op](args)
      throw Error('Unexpected IPC: ' + op)
    }}
  }}, {filename: 'pageIcons.ts'})
  return {...exports, calls}
}

test('Noto URL indexing handles padded codepoints, FE0F, ZWJ, skin tones, flags and tag sequences', () => {
  const {pageIcons, calls} = fixture()
  assert.equal(pageIcons['😀'], '/local/grin.webp')
  assert.equal(pageIcons['❤'], '/local/heart.webp')
  assert.equal(pageIcons['#\u20e3'], '/local/hash-keycap.webp')
  assert.equal(pageIcons['1\u20e3'], '/local/one-keycap.webp')
  assert.equal(pageIcons['👩🏽‍💻'], '/local/technologist.webp')
  assert.equal(pageIcons['🏳\u200d🌈'], '/local/rainbow-flag.webp')
  assert.equal(pageIcons['🇺🇦'], '/local/flag.webp')
  assert.equal(pageIcons['🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}'], '/local/england.webp')
  assert.ok(Object.keys(pageIcons).every(key => !key.includes('\ufe0f')))
  assert.equal(pageIcons['🦄'], undefined, 'Unprovided artwork remains eligible for native fallback')
  assert.deepEqual(calls, [], 'Building the URL index does not decode images or call native code')
})

test('personal icon overlays and lazy cached large images retain their existing validation', async () => {
  const preview = 'data:image/webp;base64,AAAA', full = 'data:image/webp;base64,BBBB'
  const {loadIcons, personalIcons, largeIcon, offered, calls} = fixture({
    pageIcons: () => ({'😀': preview, bad: 'https://example.invalid/icon.webp', svg: 'data:image/svg+xml;base64,AAAA', ['x'.repeat(49)]: preview}),
    pageIconLarge: ({key}) => key === '😀' ? full : 'file:///not-an-image',
  })
  await loadIcons()
  assert.equal(personalIcons.size, 1)
  assert.equal(personalIcons.get('😀'), preview)
  assert.equal(offered('❤'), true, 'The older small overlay does not hide the public catalog')
  assert.equal(calls.filter(call => call.op === 'pageIconLarge').length, 0)
  const first = largeIcon('😀')
  assert.equal(largeIcon('😀'), first)
  assert.equal(await first, full)
  assert.equal(await largeIcon('invalid'), undefined)
  assert.equal(calls.filter(call => call.op === 'pageIconLarge').length, 2)
  for (let i = 0; i < 999; i++) personalIcons.set('fixture-' + i, preview)
  assert.equal(offered('😀'), true)
  assert.equal(offered('❤'), false, 'Expanded private collections remain authoritative')
})

test('unavailable private icon storage keeps the local public artwork usable', async () => {
  const {loadIcons, personalIcons, pageIcons, largeIcon} = fixture()
  await loadIcons()
  assert.equal(personalIcons.size, 0)
  assert.equal(pageIcons['😀'], '/local/grin.webp')
  assert.equal(await largeIcon('😀'), undefined)
})
