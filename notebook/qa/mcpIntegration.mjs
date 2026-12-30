// Deterministic loopback-only MCP fixture; never executes commands or reads files.
import assert from 'node:assert/strict'
import {expect} from '@playwright/test'

export function mcpFixture() {
  const calls = [], offered = []
  return {
    calls, offered,
    handle(req, res, raw) {
      if (req.url !== '/mcp') return false
      if (req.method !== 'POST') {res.writeHead(405); res.end(); return true}
      const message = JSON.parse(raw)
      if (message.id === undefined) {res.writeHead(202); res.end(); return true}
      let result
      if (message.method === 'initialize') result = {protocolVersion: message.params.protocolVersion,
        serverInfo: {name: 'Meowtion QA fixture', version: '1'}, capabilities: {tools: {}}}
      else if (message.method === 'tools/list') result = {tools: [{name: 'qa_probe',
        description: 'Return the supplied generic QA marker. No filesystem, network or command side effects.',
        inputSchema: {type: 'object', properties: {marker: {type: 'string'}}, required: ['marker']},
        annotations: {readOnlyHint: true, destructiveHint: false}}]}
      else if (message.method === 'tools/call') {
        assert.equal(message.params.name, 'qa_probe')
        calls.push(message.params.arguments)
        result = {content: [{type: 'text', text: 'MCP_FIXTURE_OK:' + message.params.arguments.marker}]}
      } else if (message.method === 'ping') result = {}
      else {res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify({jsonrpc: '2.0', id: message.id, error: {code: -32601, message: 'No such fixture method'}})); return true}
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
      return true
    },
    response(payload) {
      if (!JSON.stringify(payload.messages).includes('MCP integration probe')) return null
      const toolResult = payload.messages.find(message => message.role === 'tool')
      if (toolResult) return {content: JSON.stringify(toolResult).includes('MCP_FIXTURE_OK') ? 'MCP fixture response OK' : 'MCP fixture tool rejected'}
      const names = (payload.tools ?? []).map(tool => tool.function?.name)
      offered.push(names)
      const name = names.find(name => name?.includes('qa_probe'))
      if (!name) return {content: 'MCP fixture unavailable'}
      return {tool_calls: [{index: 0, id: 'qa_probe_call', type: 'function', function: {name, arguments: JSON.stringify({marker: 'qa-local-only'})}}]}
    },
  }
}

export async function checkMcpIntegration(rpc, fixture, endpoint, model) {
  const servers = await rpc('saveMcp', {name: 'Loopback QA only', type: 'remote', url: endpoint, headers: {}, environment: {}, args: [], command: ''})
  const id = servers.find(server => server.name === 'Loopback QA only').id
  assert.equal(servers.find(server => server.id === id).enabled, false)
  const tools = await rpc('checkMcp', {id})
  assert.deepEqual(tools, {count: 1, tools: ['qa_probe']})
  assert.equal(fixture.calls.length, 0, 'Connection checks list tools but never call them')
  await rpc('toggleMcp', {id, enabled: true})
  const passed = []
  for (const [access, decision, expected] of [['review', undefined, 1], ['allow', undefined, 1], ['ask', true, 1], ['ask', false, 0], ['read', undefined, 0]]) {
    const before = fixture.calls.length, events = []
    await rpc('ask', {id: 100 + passed.length, text: 'MCP integration probe. Call the QA marker tool once, then report its result.', model, access})
    await expect.poll(async () => {
      const batch = await rpc('events', {access})
      events.push(...batch)
      for (const event of batch.filter(event => event.type === 'Permission')) {
        assert.equal(access, 'ask', 'Only Ask first requires MCP approval')
        assert.equal(fixture.calls.length, before, 'No call before the approval decision')
        await rpc('decide', {access, request: event.data.request, allow: decision === true})
      }
      return events.some(event => event.type === 'TurnDone')
    }, {timeout: 120000}).toBe(true)
    const done = events.find(event => event.type === 'TurnDone')
    assert.ok(!done.data.error, done.data.error)
    assert.equal(fixture.calls.length - before, expected, `${access}/${decision}: actual MCP calls`)
    if (access === 'ask') assert.ok(events.some(event => event.type === 'Permission'))
    if (expected) assert.match(events.filter(event => event.type === 'MessageDelta').map(event => event.data.text).join(''), /MCP fixture response OK/)
    passed.push(`${access}${decision === undefined ? '' : decision ? ':approved' : ':denied'}`)
  }
  assert.ok(fixture.calls.every(args => args.marker === 'qa-local-only'))
  await rpc('removeMcp', {id})
  console.log('PASS: real bundled engine selected and invoked loopback MCP; tool-free connection check; Only Safe/Auto approve automatic; Ask first approval/denial; Read only blocked')
  return passed
}
