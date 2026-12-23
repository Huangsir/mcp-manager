import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { filterMcpTools, parseMcpToolFilter } from './mcp-tool-filter.js'
import { applyAnnotationPolicy } from './mcp-optimize.js'
import type { ServerConfig, Settings } from './model.js'

export function visibleTools(tools: readonly Tool[], config: ServerConfig, settings: Settings): Tool[] {
  const filtered = filterMcpTools(tools, parseMcpToolFilter(config.tools))
  return [...applyAnnotationPolicy(filtered.visible, settings.optimize).visible]
}
