import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { createSession } from '../dist/protocol.js'

const tool = (name, description = '', annotations) => ({
  name, description, annotations, inputSchema: { type: 'object', properties: { id: { type: 'number' } } },
})

function fixture() {
  const settings = {
    loading: 'lazy',
    optimize: { search: true, searchIndex: false, namesOnly: true, pageSize: 10, annotations: true, hideDestructive: false },
  }
  const servers = {
    jira: { type: 'stdio', command: 'fake', description: 'sprint planning issue users' },
    off: { type: 'stdio', command: 'fake', enabled: false },
  }
  const discovery = {
    tools: [tool('get_issue', 'Fetch an issue', { readOnlyHint: true }), tool('list_users', 'List users')],
    instructions: 'See skill://jira/guide for project conventions.',
  }
  const calls = [], uses = [], releases = []
  const listeners = new Set()
  const result = {
    content: [{ type: 'text', text: 'preview' }, { type: 'image', mimeType: 'image/png', data: 'AQ==' },
      { type: 'audio', mimeType: 'audio/wav', data: 'Ag==' }],
    structuredContent: { id: 3 }, _meta: { trace: 'abc' }, isError: false,
  }
  const client = {
    getServerCapabilities: () => ({ resources: {} }),
    async callTool(params) { calls.push(params); return result },
  }
  const backend = {
    config: () => ({ settings, servers }),
    cached: () => undefined,
    async refresh() { throw new Error('unavailable') },
    async use(session, name, run) {
      uses.push([session, name])
      return run({ client, discovery })
    },
    release(session, name) { releases.push([session, name]) },
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  }
  const change = name => { for (const listener of listeners) listener(name) }
  return { backend, settings, servers, discovery, client, calls, result, uses, releases, change, listeners }
}

async function connect(t, backend) {
  const { server, dispose } = createSession(backend)
  const [downstream, upstream] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' })
  t.after(async () => { dispose(); await client.close() })
  await server.connect(upstream)
  await client.connect(downstream)
  const call = (name, args) => client.callTool({ name, arguments: args })
  return { client, call, dispose }
}

const getIssue = { server: 'jira', tool: 'get_issue', arguments: { id: 3 } }

test('lazy sessions require explicit load, forward complete tool results and release independently', async t => {
  const f = fixture()
  const a = await connect(t, f.backend)
  const b = await connect(t, f.backend)
  assert.match(a.client.getInstructions(), /mcp_search.*original natural-language request/)
  assert.doesNotMatch(a.client.getInstructions(), /sprint planning|\boff\b/)
  const { tools } = await a.client.listTools()
  assert.match(tools.find(x => x.name === 'mcp_search').description, /jira/)
  assert.equal((await a.call('mcp_call', getIssue)).isError, true)
  assert.deepEqual(f.uses, [])
  const load = { server: 'jira', tool: 'get_issue' }
  const { structuredContent: loaded } = await a.call('mcp_load', load)
  assert.equal(loaded.instructions, f.discovery.instructions)
  assert.deepEqual(JSON.parse(loaded.tools[0].schema), f.discovery.tools[0].inputSchema)
  assert.deepEqual(loaded.tools[0].annotations, ['read-only'])
  assert.equal((await b.call('mcp_call', getIssue)).isError, true)
  assert.equal((await a.call('mcp_call', { ...getIssue, tool: 'list_users' })).isError, true)
  assert.deepEqual(await a.call('mcp_call', getIssue), f.result)
  assert.deepEqual(f.calls, [{ name: 'get_issue', arguments: { id: 3 } }])
  const first = f.uses[0][0]
  await b.call('mcp_load', load)
  const second = f.uses.at(-1)[0]
  assert.notEqual(first, second)
  assert.equal((await a.call('mcp_unload', { server: 'jira' })).structuredContent.released, true)
  assert.deepEqual(f.releases, [[first, 'jira']])
  assert.equal((await a.call('mcp_call', getIssue)).isError, true)
  f.result.isError = true
  assert.deepEqual(await b.call('mcp_call', getIssue), f.result)
  b.dispose()
  assert.deepEqual(f.releases.at(-1), [second, undefined])
  assert.equal(f.listeners.size, 1)
})

test('resource-only servers can be loaded, accessed on demand and unloaded', async t => {
  const f = fixture()
  f.discovery.tools = []
  const resource = { uri: 'skill://jira/guide', text: 'project conventions' }
  f.client.listResources = async args => ({ resources: [{ uri: resource.uri, name: 'guide' }], nextCursor: args.cursor })
  f.client.listResourceTemplates = async () => ({ resourceTemplates: [{ name: 'guide', uriTemplate: 'skill://jira/{id}' }] })
  f.client.readResource = async args => { f.calls.push(args); return { contents: [resource] } }
  const { call } = await connect(t, f.backend)
  const args = { server: 'jira' }
  const read = () => call('read_mcp_resource', { ...args, uri: resource.uri })
  assert.equal((await read()).isError, true)
  const loaded = await call('mcp_load', args)
  assert.equal(loaded.structuredContent.loaded, 0)
  assert.match(loaded.content[0].text, /skill:\/\/jira\/guide/)
  const page = await call('list_mcp_resources', { ...args, cursor: '' })
  assert.equal(page.structuredContent.nextCursor, '')
  assert.equal(page.structuredContent.resources[0].uri, resource.uri)
  const templates = await call('list_mcp_resource_templates', args)
  assert.equal(templates.structuredContent.resourceTemplates[0].uriTemplate, 'skill://jira/{id}')
  assert.deepEqual(f.calls, [])
  const result = await read()
  assert.deepEqual(result.structuredContent.contents, [resource])
  assert.deepEqual(result.content, [{ type: 'resource', resource }])
  await call('mcp_unload', args)
  assert.equal((await read()).isError, true)
  assert.deepEqual(f.calls, [{ uri: resource.uri }])
})

test('dynamic sessions list loaded tools under their public names, call them directly and retract them on unload', async t => {
  const f = fixture()
  f.settings.loading = 'dynamic'
  f.settings.optimize.hideDestructive = true
  f.discovery.tools.push(tool('delete_issue', '', { destructiveHint: true }), tool('report.csv'))
  f.servers.jira.tools = ['!list_users']
  f.client.listResources = async () => ({ resources: [] })
  const a = await connect(t, f.backend)
  const b = await connect(t, f.backend)
  const listed = async client => (await client.listTools()).tools
  const own = async client => (await listed(client)).map(x => x.name).filter(name => name.startsWith('mcp__'))
  const manager = ['mcp_search', 'mcp_load', 'mcp_unload', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource']
  const exposedA = async () => (await listed(a.client)).map(x => x.name)
  const exposedB = async () => (await listed(b.client)).map(x => x.name)
  const watch = client => {
    const state = { count: 0, pending: null }
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => { state.count += 1; state.pending?.resolve(); state.pending = null })
    state.next = () => (state.pending ??= Promise.withResolvers()).promise
    return state
  }
  const alice = watch(a.client)
  const bob = watch(b.client)
  assert.match(a.client.getInstructions(), /mcp_load.*add its tools to this session.*mcp_unload/)
  assert.doesNotMatch(a.client.getInstructions(), /mcp_call/)
  assert.deepEqual(await exposedA(), manager)
  assert.equal((await a.call('mcp_call', getIssue)).isError, true)
  assert.equal((await a.call('mcp__jira__get_issue', { id: 3 })).isError, true)
  assert.equal((await a.call('list_mcp_resources', { server: 'jira' })).isError, true)
  assert.deepEqual(f.uses, [])
  assert.equal((await a.call('mcp_load', { server: 'jira', tool: 'nope' })).isError, true)
  assert.deepEqual(f.releases, [f.uses[0]])
  assert.deepEqual(await own(a.client), [])
  assert.equal(alice.count, 0)
  const loading = a.call('mcp_load', { server: 'jira', tool: 'get_issue' })
  await alice.next()
  await loading
  const tools = await listed(a.client)
  assert.deepEqual(tools.map(x => x.name), [...manager, 'mcp__jira__get_issue'])
  assert.deepEqual(tools.at(-1).inputSchema, f.discovery.tools[0].inputSchema)
  assert.deepEqual(await a.call('mcp__jira__get_issue', { id: 3 }), f.result)
  assert.deepEqual(f.calls, [{ name: 'get_issue', arguments: { id: 3 } }])
  assert.equal((await a.call('mcp__jira__list_users', {})).isError, true)
  assert.equal((await b.call('mcp__jira__get_issue', { id: 3 })).isError, true)
  assert.deepEqual(await exposedB(), manager)
  assert.equal(bob.count, 0)
  const widening = a.call('mcp_load', { server: 'jira' })
  await alice.next()
  await widening
  const widened = await own(a.client)
  assert.equal(widened.length, 2)
  assert.match(widened[1], /^mcp__jira__report_csv_[0-9a-f]{12}$/)
  assert.equal((await a.call('mcp__jira__delete_issue', {})).isError, true)
  assert.deepEqual((await a.call('list_mcp_resources', { server: 'jira' })).structuredContent, { resources: [] })
  const first = f.uses[0][0]
  const unloading = a.call('mcp_unload', { server: 'jira' })
  await alice.next()
  await unloading
  assert.deepEqual(await exposedA(), manager)
  assert.equal((await a.call('mcp__jira__get_issue', { id: 3 })).isError, true)
  assert.equal((await a.call('list_mcp_resources', { server: 'jira' })).isError, true)
  assert.deepEqual(f.releases.at(-1), [first, 'jira'])
  assert.equal(f.calls.length, 1)
  f.settings.loading = 'lazy'
  await notified(a.client, () => f.change())
  assert.ok((await exposedA()).includes('mcp_call'))
  assert.equal((await a.call('mcp__jira__get_issue', { id: 3 })).isError, true)
})

async function notified(client, update) {
  const { promise, resolve } = Promise.withResolvers()
  client.setNotificationHandler(ToolListChangedNotificationSchema, resolve)
  update()
  await promise
}

test('eager tools keep their schemas and route public names through current permissions', async t => {
  const f = fixture()
  f.settings.loading = 'eager'
  f.settings.optimize.hideDestructive = true
  f.discovery.tools.push(tool('delete_issue', '', { destructiveHint: true }), tool('report.csv'))
  f.servers.jira.tools = ['!list_users']
  f.client.listResources = async () => ({ resources: [] })
  const { client, call } = await connect(t, f.backend)
  assert.doesNotMatch(client.getInstructions(), /mcp_search|mcp_load/)
  assert.equal(client.getServerCapabilities().tools.listChanged, true)
  const { tools } = await client.listTools()
  const exposed = tools.filter(x => x.name.startsWith('mcp__'))
  assert.equal(exposed.length, 2)
  assert.equal(exposed[0].name, 'mcp__jira__get_issue')
  assert.deepEqual(exposed[0].inputSchema, f.discovery.tools[0].inputSchema)
  assert.match(exposed[1].name, /^mcp__jira__report_csv_/)
  assert.deepEqual(await call(exposed[1].name, {}), f.result)
  assert.equal(f.calls[0].name, 'report.csv')
  assert.deepEqual((await call('list_mcp_resources', { server: 'jira' })).structuredContent.resources, [])
  assert.equal((await call('mcp_load', { server: 'jira' })).isError, true)
  assert.equal((await call('mcp_call', getIssue)).isError, true)
  assert.equal((await call('mcp__jira__delete_issue', {})).isError, true)
  assert.equal((await call('mcp__jira__list_users', {})).isError, true)
  f.discovery.tools.pop()
  await notified(client, () => f.change('jira'))
  assert.equal((await call(exposed[1].name, {})).isError, true)
  f.servers.jira.enabled = false
  await notified(client, () => f.change())
  assert.equal((await call(exposed[0].name, {})).isError, true)
  assert.equal((await call('list_mcp_resources', { server: 'jira' })).isError, true)
  assert.equal(f.calls.length, 1)
})

test('search ranks cached tools, refreshes stale entries, and only indexes missing servers when enabled', async t => {
  const f = fixture()
  f.settings.optimize.pageSize = 1
  f.servers.stale = { type: 'stdio', command: 'fake' }
  f.servers.cold = { type: 'stdio', command: 'fake' }
  f.servers.broken = { type: 'stdio', command: 'fake' }
  f.servers.jira.tools = ['!list_users']
  const refreshed = []
  f.backend.cached = name => {
    if (name === 'jira') return { ...f.discovery, fetchedAt: Date.now() }
    if (name === 'stale') return { ...f.discovery, ttlMs: 0, fetchedAt: 0 }
  }
  f.backend.refresh = async name => {
    refreshed.push(name)
    if (name === 'broken') throw new Error('connection refused')
    return { instructions: '', tools: [tool(`${name}_sprint`)] }
  }
  const { call, client } = await connect(t, f.backend)
  const search = async options => (await call('mcp_search', { query: 'sprint', ...options })).structuredContent
  const first = await search()
  assert.deepEqual(refreshed, ['stale'])
  assert.deepEqual(first.pending, ['cold', 'broken'])
  assert.equal(first.total, 2)
  assert.equal(first.indexed, 2)
  assert.equal(first.shown, 1)
  assert.equal(first.hits[0].tool, 'stale_sprint')
  const second = await search({ cursor: first.nextCursor })
  assert.deepEqual(second.hits.map(hit => hit.tool), ['get_issue'])
  assert.equal(second.nextCursor, undefined)
  assert.equal((await call('mcp_call', getIssue)).isError, true)
  assert.deepEqual(f.uses, [])
  f.settings.optimize.searchIndex = true
  const all = await search({ limit: 5 })
  assert.equal(all.total, 3)
  assert.deepEqual(all.pending, ['broken'])
  assert.deepEqual((await search({ server: 'cold' })).hits.map(x => x.server), ['cold'])
  const noMatch = await call('mcp_load', { server: 'jira', query: 'sprint' })
  assert.equal(noMatch.structuredContent.total, 0)
  assert.equal((await call('mcp_call', getIssue)).isError, true)
  f.settings.optimize.search = false
  f.servers.cold.enabled = false
  await notified(client, () => f.change())
  const { tools } = await client.listTools()
  assert.doesNotMatch(JSON.stringify(tools), /mcp_search|cold/)
  assert.equal((await call('mcp_search', { query: 'sprint' })).isError, true)
  const next = await connect(t, f.backend)
  assert.doesNotMatch(next.client.getInstructions(), /mcp_search|cold/)
  assert.match(next.client.getInstructions(), /mcp_load/)
})

test('load widens the selection across pages and applies new permissions and connection settings', async t => {
  const f = fixture()
  f.settings.optimize.pageSize = 1
  f.settings.optimize.hideDestructive = true
  f.discovery.tools.push(tool('list_issues'), tool('delete_issue', '', { destructiveHint: true }))
  const { call, client } = await connect(t, f.backend)
  const load = options => call('mcp_load', { server: 'jira', ...options })
  const first = (await load({ query: 'issues' })).structuredContent
  assert.equal(first.total, 2)
  assert.equal(first.loaded, 2)
  assert.equal(first.hidden, 1)
  assert.equal(first.shown, 1)
  assert.equal(first.tools[0].schema, undefined)
  const second = (await load({ query: 'issues', cursor: first.nextCursor, detail: 'full' })).structuredContent
  assert.notEqual(second.tools[0].name, first.tools[0].name)
  assert.ok(second.tools[0].schema)
  const more = (await load({ tool: 'list_users', detail: 'names' })).structuredContent
  assert.equal(more.loaded, 3)
  assert.equal(more.widened, true)
  assert.equal(more.tools[0].description, '')
  assert.equal((await load({ cursor: 'bad' })).isError, true)
  assert.equal((await load({ tool: 'delete_issue' })).isError, true)
  assert.deepEqual(await call('mcp_call', getIssue), f.result)
  f.servers.jira.tools = ['!get_issue']
  await notified(client, () => f.change())
  assert.equal((await call('mcp_call', getIssue)).isError, true)
  const list = { ...getIssue, tool: 'list_users' }
  assert.deepEqual(await call('mcp_call', list), f.result)
  f.servers.jira.command = 'replacement'
  await notified(client, () => f.change())
  assert.equal((await call('mcp_call', list)).isError, true)
  await load({})
  f.settings.loading = 'eager'
  await notified(client, () => f.change())
  assert.deepEqual(await call('mcp__jira__list_users', {}), f.result)
  f.settings.loading = 'lazy'
  await notified(client, () => f.change())
  assert.equal((await call('mcp_call', list)).isError, true)
})

test('an upstream without resource support returns empty lists without making resource requests', async t => {
  const f = fixture()
  f.client.getServerCapabilities = () => ({ tools: {} })
  const { call } = await connect(t, f.backend)
  const args = { server: 'jira' }
  await call('mcp_load', args)
  assert.deepEqual((await call('list_mcp_resources', args)).structuredContent, { resources: [] })
  assert.deepEqual((await call('list_mcp_resource_templates', args)).structuredContent, { resourceTemplates: [] })
})

test('a failed load releases unused connections without interrupting a concurrent successful load', async t => {
  const f = fixture()
  const { call } = await connect(t, f.backend)
  const load = options => call('mcp_load', { server: 'jira', ...options })
  assert.equal((await load({ cursor: 'bad' })).isError, true)
  assert.deepEqual(f.releases, [f.uses[0]])
  const { promise, resolve } = Promise.withResolvers()
  const use = f.backend.use
  let first = true
  f.backend.use = async (...args) => {
    if (first) {
      first = false
      await promise
    }
    return use(...args)
  }
  const pending = load({ tool: 'get_issue' })
  const empty = await load({ query: 'unmatched' })
  resolve()
  assert.equal(empty.structuredContent.total, 0)
  assert.equal((await pending).structuredContent.loaded, 1)
  assert.equal(f.releases.length, 1)
  assert.deepEqual(await call('mcp_call', getIssue), f.result)
})
