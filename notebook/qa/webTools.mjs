// Inspect native tool schemas using a copied engine and a fake loopback provider.
// No user profile, real key, MCP server, search request or native desktop app.
// node qa/webTools.mjs <workspace-copy-of-opencode.exe>
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const executable = resolve(process.argv[2])
const root = mkdtempSync(join(dirname(executable), 'web-tools-'))
const vault = join(root, 'notebook'), home = join(root, 'profile')
for (const path of [vault, home, 'config', 'data', 'cache', 'state', 'tmp'].map(path => path.startsWith(root) ? path : join(root, path))) mkdirSync(path, { recursive: true })
const offered = [], paths = []
const provider = createServer(async (req, res) => {
  paths.push(req.url)
  let raw = ''
  for await (const chunk of req) raw += chunk
  if (!req.url.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return }
  const payload = JSON.parse(raw)
  if (payload.tools?.length) offered.push(payload.tools)
  const base = { id: 'web-tools-schema-probe', model: payload.model, created: 1 }
  if (!payload.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ...base, choices: [{ index: 0, message: { role: 'assistant', content: 'SCHEMA_PROBE_OK' }, finish_reason: 'stop' }] }))
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
  send({ role: 'assistant', content: 'SCHEMA_PROBE_OK' })
  send({}, 'stop')
  res.end('data: [DONE]\n\n')
}).listen(0, '127.0.0.1')
await once(provider, 'listening')
const env = {}
for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'SystemDrive', 'NUMBER_OF_PROCESSORS']) if (process.env[key]) env[key] = process.env[key]
Object.assign(env, {
  USERPROFILE: home, HOME: home, OPENCODE_TEST_HOME: home,
  APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local'),
  XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'data'),
  XDG_CACHE_HOME: join(root, 'cache'), XDG_STATE_HOME: join(root, 'state'),
  TMP: join(root, 'tmp'), TEMP: join(root, 'tmp'),
  OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_ENABLE_EXA: '1', OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_FREE_MODELS: '1', OPENCODE_CONFIG_PROJECT_DISABLE: '1',
  OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_CLIENT: 'meowtion',
  OPENCODE_CONFIG_CONTENT: JSON.stringify({
    model: 'fixture/probe',
    permission: { '*': 'deny', read: 'allow', edit: 'allow', glob: 'allow', grep: 'allow', list: 'allow', skill: 'allow', websearch: 'allow', webfetch: 'allow', external_directory: 'deny', bash: 'deny' },
    enabled_providers: ['fixture'], provider: { fixture: { name: 'Loopback schema fixture', npm: '@ai-sdk/openai-compatible',
      options: { baseURL: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'fixture-not-a-secret' }, models: { probe: { name: 'Probe' } } } },
  }),
})
const run = args => new Promise((resolveRun, reject) => {
  const child = spawn(executable, args, { cwd: vault, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  const timer = setTimeout(() => { child.kill(); reject(Error('Copied engine schema probe timed out')) }, 60000)
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  child.on('error', error => { clearTimeout(timer); reject(error) })
  child.on('exit', code => { clearTimeout(timer); resolveRun({ code, stdout, stderr }) })
})
async function acpProbe() {
  const child = spawn(executable, ['acp'], { cwd: vault, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map()
  let index = 0, buffer = '', trace = '', errors = ''
  child.stderr.on('data', chunk => { errors += chunk })
  const rejectAll = error => { for (const item of pending.values()) item.reject(error); pending.clear() }
  child.on('error', rejectAll)
  child.on('exit', code => rejectAll(Error(`ACP exited: ${code}. ${errors}`)))
  child.stdout.on('data', chunk => {
    buffer += chunk
    while (buffer.includes('\n')) {
      const split = buffer.indexOf('\n'), line = buffer.slice(0, split)
      buffer = buffer.slice(split + 1)
      if (!line.trim()) continue
      trace += line + '\n'
      const message = JSON.parse(line)
      if (message.method && message.id !== undefined) {
        child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'Schema probe never invokes client tools'}})+'\n')
      } else if (pending.has(message.id)) {
        const item = pending.get(message.id)
        pending.delete(message.id)
        if (message.error) item.reject(Error(JSON.stringify(message.error)))
        else item.resolve(message.result)
      }
    }
  })
  const request = (method, params) => new Promise((resolveRequest, reject) => {
    const id = ++index
    pending.set(id, {resolve:resolveRequest,reject})
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  })
  const timer = setTimeout(() => { rejectAll(Error('ACP schema probe timed out')); child.kill() }, 60000)
  try {
    const init = await request('initialize', {protocolVersion:1,clientCapabilities:{fs:{readTextFile:true,writeTextFile:true},terminal:false},clientInfo:{name:'Meowtion schema QA',version:'1.0.2'}})
    assert.equal(init.protocolVersion, 1)
    const session = await request('session/new', {cwd:vault,mcpServers:[]})
    assert.ok(session.sessionId)
    await request('session/set_config_option', {sessionId:session.sessionId,configId:'model',value:'fixture/probe'})
    const result = await request('session/prompt', {sessionId:session.sessionId,prompt:[{type:'text',text:'Respond SCHEMA_PROBE_OK. Do not call any tools.'}]})
    assert.equal(result.stopReason, 'end_turn')
  } finally {
    clearTimeout(timer)
    child.kill()
    writeFileSync(join(root, 'acp-stdout.log'), trace)
    writeFileSync(join(root, 'acp-stderr.log'), errors)
  }
}
try {
  const version = await run(['--version'])
  assert.equal(version.code, 0, version.stderr)
  assert.match(version.stdout.trim(), /^(?:opencode v)?2\.6\.7$/)
  const result = await run(['run', '--model', 'fixture/probe', '--format', 'json', 'Respond SCHEMA_PROBE_OK. Do not call any tools.'])
  writeFileSync(join(root, 'engine-stdout.log'), result.stdout)
  writeFileSync(join(root, 'engine-stderr.log'), result.stderr)
  writeFileSync(join(root, 'offered-tools.json'), JSON.stringify(offered, null, 2))
  assert.equal(result.code, 0, result.stderr || result.stdout)
  assert.ok(offered.length, `No tool schemas received. ${result.stderr}\n${result.stdout}`)
  const cliSchemas = offered.length
  await acpProbe()
  assert.ok(offered.length > cliSchemas, 'ACP must send a separate model request with native tool schemas')
  const acpNames = [...new Set(offered.slice(cliSchemas).flat().map(tool => tool.function?.name))]
  assert.ok(acpNames.includes('websearch') && acpNames.includes('webfetch'), `ACP native web tools missing: ${acpNames}`)
  writeFileSync(join(root, 'offered-tools.json'), JSON.stringify(offered, null, 2))
  const tools = offered.flat(), names = [...new Set(tools.map(tool => tool.function?.name))]
  assert.ok(names.includes('websearch'), `websearch missing: ${names}`)
  assert.ok(names.includes('webfetch'), `webfetch missing: ${names}`)
  assert.ok(tools.find(tool => tool.function?.name === 'websearch').function.parameters.properties.query)
  assert.ok(tools.find(tool => tool.function?.name === 'webfetch').function.parameters.properties.url)
  assert.ok(paths.every(path => path === '/v1/chat/completions'))
  console.log(JSON.stringify({ result: 'PASS', version: version.stdout.trim(), webTools: ['websearch', 'webfetch'],
    protocols: ['CLI','ACP'], providerRequests: paths.length, fixture: root, toolNames: names }, null, 2))
} finally {
  await new Promise(done => provider.close(done))
}
