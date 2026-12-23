#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { Admin } from './admin.js'
import { Manager } from './backend.js'
import { loadConfig, parseJson, paths, serverName, watchConfig } from './config.js'
import { createSession } from './protocol.js'
import { VERSION } from './version.js'

const help = `mcp-manager — 管理和调用 MCP 服务器

用法：
  mcp-manager stdio                      通过标准输入输出提供 MCP 服务
  mcp-manager http                       启动 MCP 服务和 Web 管理页
  mcp-manager list                       列出服务器
  mcp-manager get <名称>                 查看服务器配置和工具
  mcp-manager add <名称> <JSON>          添加服务器，或从文件读取
  mcp-manager edit <名称> <JSON>         替换服务器配置，或从文件读取
  mcp-manager remove <名称>              删除服务器
  mcp-manager enable <名称> <on|off>     启用或停用服务器
  mcp-manager probe <JSON>               探测尚未保存的服务器配置
  mcp-manager refresh [名称]             重新读取工具清单
  mcp-manager clear [名称]               清除工具目录缓存
  mcp-manager settings [JSON]            查看或替换程序设置
  mcp-manager instructions               输出可添加到 AGENTS.md 的说明

选项放在子命令后：
  --config <路径>    程序设置文件，默认 ~/.mcp-manager/config.json
  --mcp-config <路径> MCP 配置文件，默认 ~/.mcp-manager/mcp.json
  --host <地址>      本次 HTTP 监听地址
  --port <端口>      本次 HTTP 监听端口，0 表示随机端口`

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string' }, 'mcp-config': { type: 'string' },
      host: { type: 'string' }, port: { type: 'string' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  })
  const [command, ...args] = positionals
  if (values.version) return console.log(VERSION)
  const files = paths(values.config, values['mcp-config'])
  if (values.help || command === undefined || command === 'help') return console.log(help)
  if (command === 'instructions') return console.log(instructions())
  const initial = loadConfig(files)
  if (command === 'http' || command === 'stdio') return serve(command, initial, files, values)
  return manage(command, args, initial, files)
}

async function serve(command: string, initial: ReturnType<typeof loadConfig>, files: ReturnType<typeof paths>,
  values: { host?: string; port?: string }) {
  const manager = new Manager(initial, `${files.mcp}.sqlite`)
  interface Session {
    id: string
    server: ReturnType<typeof createSession>['server']
    dispose: () => void
    cleanup: () => void
    transport?: StreamableHTTPServerTransport
  }
  const sessions = new Map<string, Session>()
  const create = (cleanup: () => void = () => {}): Session => {
    const session = createSession(manager)
    const id = randomUUID()
    const entry = { ...session, cleanup, id }
    sessions.set(id, entry)
    return entry
  }
  const dispose = (id: string) => {
    const entry = sessions.get(id)
    sessions.delete(id)
    entry?.dispose()
    entry?.cleanup()
  }
  try {
    const admin = new Admin(files, manager)
    const watching = watch(admin)
    if (command === 'stdio') {
      const entry = create(() => process.exit())
      const transport = new StdioServerTransport()
      // A closed stdin means the client is gone: release loaded upstreams and exit.
      // The SDK transport only watches stdin for data and errors, not for end, so a loaded
      // upstream process would otherwise keep this process alive after the client disconnects.
      transport.onclose = () => dispose(entry.id)
      process.stdin.on('end', () => dispose(entry.id))
      await entry.server.connect(transport)
      return
    }
    const http = createServer(async (request, response) => {
      try {
        const url = new URL(request.url ?? '/', 'http://localhost')
        if (url.pathname === '/mcp') return await mcp(request, response)
        if (url.pathname.startsWith('/api/')) return await api(request, response, url.pathname.slice(5))
        return await staticFile(url.pathname, response)
      } catch (error) {
        if (!response.headersSent) {
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ error: message(error) }))
        }
      }
    })
    const mcp = async (request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => {
      const id = request.headers['mcp-session-id']
      const sid = Array.isArray(id) ? id[0] : id
      const existing = sid ? sessions.get(sid) : undefined
      if (existing) return existing.transport!.handleRequest(request, response)
      if (sid) { response.writeHead(404).end(); return }
      const entry = create()
      let initialized = false
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => entry.id,
        onsessioninitialized: () => { initialized = true },
        onsessionclosed: () => dispose(entry.id),
      })
      entry.transport = transport
      transport.onclose = () => dispose(entry.id)
      await entry.server.connect(transport)
      await transport.handleRequest(request, response)
      // A request that never initializes leaves no session behind.
      if (!initialized) dispose(entry.id)
    }
    const api = async (request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse,
      action: string) => {
      response.setHeader('cache-control', 'no-store')
      if (request.method === 'GET' && action === 'state') return json(response, admin.state())
      if (request.method === 'POST' && ['get', 'put', 'remove', 'enable', 'settings', 'probe', 'refresh', 'clear'].includes(action)) {
        const body = await requestBody(request)
        return json(response, await admin.action(action, body))
      }
      response.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: '接口不存在' }))
    }
    const staticFile = async (pathname: string, response: import('node:http').ServerResponse) => {
      const target = pathname === '/' ? '/index.html' : pathname
      if (!/^\/[a-z0-9.-]+\.(html|js|css|svg)$/.test(target)) { response.writeHead(404).end(); return }
      try {
        const body = await readFile(new URL(`../web${target}`, import.meta.url))
        response.writeHead(200, { 'content-type': mediaType(target), 'x-content-type-options': 'nosniff' })
        response.end(body)
      } catch { response.writeHead(404).end() }
    }
    const address = {
      host: values.host ?? initial.settings.host,
      port: values.port === undefined ? initial.settings.port : port(values.port),
    }
   await new Promise<void>((resolve, reject) => {
      http.once('error', reject)
      http.listen(address.port, address.host, () => {
        const bound = http.address()
        const port = typeof bound === 'object' && bound ? bound.port : address.port
        console.error(`mcp-manager 已启动：http://${address.host}:${port}/mcp`)
        console.error(`Web 管理页：http://${address.host}:${port}/`)
        resolve()
      })
    })
    let stopping = false
    const stop = () => {
      if (stopping) return
      stopping = true
      watching()
      http.close()
      for (const id of [...sessions.keys()]) dispose(id)
      void manager.close().finally(() => process.exit())
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
  } catch (error) {
    console.error(message(error))
    process.exitCode = 1
  }
}

function watch(admin: Admin) {
  return watchConfig(admin.files, () => admin.config(), next => admin.changed(next), error => admin.report(error))
}

function port(value: string) {
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isInteger(number) || number > 65535) throw new Error('端口须为 0 到 65535 的整数')
  return number
}

function mediaType(path: string) {
  return { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' }[path.slice(path.lastIndexOf('.'))]
}

async function requestBody(request: import('node:http').IncomingMessage) {
  let text = ''
  for await (const chunk of request) {
    text += chunk
    if (text.length > 2_000_000) throw new Error('请求内容过大')
  }
  return text ? parseJson(text) : {}
}

function json(response: import('node:http').ServerResponse, value: unknown, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}

function message(error: unknown) { return error instanceof Error ? error.message : String(error) }

function instructions() {
  return `## MCP tools via mcp-manager
External services are available through the \`mcp-manager\` MCP server. Its upstream tools are not listed individually.
- Before using a shell CLI (\`gh\`, \`aws\`, \`kubectl\`, \`curl\`, ...) or a raw HTTP API for an external service, call \`mcp_search\` with the task and the service name.
- Call the tool it returns: \`mcp_load({ server, tool })\` to load its schema, then \`mcp_call\` with the same names. With \`"loading": "dynamic"\`, the loaded tools appear in the tool list as \`mcp__<server>__<tool>\`: call them by that name instead.
- If nothing relevant comes back, retry with different wording or inspect a likely server with \`mcp_load\`.
- Resources and instructions: after loading a server, use \`list_mcp_resources\`, \`list_mcp_resource_templates\`, and \`read_mcp_resource\` when you need its documents.`
}

async function manage(command: string, args: string[], initial: ReturnType<typeof loadConfig>, files: ReturnType<typeof paths>) {
  const manager = new Manager(initial, `${files.mcp}.sqlite`)
  const admin = new Admin(files, manager)
  try {
    if (command === 'list') {
      const { servers } = admin.state()
      console.log(servers.length ? servers.map(server =>
        `${server.enabled ? 'on ' : 'off'} ${server.name} ${server.type} ${server.description}`).join('\n') : '还没有 MCP 服务器')
    } else if (command === 'get') {
      console.log(JSON.stringify(await admin.action('get', { name: required(args[0]) }), null, 2))
    } else if (command === 'add' || command === 'edit') {
      console.log(JSON.stringify(await admin.action('put', {
        name: required(args[0]), ...(command === 'edit' ? { previous: args[0] } : {}), config: await configInput(args[1]),
      }), null, 2))
    } else if (command === 'remove') {
      console.log(JSON.stringify(await admin.action('remove', { name: required(args[0]) }), null, 2))
    } else if (command === 'enable') {
      const state = required(args[1])
      if (state !== 'on' && state !== 'off') throw new Error('状态请写 on 或 off')
      console.log(JSON.stringify(await admin.action('enable', { name: required(args[0]), enabled: state === 'on' }), null, 2))
    } else if (command === 'probe') {
      console.log(JSON.stringify(await admin.action('probe', { config: await configInput(args[0]) }), null, 2))
    } else if (command === 'refresh' || command === 'clear') {
      console.log(JSON.stringify(await admin.action(command, { name: args[0] }), null, 2))
    } else if (command === 'settings') {
      if (args.length === 0) console.log(JSON.stringify(initial.settings, null, 2))
      else console.log(JSON.stringify(await admin.action('settings', await configInput(args[0])), null, 2))
    } else {
      throw new Error(`不认识的命令 ${command}，请运行 mcp-manager --help`)
    }
  } finally {
    await manager.close()
  }
}

function required(value: string | undefined) {
  if (value === undefined || value === '') throw new Error('缺少服务器名称，请运行 mcp-manager --help')
  return serverName(value)
}

async function configInput(value: string | undefined) {
  if (value === undefined || value === '') throw new Error('缺少 JSON 或以 @ 开头的文件路径')
  if (value.startsWith('@')) return parseJson(await (await import('node:fs/promises')).readFile(resolve(value.slice(1)), 'utf8'))
  return parseJson(value)
}

main().catch(error => { console.error(message(error)); process.exitCode = 1 })
