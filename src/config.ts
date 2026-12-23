import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { parseMcpOptimizeFlags } from './mcp-optimize.js'
import type { Config, ServerConfig, Settings } from './model.js'

export interface Paths {
  config: string
  mcp: string
}

export function paths(config?: string, mcp?: string): Paths {
  const home = join(homedir(), '.mcp-manager')
  const result = { config: resolve(config ?? join(home, 'config.json')), mcp: resolve(mcp ?? join(home, 'mcp.json')) }
  if (result.config === result.mcp) throw new Error('程序和 MCP 服务器需要两个不同的配置文件')
  return result
}

const lifecycle = z.object({
  mode: z.enum(['idle', 'per-call', 'keep-alive']),
  idleTimeoutSec: z.int().positive(),
})

const settingsSchema = z.object({
  host: z.string().trim().min(1).default('127.0.0.1'),
  port: z.int().min(0).max(65535).default(3333),
  loading: z.enum(['lazy', 'dynamic', 'eager']).default('lazy'),
  lifecycle: lifecycle.partial().prefault({}).transform(value => ({
    mode: value.mode ?? 'idle', idleTimeoutSec: value.idleTimeoutSec ?? 300,
  })),
  optimize: z.unknown().optional().transform(parseMcpOptimizeFlags),
})

const options = {
  enabled: z.boolean().optional(),
  description: z.string().optional(),
  tools: z.array(z.string()).optional(),
  lifecycle: lifecycle.partial().optional(),
}
const strings = z.record(z.string(), z.string())
const serverSchema = z.discriminatedUnion('type', [
  z.object({ ...options, type: z.literal('stdio'), command: z.string().trim().min(1),
    args: z.array(z.string()).optional(), env: strings.optional(), cwd: z.string().optional() }),
  z.object({ ...options, type: z.literal('streamable-http'), url: z.url({ protocol: /^https?$/ }), headers: strings.optional() }),
])

export function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('需要一个 JSON 对象')
  return input as Record<string, unknown>
}

export function parseJson(text: string): unknown {
  // Native JSON parse errors may contain a snippet of a header or environment variable.
  try { return JSON.parse(text) } catch { throw new Error('JSON 格式不正确，请检查引号、逗号和括号') }
}

export function parseSettings(value: unknown): Settings {
  const result = settingsSchema.safeParse(value)
  if (!result.success) throw new Error(`程序配置无效，请检查 ${result.error.issues[0].path.join('.') || 'JSON 对象'}`)
  return result.data
}

export function serverName(input: unknown): string {
  if (typeof input !== 'string' || !input.trim() || /[\r\n\0]/.test(input)) throw new Error('请填写单行服务器名称')
  return input.trim()
}

export function parseServer(value: unknown): ServerConfig {
  const input = record(value)
  let type = input.type ?? ('command' in input ? 'stdio' : 'streamable-http')
  if (type === 'http') type = 'streamable-http'
  const result = serverSchema.safeParse({ ...input, type })
  if (!result.success) {
    const key = result.error.issues[0].path[0]
    if (key === 'command') throw new Error('stdio 需要填写 command')
    if (key === 'url') throw new Error('请填写完整的 HTTP 或 HTTPS 地址')
    throw new Error(`服务器配置无效，请检查 ${String(key ?? 'type')}`)
  }
  return result.data
}

function read(path: string, initial: unknown) {
  try { return record(parseJson(readFileSync(path, 'utf8'))) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return record(initial)
    throw new Error(`${basename(path)} 读取失败，${(error as Error).message}`)
  }
}

function write(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${randomUUID()}.tmp`
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  renameSync(temp, path)
}

function readServers(path: string) {
  const json = read(path, { mcpServers: {} })
  const servers = Object.create(null) as Config['servers']
  for (const [key, value] of Object.entries(record(json.mcpServers))) {
    const name = serverName(key)
    if (name !== key) throw new Error(`服务器名不能以空格开头或结尾，请检查 ${basename(path)}`)
    try { servers[name] = parseServer(value) }
    catch (error) { throw new Error(`${basename(path)} 中的 ${name} 配置无效，${(error as Error).message}`) }
  }
  return servers
}

export function loadConfig(files: Paths): Config {
  return { settings: parseSettings(read(files.config, {})), servers: readServers(files.mcp) }
}

export function writeSettings(files: Paths, value: unknown) {
  write(files.config, parseSettings(value))
}

export function editServers(files: Paths, edit: (servers: Config['servers']) => void) {
  const servers = readServers(files.mcp)
  edit(servers)
  write(files.mcp, { mcpServers: servers })
}

// Watch the paths, including files that do not yet exist or are atomically replaced.
export function watchConfig(files: Paths, current: () => Config, update: (next: Config) => void,
  report: (error?: string) => void) {
  const reload = () => {
    try {
      const next = loadConfig(files)
      if (isDeepStrictEqual(next, current())) return
      update(next)
      report()
    } catch (error) { report((error as Error).message) }
  }
  for (const path of Object.values(files)) watchFile(path, { interval: 200, persistent: false }, reload)
  return () => {
    for (const path of Object.values(files)) unwatchFile(path, reload)
  }
}
