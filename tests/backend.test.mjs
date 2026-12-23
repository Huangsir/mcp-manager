import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Manager, expired } from '../dist/backend.js'

const program = `
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
const tool = name => ({ name, inputSchema: { type: 'object' } })
let name = 'first'
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  if (method === 'initialize') return send({ id, result: {
    protocolVersion: params.protocolVersion, serverInfo: { name: 'local', version: '1' },
    capabilities: { tools: { listChanged: true }, resources: {} }, instructions: 'See instructions://guide'
  } })
  if (method === 'tools/list') return send({ id, result: params?.cursor === ''
    ? { tools: [tool(name), tool('other')] }
    : { tools: [tool(name)], nextCursor: '', ttlMs: 0 } })
  if (method === 'resources/read') return send({ id, result: { contents: [{ uri: params.uri, text: 'guide' }] } })
  if (params.arguments?.fail) return send({ id, error: { code: -32001, message: 'denied ' + process.env.SECRET } })
  if (params.arguments?.change) {
    name = 'changed'
    send({ method: 'notifications/tools/list_changed' })
  }
  send({ id, result: { content: [{ type: 'text', text: String(process.pid) }] } })
})`

const spec = { type: 'stdio', command: process.execPath, args: ['-e', program], env: { SECRET: 'very-private-key' } }
const config = (server = spec, loading = 'lazy', mode = 'keep-alive') => ({
  settings: { loading, lifecycle: { mode, idleTimeoutSec: 1 } }, servers: { local: server },
})
const start = (t, state = config(), path = ':memory:') => {
  const manager = new Manager(state, path)
  t.after(() => manager.close())
  return manager
}
const pid = async ({ client }) => (await client.callTool({ name: 'other' })).content[0].text
const names = discovery => discovery.tools.map(tool => tool.name)

test('parallel sessions share one connection and release it after the last active call', async t => {
  const manager = start(t)
  const changes = []
  manager.onChange(name => changes.push(name))
  const [first, second] = await Promise.all(['a', 'b'].map(s => manager.use(s, 'local', pid)))
  assert.equal(first, second)
  assert.deepEqual(changes, [])
  const entry = manager.cached('local')
  assert.deepEqual(names(entry), ['first', 'other'])
  assert.equal(entry.instructions, 'See instructions://guide')
  assert.equal(expired(entry), false)
  manager.release('a')
  assert.equal(manager.connected('local'), true)
  await manager.use('b', 'local', async ({ client }) => {
    manager.release('b', 'local')
    assert.equal(manager.connected('local'), true)
    const result = await client.readResource({ uri: 'instructions://guide' })
    assert.equal(result.contents[0].text, 'guide')
  })
  assert.equal(manager.connected('local'), false)
})

test('tool-list notifications update discovery and cache, unchanged refresh is silent', { timeout: 5000 }, async t => {
  const manager = start(t)
  const changed = Promise.withResolvers()
  const events = []
  const unsubscribe = manager.onChange(name => { events.push(name); changed.resolve() })
  await manager.use('a', 'local', async ({ client }) => client.callTool({ name: 'first', arguments: { change: true } }))
  await changed.promise
  assert.deepEqual(names(manager.cached('local')), ['changed', 'other'])
  assert.deepEqual(await manager.use('a', 'local', async ({ discovery }) => names(discovery)), ['changed', 'other'])
  await manager.refresh('local')
  assert.deepEqual(events, ['local'])
  unsubscribe()
  manager.update(config({ ...spec, enabled: false }))
  assert.deepEqual(events, ['local'])
})

test('live rules preserve the process, changed credentials replace it, disabled rows require explicit refresh', async t => {
  const manager = start(t)
  const original = await manager.use('a', 'local', pid)
  const events = []
  manager.onChange(name => events.push(name))
  const filtered = { ...spec, tools: ['other'] }
  manager.update(config(filtered))
  assert.deepEqual(manager.config().servers.local.tools, ['other'])
  assert.equal(await manager.use('a', 'local', pid), original)
  assert.deepEqual(events, [undefined])
  const replacement = { ...spec, env: { SECRET: 'rotated' } }
  manager.update(config(replacement))
  assert.equal(manager.connected('local'), false)
  assert.equal(manager.cached('local'), undefined)
  assert.notEqual(await manager.use('b', 'local', pid), original)
  manager.release('b')
  assert.equal(manager.connected('local'), false)
  manager.update(config({ ...spec, enabled: false }))
  await assert.rejects(manager.use('a', 'local', pid), /禁用/)
  await assert.rejects(manager.refresh('local'), /禁用/)
  await manager.refresh('local', { allowDisabled: true })
  assert.equal(manager.connected('local'), false)
  assert.deepEqual(names(manager.cached('local')), ['first', 'other'])
})

test('per-call and idle apply to lazy and dynamic stdio only and keep session claims across restarts', async t => {
  const manager = start(t, config(spec, 'lazy', 'per-call'))
  const first = await manager.use('a', 'local', pid)
  assert.equal(manager.connected('local'), false)
  manager.update(config({ ...spec, lifecycle: { mode: 'keep-alive' } }, 'lazy', 'per-call'))
  assert.notEqual(await manager.use('b', 'local', pid), first)
  manager.release('b')
  assert.equal(manager.connected('local'), true)
  manager.update(config(spec, 'dynamic', 'per-call'))
  await manager.use('a', 'local', pid)
  assert.equal(manager.connected('local'), false)
  manager.update(config(spec, 'eager', 'per-call'))
  await manager.use('a', 'local', pid)
  assert.equal(manager.connected('local'), true)
  manager.update(config(spec, 'lazy', 'idle'))
  await manager.use('a', 'local', async upstream => {
    await delay(1050)
    assert.equal(manager.connected('local'), true)
    await pid(upstream)
  })
  await delay(1050)
  assert.equal(manager.connected('local'), false)
})

test('independent SQLite handles share records, clear wins over pending refresh, probe does not persist', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'manager-catalog-'))
  const path = join(dir, 'catalog.sqlite')
  const first = new Manager(config(), path)
  const second = new Manager(config(), path)
  try {
    assert.deepEqual(names(await first.probe(spec)), ['first', 'other'])
    assert.equal(second.cached('local'), undefined)
    await first.refresh('local')
    assert.deepEqual(names(second.cached('local')), ['first', 'other'])
    const pending = first.refresh('local')
    second.clear('local')
    await pending
    assert.equal(first.cached('local'), undefined)
    await second.refresh('local')
    first.clear()
    assert.equal(second.cached('local'), undefined)
    assert.equal(readFileSync(path).includes(spec.env.SECRET), false)
  } finally {
    await Promise.all([first.close(), second.close()])
    rmSync(dir, { recursive: true })
  }
})

test('failed startup and upstream errors do not leak credentials', async t => {
  const manager = start(t)
  await assert.rejects(manager.probe({ ...spec, command: `/missing/${spec.env.SECRET}` }), error => {
    assert.doesNotMatch(error.stack, /very-private-key/)
    return true
  })
  await assert.rejects(manager.use('a', 'local', async ({ client }) => client.callTool({ name: 'first', arguments: { fail: true } })), error => {
    assert.match(error.message, /denied/)
    assert.doesNotMatch(error.stack, /very-private-key/)
    return true
  })
})

test('HTTP forwards headers, honors the shortest page TTL and terminates the session', async t => {
  const token = 'private-http-key'
  const terminated = []
  let available = false
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end(token)
    if (!available) return res.writeHead(503).end(token)
    if (req.method === 'GET') return res.writeHead(405).end()
    if (req.method === 'DELETE') {
      terminated.push(req.headers['mcp-session-id'])
      return res.writeHead(204).end()
    }
    let text = ''
    for await (const chunk of req) text += chunk
    const { id, method, params } = JSON.parse(text)
    if (id === undefined) return res.writeHead(202).end()
    let result
    if (method === 'initialize') {
      res.setHeader('mcp-session-id', 'mock-session')
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1' } }
    } else {
      result = params?.cursor === 'next' ? { tools: [], ttlMs: 0 } : { tools: [], ttlMs: 5000, nextCursor: 'next' }
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const remote = { type: 'streamable-http', url: `http://127.0.0.1:${server.address().port}/mcp`, headers: { Authorization: `Bearer ${token}` } }
  const manager = new Manager(config(remote, 'lazy', 'per-call'), ':memory:')
  try {
    await assert.rejects(manager.probe({ ...remote, headers: {} }), error => {
      assert.match(error.message, /HTTP 401/)
      assert.doesNotMatch(error.stack, /private-http-key/)
      return true
    })
    await assert.rejects(manager.use('failed', 'local', pid), /HTTP 503/)
    available = true
    const discovery = await manager.use('a', 'local', async upstream => upstream.discovery)
    assert.equal(manager.connected('local'), true)
    assert.equal(discovery.ttlMs, 0)
    assert.equal(expired(manager.cached('local')), true)
    manager.release('a')
    assert.equal(manager.connected('local'), false)
    await manager.close()
    assert.deepEqual(terminated, ['mock-session'])
  } finally {
    await manager.close()
    await new Promise(resolve => server.close(resolve))
  }
})
