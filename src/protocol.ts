import { randomUUID } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, CallToolResultSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { expired, identity } from './catalog.js'
import { callArgs, enabledServers, instructions, listArgs, loadArgs, managerTools, readArgs, searchArgs, unloadArgs } from './guidance.js'
import { annotationSummary, MCP_PAGE_SIZE_RANGE, paginateTools } from './mcp-optimize.js'
import { matchServerTools, matchTools } from './mcp-search.js'
import { mcpToolPublicName } from './mcp-tool-name.js'
import type { Backend, Discovery, Settings } from './model.js'
import { VERSION } from './version.js'
import { visibleTools } from './visibility.js'

function report(structuredContent: Record<string, unknown>): CallToolResult {
  return { structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] }
}

function pageOf<T>(items: readonly T[], args: { cursor?: string; limit?: number }, settings: Settings) {
  const { min, max } = MCP_PAGE_SIZE_RANGE
  const limit = Math.round(args.limit ?? settings.optimize.pageSize)
  return paginateTools(items, args.cursor, Math.min(max, Math.max(min, limit)))
}

function summary(tool: Tool, settings: Settings, detail = 'summary') {
  const annotations = annotationSummary(tool, settings.optimize)
  return {
    title: tool.title,
    description: detail === 'names' ? '' : tool.description ?? '',
    ...(annotations.length && { annotations }),
    ...(detail === 'full' && { schema: JSON.stringify(tool.inputSchema) }),
  }
}

async function search(backend: Backend, args: ReturnType<typeof searchArgs.parse>) {
  const config = backend.config()
  const only = args.server?.trim()
  const names = enabledServers(config).filter(name => !only || name === only)
  const discoveries = new Map<string, Discovery>()
  const queue = names.values()
  async function index() {
    for (const name of queue) {
      const entry = backend.cached(name)
      if (entry && !expired(entry)) discoveries.set(name, entry)
      else if (entry || config.settings.optimize.searchIndex) {
        try { discoveries.set(name, await backend.refresh(name)) }
        catch { /* A failed refresh leaves this server pending. */ }
      }
    }
  }
  // Preserve the plugin's three concurrent refreshes and rank in configuration order.
  await Promise.all([index(), index(), index()])
  const current = backend.config()
  const pending: string[] = []
  const groups = []
  for (const name of enabledServers(current)) {
    if (only && name !== only) continue
    const row = current.servers[name]
    const discovery = discoveries.get(name)
    if (!discovery || identity(row) !== identity(config.servers[name])) {
      pending.push(name)
      continue
    }
    const tools = visibleTools(discovery.tools, row, current.settings).map(tool => ({ ...tool, server: name }))
    groups.push({ description: row.description, tools })
  }
  const hits = matchServerTools(groups, args.query)
  const { page, nextCursor } = pageOf(hits, args, current.settings)
  return report({
    query: args.query, total: hits.length, shown: page.length, indexed: groups.length, pending, nextCursor,
    hits: page.map(tool => ({ server: tool.server, tool: tool.name, ...summary(tool, current.settings) })),
    ...(!hits.length && { hint: 'Try different wording or inspect a likely server with mcp_load.' }),
    ...(pending.length && { pendingHint: 'Load a pending server with mcp_load to make its tools searchable.' }),
  })
}

export function createSession(backend: Backend): { server: Server; dispose: () => void } {
  const session = randomUUID()
  const loaded = new Map<string, { identity: string; names: Set<string> }>()
  const pendingLoads = new Map<string, number>()
  let routes: Map<string, { server: string; tool: string }> | undefined
  let mode = backend.config().settings.loading
  const server = new Server({ name: 'mcp-manager', version: VERSION }, {
    capabilities: { tools: { listChanged: true } }, instructions: instructions(backend.config()),
  })
  let disposed = false

  function check(name: string) {
    const config = backend.config()
    if (disposed || !enabledServers(config).includes(name)) throw new Error(`Unknown or disabled MCP server "${name}".`)
    return config
  }

  /** The exposed tools changed: forget the routes and let the client fetch the new list. */
  function listChanged() {
    routes = undefined
    if (server.getClientVersion()) void server.sendToolListChanged().catch(error => server.onerror?.(error))
  }

  async function listTools() {
    const config = backend.config()
    const loading = config.settings.loading
    if (loading === 'lazy') return { tools: managerTools(config) }

    // Eager connects every allowed server; dynamic only the ones this session loaded.
    const wanted = loading === 'eager' ? enabledServers(config) : [...loaded.keys()]
    const groups = await Promise.all(wanted.map(async name => {
      try {
        const discovery = await backend.use(session, name, async upstream => upstream.discovery)
        return { name, discovery }
      } catch (error) {
        // A server that failed to connect must not hide healthy servers.
        server.onerror?.(error instanceof Error ? error : new Error(String(error)))
      }
    }))
    const next = new Map<string, { server: string; tool: string }>()
    const current = backend.config()
    const tools = managerTools(current)
    // A mode switch mid-list is followed by its own notification; expose only the manager tools until then.
    if (current.settings.loading !== loading) return { tools }
    const enabled = new Set(enabledServers(current))
    for (const group of groups) {
      if (!group || !enabled.has(group.name)) continue
      const { name, discovery } = group
      if (identity(current.servers[name]) !== identity(config.servers[name])) continue
      const selected = loading === 'eager' ? undefined : loaded.get(name)?.names
      if (loading !== 'eager' && !selected) continue
      for (const tool of visibleTools(discovery.tools, current.servers[name], current.settings)) {
        if (selected && !selected.has(tool.name)) continue
        const publicName = mcpToolPublicName(name, tool.name)
        next.set(publicName, { server: name, tool: tool.name })
        tools.push({ ...tool, name: publicName, annotations: current.settings.optimize.annotations ? tool.annotations : undefined })
      }
    }
    routes = next
    return { tools }
  }

  async function load(args: ReturnType<typeof loadArgs.parse>) {
    const { server: name } = args
    const key = identity(check(name).servers[name])
    pendingLoads.set(name, (pendingLoads.get(name) ?? 0) + 1)
    let exposed = false
    const result = await backend.use(session, name, async ({ discovery }) => {
      const { servers, settings } = check(name)
      if (settings.loading === 'eager' || identity(servers[name]) !== key) throw new Error('Server configuration changed. Retry discovery.')
      const visible = visibleTools(discovery.tools, servers[name], settings)
      const wanted = args.tool?.trim()
      const query = args.query?.trim()
      const selected = wanted ? visible.filter(t => t.name === wanted) : query ? matchTools(visible, query) : visible
      const { page, nextCursor } = pageOf(selected, args, settings)
      const detail = args.detail ?? (wanted || !settings.optimize.namesOnly ? 'full' : 'summary')
      const previous = loaded.get(name)
      const names = previous?.names ?? new Set<string>()
      const before = names.size
      if (!selected.length && (wanted || query)) {
        if (wanted) throw new Error(`No available tool "${wanted}" on "${name}". Call mcp_load without tool to list available tools.`)
      } else {
        exposed = selected.some(tool => !names.has(tool.name))
        for (const tool of selected) names.add(tool.name)
        loaded.set(name, { identity: key, names })
      }
      return report({
        server: name, instructions: discovery.instructions, total: selected.length, shown: page.length,
        truncated: false,
        loaded: visible.filter(tool => names.has(tool.name)).length, hidden: discovery.tools.length - visible.length,
        ...(previous && names.size > before && { widened: true }),
        ...(query && !selected.length && { hint: 'Try other words or call mcp_load without query to list all available tools.' }),
        tools: page.map(tool => ({ name: tool.name, ...summary(tool, settings, detail) })), nextCursor,
      })
    }).finally(() => {
      // Parallel loads share a single backend claim per session and server.
      const remaining = pendingLoads.get(name)! - 1
      if (remaining) pendingLoads.set(name, remaining)
      else {
        pendingLoads.delete(name)
        if (!disposed && mode !== 'eager' && !loaded.has(name)) backend.release(session, name)
      }
    })
    // Under dynamic the client lists and registers the added tools.
    if (exposed && mode === 'dynamic') listChanged()
    return result
  }

  async function unload(args: ReturnType<typeof unloadArgs.parse>) {
    const { server: name } = args
    const view = loaded.get(name)
    if (!view) return report({ server: name, released: false })
    loaded.delete(name)
    backend.release(session, name)
    // Under dynamic the client drops the tools it listed for this server.
    if (mode === 'dynamic' && view.names.size) listChanged()
    return report({ server: name, released: true })
  }

  async function forward(name: string, tool: string, args: Record<string, unknown>, signal: AbortSignal) {
    if (check(name).settings.loading !== 'eager' && !loaded.get(name)?.names.has(tool)) {
      throw new Error(`Call mcp_load for "${name}" and "${tool}" first.`)
    }
    return backend.use(session, name, async ({ client, discovery }) => {
      const { servers, settings } = check(name)
      const visible = visibleTools(discovery.tools, servers[name], settings)
      if (!visible.some(t => t.name === tool)) throw new Error(`Tool "${tool}" is unavailable on "${name}".`)
      return client.callTool({ name: tool, arguments: args }, CallToolResultSchema, { signal })
    })
  }

  /** Call an upstream tool by the public name the client listed (eager and dynamic). */
  async function routed(name: string, args: Record<string, unknown> | undefined, signal: AbortSignal) {
    if (!routes) await listTools()
    const route = routes?.get(name)
    if (!route) throw new Error(`Unknown tool "${name}".`)
    return forward(route.server, route.tool, args ?? {}, signal)
  }

  async function resource(method: string, args: unknown, signal: AbortSignal) {
    const request = method === 'read_mcp_resource' ? readArgs.parse(args) : listArgs.parse(args)
    const name = request.server
    const { settings } = check(name)
    if (settings.loading !== 'eager' && !loaded.has(name)) throw new Error(`Call mcp_load for "${name}" first.`)
    return backend.use(session, name, async ({ client }) => {
      if ('uri' in request) {
        const result = await client.readResource({ uri: request.uri }, { signal })
        return { structuredContent: result, content: result.contents.map(resource => ({ type: 'resource' as const, resource })) }
      }
      if (!client.getServerCapabilities()?.resources) {
        return report(method === 'list_mcp_resources' ? { resources: [] } : { resourceTemplates: [] })
      }
      const page = request.cursor === undefined ? undefined : { cursor: request.cursor }
      return report(method === 'list_mcp_resources'
        ? await client.listResources(page, { signal })
        : await client.listResourceTemplates(page, { signal }))
    })
  }

  server.setRequestHandler(ListToolsRequestSchema, listTools)
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    try {
      const args = params.arguments
      switch (params.name) {
        case 'list_mcp_resources':
        case 'list_mcp_resource_templates':
      case 'read_mcp_resource': return await resource(params.name, args, signal)
      }
      if (backend.config().settings.loading === 'eager') return await routed(params.name, args, signal)
      switch (params.name) {
        case 'mcp_search':
          if (!backend.config().settings.optimize.search) throw new Error('Search is disabled. Use mcp_load instead.')
          return await search(backend, searchArgs.parse(args))
        case 'mcp_load': return await load(loadArgs.parse(args))
        case 'mcp_call': {
          // Only lazy registers mcp_call.
          if (backend.config().settings.loading !== 'lazy') break
          const request = callArgs.parse(args)
          return await forward(request.server, request.tool, request.arguments, signal)
        }
        case 'mcp_unload': return await unload(unloadArgs.parse(args))
      }
      // Under dynamic the tools a session loaded are called by their public names.
      if (backend.config().settings.loading === 'dynamic') return await routed(params.name, args, signal)
      throw new Error(`Unknown tool "${params.name}".`)
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] }
    }
  })

  const unsubscribe = backend.onChange(() => {
    const config = backend.config()
    if (mode !== config.settings.loading) {
      mode = config.settings.loading
      loaded.clear()
      backend.release(session)
    } else {
      const enabled = new Set(enabledServers(config))
      for (const [name, view] of loaded) {
        if (!enabled.has(name) || identity(config.servers[name]) !== view.identity) loaded.delete(name)
      }
    }
    listChanged()
  })
  function dispose() {
    if (disposed) return
    disposed = true
    unsubscribe()
    loaded.clear()
    backend.release(session)
  }
  return { server, dispose }
}
