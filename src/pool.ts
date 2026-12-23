import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ErrorCode, McpError, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Discovery, ServerConfig, Upstream } from './model.js'
import { VERSION } from './version.js'

function failure(stage: string, error: unknown): Error {
  // SDK transport errors may include the URL, response body or spawn arguments.
  if (error instanceof StreamableHTTPError && error.code && error.code > 0) return new Error(`${stage}失败（HTTP ${error.code}）`)
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) return new Error(`${stage}超时`)
  if (error instanceof McpError && error.code === ErrorCode.ConnectionClosed) return new Error(`${stage}失败，上游已断开连接`)
  if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return new Error(`${stage}失败，请检查命令和工作目录是否存在`)
  return new Error(`${stage}失败，请检查上游服务和连接配置`)
}

function requestError(error: unknown, spec: ServerConfig): Error {
  if (!(error instanceof Error) || error instanceof StreamableHTTPError) return failure('上游请求', error)
  // Preserve the caller's own errors (e.g. tool selection) without exposing credentials.
  const values = spec.type === 'stdio'
    ? [...Object.values(spec.env ?? {}), ...spec.args ?? []]
    : [spec.url, ...Object.values(spec.headers ?? {}), ...new URL(spec.url).searchParams.values()]
  let text = error.message
  for (const value of values) {
    if (value) text = text.replaceAll(value, '[redacted]')
    const token = /^(?:Bearer|Basic)\s+(.+)$/i.exec(value)?.[1]
    if (token) text = text.replaceAll(token, '[redacted]')
  }
  return new Error(text)
}

async function list(client: Client, remote: boolean): Promise<Discovery> {
  const result: Discovery = { tools: [], instructions: client.getInstructions() ?? '' }
  if (!client.getServerCapabilities()?.tools) return result
  const names = new Set<string>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor })
    for (const tool of page.tools) {
      if (!names.has(tool.name)) result.tools.push(tool)
      names.add(tool.name)
    }
    const ttl = page.ttlMs
    if (remote && typeof ttl === 'number' && Number.isFinite(ttl) && ttl >= 0) {
      result.ttlMs = Math.min(ttl, result.ttlMs ?? ttl)
    }
    cursor = page.nextCursor
    if (cursor === undefined) break
    if (cursors.has(cursor) || cursors.size >= 511) throw new Error('上游工具列表分页异常')
    cursors.add(cursor)
  } while (true)
  return result
}

/** One transport, including its initial handshake and serialized tool-list reads. */
export class Connection implements Upstream {
  readonly client = new Client({ name: 'mcp-manager', version: VERSION })
  readonly spec: ServerConfig
  discovery!: Discovery
  ready: Promise<Discovery>
  active = 0
  idleSince = Date.now()
  timer?: NodeJS.Timeout
  private closing?: Promise<void>

  constructor(spec: ServerConfig, changed: () => void, disconnected: () => void) {
    this.spec = spec
    this.client.onclose = disconnected
    this.client.setNotificationHandler(ToolListChangedNotificationSchema, async () => changed())
    this.ready = this.connect()
  }

  private async connect(): Promise<Discovery> {
    const spec = this.spec
    try {
      const transport = spec.type === 'stdio'
        // Same as the plugin: inherit the manager's environment, then apply the configured values.
        ? new StdioClientTransport({ command: spec.command, args: spec.args, env: { ...process.env, ...spec.env } as Record<string, string>, cwd: spec.cwd || undefined, stderr: 'ignore' })
        : new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers: spec.headers } })
      await this.client.connect(transport)
    } catch (error) {
      throw failure('连接上游', error)
    }
    return this.read()
  }

  private async read(): Promise<Discovery> {
    try {
      this.discovery = await list(this.client, this.spec.type === 'streamable-http')
      return this.discovery
    } catch (error) {
      throw failure('读取上游工具列表', error)
    }
  }

  relist(): Promise<Discovery> {
    const pending = this.ready.then(() => this.read())
    // A transient refresh failure leaves the last complete list usable.
    const previous = this.ready
    this.ready = pending.catch(() => previous)
    return pending
  }

  async run<T>(operation: (upstream: Upstream) => Promise<T>): Promise<T> {
    try {
      return await operation(this)
    } catch (error) {
      throw requestError(error, this.spec)
    }
  }

  close(): Promise<void> {
    return this.closing ??= this.disconnect()
  }

  private async disconnect(): Promise<void> {
    clearTimeout(this.timer)
    const transport = this.client.transport
    if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
      // Bound the best-effort DELETE even when the remote server has stopped responding.
      const timer = setTimeout(() => void this.client.close(), 2000).unref()
      await transport.terminateSession().catch(() => {})
      clearTimeout(timer)
    }
    await this.client.close().catch(() => {})
  }
}
