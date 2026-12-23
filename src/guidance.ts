import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { renderMcpInventory } from './mcp-inventory.js'
import type { Config } from './model.js'

export function enabledServers({ servers }: Config) {
  return Object.keys(servers).filter(name => servers[name].enabled !== false)
}

export function instructions(config: Config): string {
  const names = enabledServers(config)
  const inventory = config.settings.loading === 'eager'
    ? `Call the listed tools directly. Available MCP servers include ${names.join(', ')}.`
    : renderMcpInventory(names.map(name => ({ name })), config.settings.loading, config.settings.optimize.search)
  return [inventory, 'Use list_mcp_resources, list_mcp_resource_templates or read_mcp_resource when useful. Reading resources is optional.'].filter(Boolean).join('\n')
}

const server = z.string().describe('The MCP server name from the available servers list.')
const paging = {
  cursor: z.string().optional().describe('Pass nextCursor from the previous result with the same query.'),
  limit: z.number().optional().describe('Maximum entries to show. Defaults to the configured page size.'),
}
export const searchArgs = z.strictObject({
  query: z.string().describe('Use the original request including domain, system and environment terms. Server descriptions and tool text are ranked together. English matches by stem or prefix, Chinese by consecutive characters.'),
  server: server.optional().describe('Restrict the search to this server. Omit to search all available servers.'),
  ...paging,
})
export const loadArgs = z.strictObject({
  server,
  query: z.string().optional().describe('Load tools matching words in their names, titles or descriptions. The server description does not count. Omit both query and tool to load all allowed tools.'),
  tool: z.string().optional().describe('Load this exact upstream tool and show its full argument schema by default. Takes precedence over query.'),
  detail: z.enum(['names', 'summary', 'full']).optional().describe('Show names, include descriptions (summary), or add argument schemas (full).'),
  ...paging,
})
export const callArgs = z.strictObject({
  server,
  tool: z.string().describe('The upstream tool name reported by mcp_load.'),
  arguments: z.record(z.string(), z.unknown()).describe('Arguments matching the reported schema. Pass {} for a tool with no arguments.'),
})
export const unloadArgs = z.strictObject({ server })
export const listArgs = z.strictObject({ server, cursor: z.string().optional().describe('The upstream nextCursor, if present.') })
export const readArgs = z.strictObject({ server, uri: z.string().describe('The exact resource URI on this server.') })

function define(name: string, description: string, schema: z.ZodObject): Tool {
  return { name, description, inputSchema: z.toJSONSchema(schema) as Tool['inputSchema'] }
}

export function managerTools(config: Config): Tool[] {
  const tools: Tool[] = []
  const names = enabledServers(config)
  const { loading, optimize } = config.settings
  const available = `Available MCP servers (including those not started yet)\n${names.map(name => `- ${name}`).join('\n')}`
  if (loading !== 'eager') {
    if (optimize.search) {
      tools.push(define('mcp_search',
        'Call this first to discover relevant MCP tools before assuming a capability is unavailable or falling back to a shell CLI (`gh`, `aws`, `kubectl`, `curl`, ...) or raw HTTP. '
        + "Pass the user's original natural-language request. Search does not load tools for this session. "
        + 'Use mcp_load({ server, tool }) on a hit, especially when it matched the server description. '
        + 'If nothing relevant matches, retry with different wording or inspect a likely server with mcp_load. Servers without a catalogue are reported as pending.\n'
        + available, searchArgs))
    }
    tools.push(
      define('mcp_load', (loading === 'lazy'
        ? 'Load tools for this session and return the server instructions. Use query to select matching tools, tool to request one schema, or omit both for the whole server. '
          + 'Loads accumulate. Pagination only limits the listing. Call selected tools with mcp_call.'
        : 'Add tools of one server to this session and return the server instructions. Use query to add matching tools, tool to add one tool and show its schema, or omit both to add the whole server. '
          + 'Loads accumulate. Pagination only limits the listing. The added tools join the tool list as mcp__<server>__<tool>; call them by that name.')
        + '\n' + available, loadArgs),
      ...(loading === 'lazy' ? [define('mcp_call', 'Invoke a tool loaded for this session. Use the server, tool name and argument schema from mcp_load.', callArgs)] : []),
      define('mcp_unload', 'Release this server and its tools and resources for this session. Other sessions keep their access.', unloadArgs),
    )
  }
  const access = loading === 'eager'
    ? `\n${available}`
    : ' First use mcp_load for this server in this session.'
  tools.push(
    define('list_mcp_resources', 'List one page of resources on an MCP server without reading them.' + access, listArgs),
    define('list_mcp_resource_templates', 'List one page of resource URI templates on an MCP server.' + access, listArgs),
    define('read_mcp_resource', 'Read a resource by URI when you need its contents.' + access, readArgs),
  )
  return tools
}
