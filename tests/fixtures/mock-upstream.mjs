#!/usr/bin/env node
/**
 * 集成测试用的小型 MCP 上游，只有两种运行方式：
 *
 * - stdio：由被测的 mcp-manager 按配置启动
 *   `node mock-upstream.mjs --name <名称> [--pid-file <路径>] [--tools echo,add]`
 * - Streamable HTTP：由测试进程在回环地址的随机端口上启动
 *   `startHttpUpstream({ name, token, tools })`
 *
 * 它发布固定的几个工具、一份资源和一个资源模板，写入调用方指定的 pid 文件，
 * 除此之外不读写任何文件。
 */
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  CallToolRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

export const ALL_TOOLS = Object.freeze(['echo', 'add', 'describe_env', 'fail', 'wipe'])

const NAMING_URI = 'memo://spec/naming'
const ITEM_TEMPLATE = 'memo://items/{id}'

const OBJECT = { type: 'object', properties: {}, additionalProperties: false }

/** 每个工具的说明、参数定义和行为标注。 */
const DEFINITIONS = {
  echo: {
    description: 'Echo a text back, prefixed with the upstream name.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Text to send back.' } },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  add: {
    description: 'Add two integers.',
    inputSchema: {
      type: 'object',
      properties: { a: { type: 'integer' }, b: { type: 'integer' } },
      required: ['a', 'b'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  describe_env: {
    description: 'Report the MOCK_LABEL and MOCK_PARENT environment variables and the working directory.',
    inputSchema: OBJECT,
  },
  fail: {
    description: 'Always answer with a tool error.',
    inputSchema: OBJECT,
  },
  wipe: {
    description: 'Delete every record.',
    inputSchema: OBJECT,
    annotations: { destructiveHint: true },
  },
}

/** 一组工具的 tools/list 定义，顺序与传入顺序一致。 */
export function toolDefinitions(names = ALL_TOOLS) {
  return names.map(name => {
    const definition = DEFINITIONS[name]
    if (definition === undefined) throw new Error(`mock upstream: unknown tool "${name}"`)
    return { name, description: definition.description, inputSchema: definition.inputSchema, ...definition.annotations }
  })
}

const text = value => [{ type: 'text', text: value }]

/** 调用其中一个工具，返回 MCP 的 CallToolResult。 */
export function callTool(name, tool, args) {
  switch (tool) {
    case 'echo':
      return { content: text(`echo:${name}:${String(args.text ?? '')}`) }
    case 'add':
      return { content: text(String(Number(args.a) + Number(args.b))) }
    case 'describe_env':
      // label 来自服务器配置的 env；parent 只有在管理进程把自己的环境传给上游时才有值。
      return { content: text(JSON.stringify({ label: process.env.MOCK_LABEL ?? null, parent: process.env.MOCK_PARENT ?? null, cwd: process.cwd() })) }
    case 'fail':
      return { isError: true, content: text(`upstream failure in ${name}`) }
    case 'wipe':
      return { content: text(`wiped ${name}`) }
    default:
      return { isError: true, content: text(`mock upstream "${name}" publishes no tool "${tool}"`) }
  }
}

/** 读取其中一个资源，非认得的 URI 返回 null（由调用方转成协议错误）。 */
export function readResource(name, uri) {
  if (uri === NAMING_URI) return { uri, mimeType: 'text/plain', text: `naming spec v1 for ${name}` }
  const item = /^memo:\/\/items\/([^/]+)$/.exec(uri)
  if (item !== null) return { uri, mimeType: 'text/plain', text: `item ${item[1]} of ${name}` }
  return null
}

/**
 * 建一个低层 MCP Server：工具、资源、模板和初始化说明都由这里给出。
 * @param options.name - 上游名称，进入说明、资源和工具结果。
 * @param options.tools - 发布哪些工具。
 */
export function createUpstream({ name, tools = ALL_TOOLS }) {
  const server = new Server(
    { name: `mock-upstream-${name}`, version: '0.0.0' },
    {
      capabilities: { tools: {}, resources: {} },
      instructions: `Mock upstream "${name}". Read ${NAMING_URI} before uploading files.`,
    },
  )
  const published = toolDefinitions(tools)
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: published }))
  server.setRequestHandler(CallToolRequestSchema, async request => callTool(name, request.params.name, request.params.arguments ?? {}))
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      { uri: NAMING_URI, name: 'naming-spec', title: `Naming spec of ${name}`, mimeType: 'text/plain' },
    ],
  }))
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
    resourceTemplates: [{ uriTemplate: ITEM_TEMPLATE, name: 'item', mimeType: 'text/plain' }],
  }))
  server.setRequestHandler(ReadResourceRequestSchema, async request => {
    const contents = readResource(name, request.params.uri)
    if (contents === null) throw new Error(`mock upstream "${name}" has no resource ${request.params.uri}`)
    return { contents: [contents] }
  })
  return server
}

/**
 * 在测试进程内启动一个 Streamable HTTP 上游，监听 127.0.0.1 的随机端口。
 * POST 必须带上 `Authorization: Bearer <token>`，用来确认 mcp-manager 传了 headers。
 * @param options.name - 上游名称。
 * @param options.token - 必须出现在 Authorization 头里的令牌。
 * @param options.tools - 发布哪些工具。
 * @returns 监听地址、计数（初始化次数、当前打开的会话数）和关闭函数。
 */
export async function startHttpUpstream({ name, token, tools = ALL_TOOLS }) {
  const sessions = new Map()
  const counters = { initializations: 0, openSessions: 0 }
  const httpServer = createServer(async (req, res) => {
    try {
      if ((req.url ?? '').split('?')[0] !== '/mcp') {
        res.writeHead(404).end()
        return
      }
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401).end()
        return
      }
      const sessionId = req.headers['mcp-session-id']
      let session = sessionId === undefined ? undefined : sessions.get(sessionId)
      if (sessionId !== undefined && session === undefined) {
        res.writeHead(404).end()
        return
      }
      if (session === undefined) {
        if (req.method !== 'POST') {
          res.writeHead(400).end()
          return
        }
        const holder = {}
        const server = createUpstream({ name, tools })
        // 会话回调只能经构造参数传入，事后赋值不会生效。
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: id => {
            counters.initializations += 1
            counters.openSessions += 1
            sessions.set(id, holder)
          },
          onsessionclosed: id => {
            if (sessions.delete(id)) counters.openSessions -= 1
          },
        })
        Object.assign(holder, { server, transport })
        session = holder
        await server.connect(transport)
      }
      await session.transport.handleRequest(req, res)
    } catch (error) {
      res.writeHead(500).end(String(error))
    }
  })
  await new Promise(resolve => { httpServer.listen(0, '127.0.0.1', resolve) })
  const { port } = httpServer.address()
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    counters,
    async close() {
      await Promise.all([...sessions.values()].map(session => session.server.close().catch(() => {})))
      sessions.clear()
      // 客户端可能留着 keep-alive 连接，直接断开，关闭不必等它们超时。
      httpServer.closeAllConnections()
      await new Promise(resolve => { httpServer.close(resolve) })
    },
  }
}

function argumentValue(args, flag) {
  const index = args.indexOf(flag)
  return index < 0 ? undefined : args[index + 1]
}

/** 以 stdio 方式运行，直到标准输入结束或收到终止信号。 */
async function runStdio(args) {
  const name = argumentValue(args, '--name') ?? 'stdio'
  const pidFile = argumentValue(args, '--pid-file')
  const tools = (argumentValue(args, '--tools') ?? '').split(',').filter(part => part !== '')
  if (pidFile !== undefined) await writeFile(pidFile, `${process.pid}\n`)
  const shutdown = () => {
    if (pidFile !== undefined) unlink(pidFile).catch(() => {})
    process.exit(0)
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  // 父进程退出后管道关闭，随之退出，不留孤儿进程。
  process.stdin.on('end', shutdown)
  const server = createUpstream({ name, tools: tools.length === 0 ? ALL_TOOLS : tools })
  await server.connect(new StdioServerTransport())
}

const executedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (executedDirectly) {
  await runStdio(process.argv.slice(2))
}
