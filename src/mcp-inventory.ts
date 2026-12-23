/**
 * The on-demand MCP inventory the plugin contributes to the system prompt.
 *
 * Under `dynamic`/`lazy` no server's tools are in the request until a session
 * loads one, so a model that was never told the names cannot load anything.
 * This section is that name list: one line per allowed row, registered at the
 * position the harness reserves for MCP server context (`MCP_SERVERS`, shared
 * with the instructions a mounted server contributes).
 *
 * Two rules keep it affordable. It never reports load state — that would
 * rewrite the system prompt on every `mcp_load` and invalidate the whole
 * request prefix, which costs far more than the lines it would add. And it
 * lists server names only, never row descriptions — descriptions stay out of
 * the system prompt and are used exclusively by `mcp_search` and proactive
 * tool matching.
 *
 * @module dsh-mcp-manager/mcp-inventory
 */

/** One allowed MCP row as the inventory renders it. */
export interface McpInventoryRow {
  /** The `serverName` the model passes to `mcp_load`. */
  readonly name: string
}

/**
 * The usage lines for one on-demand mode.
 *
 * They have to name only the tools that actually exist in that mode:
 * `mcp_search` is registered only while the search setting is on, and
 * `mcp_call` exists only under `lazy`, so the model is never sent after a tool
 * it cannot call.
 * @param mode - the on-demand loading mode the instruction must match.
 * @param search - whether this deployment also registers `mcp_search`.
 * @returns guidance lines naming the tools that actually exist in that mode.
 */
function instruction(mode: 'dynamic' | 'lazy', search: boolean): string {
  const header = 'MCP servers available on demand (their tools are NOT listed individually until loaded):'
  if (search) {
    const discovery = 'Before assuming a capability is unavailable — or falling back to a shell CLI '
      + '(`gh`, `aws`, `kubectl`, `curl`, ...) or raw HTTP for an external service — call `mcp_search` first '
      + 'with the user\'s original natural-language request (keep domain, system, and environment terms rather '
      + 'than reducing it to one vague keyword), and prefer the MCP tool it finds. If a first query returns '
      + 'nothing relevant, retry with different wording, or call `mcp_load` with a likely server name below '
      + 'to inspect its tools before concluding no tool exists.'
    const loading = mode === 'lazy'
      ? 'Call `mcp_load` with a server name below to list its tools — pass `tool` for one tool and its '
        + 'argument schema, or `query` to load only what matches — then `mcp_call` to invoke one, and '
        + '`mcp_unload` with the same name to release it again.'
      : 'Call `mcp_load` with a server name below to add its tools to this session — pass `tool` for one tool '
        + 'and its argument schema, or `query` to add only what matches — and `mcp_unload` with the same name '
        + 'to release it again.'
    return `${header}\n${discovery}\n${loading}`
  }
  const checkFirst = 'Before assuming a capability is unavailable — or falling back to a shell CLI '
    + '(`gh`, `aws`, `kubectl`, `curl`, ...) or raw HTTP for an external service — check whether one of the '
    + 'servers below provides it and prefer the MCP tool.'
  const loading = mode === 'lazy'
    ? 'Call `mcp_load` with a server name below to list its tools — pass `query` with the user\'s '
      + 'natural-language request or keywords to load only what matches, `tool` for one tool and its argument '
      + 'schema, or omit both to inspect all of that server\'s tools — then `mcp_call` to invoke one, and '
      + '`mcp_unload` with the same name to release it again.'
    : 'Call `mcp_load` with a server name below to add its tools to this session — pass `query` with the '
      + 'user\'s natural-language request or keywords to add only what matches, `tool` for one tool and its '
      + 'argument schema, or omit both to inspect all of that server\'s tools — and `mcp_unload` with the same '
      + 'name to release it again.'
  return `${header}\n${checkFirst} ${loading}`
}

/**
 * Render the on-demand MCP inventory for the system prompt.
 *
 * Rows are listed in listing order and deduplicated by name, because
 * `mcp_load` resolves a name to one server and two identically named lines
 * would offer the model a choice it cannot make. Only server names are emitted;
 * row descriptions never enter the system prompt.
 * @param rows - every server this deployment allows a session to load.
 * @param mode - the on-demand mode whose tools the instruction names.
 * @param search - whether the deployment also registers `mcp_search`.
 * @returns the section text, or an empty string when nothing may be loaded,
 *   which contributes no section at all.
 */
export function renderMcpInventory(
  rows: readonly McpInventoryRow[],
  mode: 'dynamic' | 'lazy',
  search = false,
): string {
  if (rows.length === 0) return ''
  const lines: string[] = [instruction(mode, search)]
  const seen = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.name)) continue
    seen.add(row.name)
    lines.push(`- ${row.name}`)
  }
  return lines.join('\n')
}
