import { basename } from 'node:path'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { Manager } from './backend.js'
import { identity } from './catalog.js'
import { editServers, loadConfig, parseServer, serverName, writeSettings } from './config.js'
import type { Paths } from './config.js'
import type { Config, ServerConfig, Settings } from './model.js'
import { estimateToolTokens } from './mcp-tokens.js'
import { visibleTools } from './visibility.js'

export interface ToolInfo {
  name: string
  title?: string
  description?: string
  visible: boolean
  tokens: number
  annotations?: Tool['annotations']
}

export interface ServerInfo {
  name: string
  type: 'stdio' | 'streamable-http'
  enabled: boolean
  description: string
  connected: boolean
  count: number | null
  total: number | null
  tokens: number | null
  fetchedAt?: number
  /** 服务端正在后台读取这台服务器的工具目录。 */
  refreshing?: boolean
}

export interface State {
  settings: Settings
  servers: ServerInfo[]
  error?: string
}

/** Every management entry point shares these operations and the Manager they update. */
export class Admin {
  private warning = ''
  private refreshing = new Set<string>()

  constructor(readonly files: Paths, readonly manager: Manager) {}

  config(): Config { return this.manager.config() }

  state(): State {
    const config = this.config()
    const servers: ServerInfo[] = []
    for (const [name, server] of Object.entries(config.servers)) {
      const cached = this.manager.cached(name)
      const visible = cached ? visibleTools(cached.tools, server, config.settings) : []
      servers.push({
        name, type: server.type, enabled: server.enabled !== false,
        description: server.description ?? '', connected: this.manager.connected(name),
        count: cached ? visible.length : null, total: cached ? cached.tools.length : null,
        tokens: cached ? visible.reduce((sum, tool) => sum + estimateToolTokens(tool), 0) : null,
        ...(cached ? { fetchedAt: cached.fetchedAt } : {}),
        ...(this.refreshing.has(name) ? { refreshing: true } : {}),
      })
    }
    return { settings: config.settings, servers, ...(this.warning ? { error: this.warning } : {}) }
  }

  tools(name: string, tools?: readonly Tool[]) {
    const config = this.config()
    const server = config.servers[name]
    if (!server) throw new Error(`找不到服务器 ${name}`)
    const visible = new Set(visibleTools(tools ?? this.manager.cached(name)?.tools ?? [], server, config.settings).map(tool => tool.name))
    return (tools ?? this.manager.cached(name)?.tools ?? []).map(tool => ({
      name: tool.name, ...(tool.title === undefined ? {} : { title: tool.title }),
      ...(tool.description === undefined ? {} : { description: tool.description }),
      visible: visible.has(tool.name), tokens: estimateToolTokens(tool),
      ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
    })) satisfies ToolInfo[]
  }

  async get(name: string) {
    serverName(name)
    this.manager.config().servers[name] ?? (() => { throw new Error(`找不到服务器 ${name}`) })()
    return { config: this.manager.config().servers[name]!, tools: this.tools(name) }
  }

  put(input: unknown) {
    const body = input as { name?: unknown; previous?: unknown; config?: unknown }
    const name = serverName(body.name)
    const config = parseServer(body.config)
    const previous = body.previous === undefined ? undefined : serverName(body.previous)
    editServers(this.files, servers => {
      if (previous === undefined ? servers[name] !== undefined : !servers[previous]) {
        throw new Error(previous === undefined ? `${name} 已存在，请使用其他名称` : `找不到服务器 ${previous}`)
      }
      if (previous !== undefined && previous !== name && servers[name]) throw new Error(`${name} 已存在，请使用其他名称`)
      if (previous !== undefined && previous !== name) delete servers[previous]
      servers[name] = config
    })
    this.reload()
    if (config.enabled !== false) this.refreshInBackground(name)
    return { ok: true }
  }

  remove(input: unknown) {
    const name = serverName((input as { name?: unknown }).name)
    editServers(this.files, servers => {
      if (!servers[name]) throw new Error(`找不到服务器 ${name}`)
      delete servers[name]
    })
    this.reload()
    this.manager.clear(name)
    return { ok: true }
  }

  enable(input: unknown) {
    const body = input as { name?: unknown; enabled?: unknown }
    const name = serverName(body.name)
    if (typeof body.enabled !== 'boolean') throw new Error('enabled 必须是布尔值')
    editServers(this.files, servers => {
      if (!servers[name]) throw new Error(`找不到服务器 ${name}`)
      servers[name] = { ...servers[name]!, enabled: body.enabled as boolean }
    })
    this.reload()
    if (body.enabled) this.refreshInBackground(name)
    return { ok: true }
  }

  settings(input: unknown) {
    const before = this.manager.config().settings
    writeSettings(this.files, input)
    this.reload()
    return { ok: true, restart: !sameListener(before, this.config().settings) }
  }

  async probe(input: unknown) {
    const config = parseServer((input as { config?: unknown }).config)
    const discovery = await this.manager.probe(config)
    return { tools: this.toolsOf(config, discovery.tools) }
  }

  async refresh(input: unknown = {}) {
    const name = (input as { name?: unknown }).name
    if (name !== undefined && name !== '') {
      const key = serverName(name)
      if (!this.config().servers[key]) throw new Error(`找不到服务器 ${key}`)
      await this.manager.refresh(key, { allowDisabled: true })
    } else {
      for (const key of Object.keys(this.config().servers)) {
        try { await this.manager.refresh(key, { allowDisabled: true }) }
        catch (error) { this.warning = `${key} 刷新失败，${(error as Error).message}` }
      }
    }
    return { ok: true }
  }

  clear(input: unknown = {}) {
    const name = (input as { name?: unknown }).name
    if (name !== undefined && name !== '') this.manager.clear(serverName(name))
    else this.manager.clear()
    return { ok: true }
  }

  report(error?: string) { this.warning = error ?? '' }

  /** A configuration replaced from disk. Load what was added, re-enabled or reconnected. */
  changed(next: Config) {
    const previous = this.config()
    this.manager.update(next)
    for (const [name, spec] of Object.entries(next.servers)) {
      const before = previous.servers[name]
      if (spec.enabled !== false && (!before || before.enabled === false || identity(before) !== identity(spec))) {
        this.refreshInBackground(name)
      }
    }
  }

  async action(name: string, input: unknown) {
    const value = input === undefined ? {} : input
    const result = await (this.operations as Record<string, (input: unknown) => unknown>)[name]?.(value)
    if (result === undefined) throw new Error(`不支持的操作 ${name}`)
    return result
  }

  private toolsOf(config: ServerConfig, tools: readonly Tool[]) {
    const settings = this.config().settings
    const visible = new Set(visibleTools(tools, config, settings).map(tool => tool.name))
    return tools.map(tool => ({
      name: tool.name, ...(tool.title === undefined ? {} : { title: tool.title }),
      ...(tool.description === undefined ? {} : { description: tool.description }),
      visible: visible.has(tool.name), tokens: estimateToolTokens(tool),
      ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
    })) satisfies ToolInfo[]
  }

  private operations: Record<string, (input: unknown) => unknown> = {
    get: input => this.get(serverName((input as { name?: unknown }).name)),
    put: input => this.put(input),
    remove: input => this.remove(input),
    enable: input => this.enable(input),
    settings: input => this.settings(input),
    probe: input => this.probe(input),
    refresh: input => this.refresh(input),
    clear: input => this.clear(input),
  }

  private reload() {
    try {
      const next = loadConfig(this.files)
      this.manager.update(next)
      this.warning = ''
    } catch (error) { this.warning = (error as Error).message }
  }

  private async refreshInBackground(name: string) {
    this.refreshing.add(name)
    try { await this.manager.refresh(name, { allowDisabled: true }) }
    catch (error) {
      this.warning = `${basename(name)} 刷新失败，${(error as Error).message}`
      this.manager.config()
    } finally { this.refreshing.delete(name) }
  }
}

function sameListener(previous: Settings, next: Settings) {
  return previous.host === next.host && previous.port === next.port
}
