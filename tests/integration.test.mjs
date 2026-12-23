/**
 * mcp-manager 端到端集成测试。
 *
 * 每组用例在独立临时目录里写好程序配置和上游配置，通过 package.json 声明的命令入口
 * 启动 `stdio` 或 `http --host 127.0.0.1 --port 0` 子命令，再用官方
 * SDK 客户端连接。上游全部是自制的小型 MCP 服务（fixtures/mock-upstream.mjs）：Streamable HTTP
 * 上游跑在测试进程内的回环随机端口上，stdio 上游由被测程序按配置启动并把 pid 写进临时目录。
 *
 * 工具参数以 dsh-mcp-manager/src/lazy-mcp.ts 为准：mcp_load、mcp_search、mcp_call、mcp_unload。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpError, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { readFileSync } from 'node:fs'
import { ALL_TOOLS, startHttpUpstream, toolDefinitions } from './fixtures/mock-upstream.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const { bin, name, version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const cli = path.join(root, bin['mcp-manager'])
const mockUpstream = fileURLToPath(new URL('./fixtures/mock-upstream.mjs', import.meta.url))
const REQUEST_TIMEOUT_MS = 30_000
const SUITE_TIMEOUT_MS = 180_000

/** 延迟加载时 mcp-manager 自己提供给 Agent 的全部工具。 */
const MANAGER_TOOLS = [
  'mcp_load', 'mcp_search', 'mcp_call', 'mcp_unload',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
]

/** 四个按需工具的参数，逐一对照 lazy-mcp.ts。 */
const LAZY_TOOL_PARAMETERS = {
  mcp_load: { required: ['server'], properties: ['server', 'query', 'tool', 'detail', 'cursor', 'limit'] },
  mcp_search: { required: ['query'], properties: ['query', 'server', 'cursor', 'limit'] },
  mcp_call: { required: ['server', 'tool', 'arguments'], properties: ['server', 'tool', 'arguments'] },
  mcp_unload: { required: ['server'], properties: ['server'] },
}

const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })

// ---------------------------------------------------------------------------
// 小工具：进程、配置文件、结果读取
// ---------------------------------------------------------------------------

async function waitFor(what, probe, { timeout = 10_000, interval = 100 } = {}) {
  const deadline = Date.now() + timeout
  let last
  for (;;) {
    try {
      return await probe()
    } catch (error) {
      last = error
    }
    if (Date.now() >= deadline) {
      throw new Error(`等待超时：${what}${last === undefined ? '' : `（最后一次：${last.message}）`}`)
    }
    await sleep(interval)
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** 读上游写下的 pid；文件不存在或进程已退出都算未运行。 */
async function runningPid(pidFile) {
  let raw
  try {
    raw = await readFile(pidFile, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  const pid = Number(raw.trim())
  return Number.isInteger(pid) && pid > 0 && isAlive(pid) ? pid : null
}

async function killPid(pid) {
  if (!isAlive(pid)) return
  try { process.kill(pid, 'SIGTERM') } catch { /* 已退出 */ }
  const deadline = Date.now() + 3_000
  while (isAlive(pid) && Date.now() < deadline) await sleep(50)
  if (isAlive(pid)) {
    try { process.kill(pid, 'SIGKILL') } catch { /* 已退出 */ }
  }
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  try { child.kill('SIGTERM') } catch { /* 已退出 */ }
  await Promise.race([once(child, 'exit'), sleep(3_000)])
  if (child.exitCode === null && child.signalCode === null) {
    try { child.kill('SIGKILL') } catch { /* 已退出 */ }
    await Promise.race([once(child, 'exit'), sleep(3_000)])
  }
}

let temporaryCounter = 0

/** 整份写入后改名覆盖，监听配置的进程不会读到写了一半的文件。 */
async function writeJson(file, value) {
  const temporary = `${file}.${process.pid}.${temporaryCounter += 1}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`)
  await rename(temporary, file)
}

async function patchJson(file, mutate) {
  const value = JSON.parse(await readFile(file, 'utf8'))
  await mutate(value)
  await writeJson(file, value)
}

const textOf = result => (result.content ?? [])
  .filter(block => block.type === 'text')
  .map(block => block.text)
  .join('\n')

/** 结构化结果：优先 structuredContent，其次是文本里的 JSON。 */
function dataOf(result) {
  if (result.structuredContent !== undefined && result.structuredContent !== null) return result.structuredContent
  try {
    const parsed = JSON.parse(textOf(result))
    if (parsed !== null && typeof parsed === 'object') return parsed
  } catch { /* 文本不是 JSON */ }
  return { text: textOf(result) }
}

/** 加载结果里的参数定义：lazy-mcp.ts 给的是 JSON 字符串，对象也接受。 */
function schemaOf(tool) {
  return typeof tool.schema === 'string' ? JSON.parse(tool.schema) : tool.schema
}

/** 结果里是否出现某段文字，结构化内容或文本任一处出现即可。 */
function mentions(result, needle) {
  return textOf(result).includes(needle) || JSON.stringify(result.structuredContent ?? null).includes(needle)
}

async function call(client, name, args) {
  return client.callTool({ name, arguments: args }, undefined, { timeout: REQUEST_TIMEOUT_MS })
}

async function callOk(client, name, args) {
  const result = await call(client, name, args)
  assert.notEqual(result.isError, true, `${name} 本应成功，却返回错误：${textOf(result)}`)
  return result
}

/**
 * 调用必须失败：协议层的 McpError 或 isError 结果，返回错误文字。
 * 超时、断连之类的故障不算“被拒绝”，原样抛出。
 */
async function callRejected(client, name, args) {
  let failure
  try {
    const result = await call(client, name, args)
    if (result.isError !== true) {
      assert.fail(`${name} 本应失败，却成功返回：${textOf(result) || JSON.stringify(result.structuredContent ?? null)}`)
    }
    failure = textOf(result)
  } catch (error) {
    if (error instanceof assert.AssertionError || !(error instanceof McpError)) throw error
    failure = error.message
  }
  assert.notEqual(failure.trim(), '', `${name} 失败时没有给出原因`)
  return failure
}

async function listAllTools(client) {
  const tools = []
  let cursor
  do {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor }, { timeout: REQUEST_TIMEOUT_MS })
    tools.push(...page.tools)
    cursor = page.nextCursor
  } while (cursor !== undefined)
  return tools
}

async function toolMap(client) {
  return new Map((await listAllTools(client)).map(tool => [tool.name, tool]))
}

/** 对照 lazy-mcp.ts 检查一个工具的参数名和必填项。 */
function assertParameters(tool, expected) {
  assert.ok(tool !== undefined, '工具不在列表里')
  const schema = tool.inputSchema ?? {}
  assert.equal(schema.type, 'object', `${tool.name} 的 inputSchema.type`)
  assert.deepEqual([...(schema.required ?? [])].sort(), [...expected.required].sort(), `${tool.name} 的必填参数`)
  assert.deepEqual(Object.keys(schema.properties ?? {}).sort(), [...expected.properties].sort(), `${tool.name} 的参数`)
}

function propertyNames(tool) {
  return Object.keys(tool?.inputSchema?.properties ?? {})
}

// ---------------------------------------------------------------------------
// 用例组：独立临时目录、配置文件、被测进程与回收
// ---------------------------------------------------------------------------

/** 一份完整的程序配置（model.ts 的 Settings），默认延迟加载、开启搜索。 */
function settingsDocument(overrides = {}) {
  return {
    host: '127.0.0.1',
    port: 0,
    loading: 'lazy',
    optimize: {
      search: true, searchIndex: false, namesOnly: true, pageSize: 10, annotations: true, hideDestructive: false,
    },
    lifecycle: { mode: 'idle', idleTimeoutSec: 300 },
    ...overrides,
  }
}

/**
 * stdio 上游的配置：由被测程序启动 mock，pid 写到临时目录，MOCK_LABEL 和 cwd 用来核对透传。
 */
function stdioServer(name, pidFile, cwd, extra = {}) {
  return {
    type: 'stdio',
    command: process.execPath,
    args: [mockUpstream, '--name', name, '--pid-file', pidFile],
    env: { MOCK_LABEL: `${name}-label` },
    cwd,
    ...extra,
  }
}

function httpServer(url, token, extra = {}) {
  return { type: 'streamable-http', url, headers: { Authorization: `Bearer ${token}` }, ...extra }
}

async function createSuite(t, settings) {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-manager-it-'))
  const home = path.join(dir, 'home')
  await mkdir(home)
  const paths = { settings: path.join(dir, 'config.json'), servers: path.join(dir, 'mcp.json') }
  await writeJson(paths.settings, settings)
  // 被测进程的 HOME 指向临时目录：即使它忽略参数去读默认位置，也碰不到用户数据。
  // MOCK_PARENT 只在管理进程的环境里：stdio 上游能否拿到它，取决于管理进程是否传递自己的环境。
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), MOCK_PARENT: 'inherited' }
  const suite = {
    dir,
    paths,
    env,
    log: [],
    clients: [],
    children: [],
    upstreams: [],
    pids: new Set(),
    async writeServers(servers) {
      await writeJson(paths.servers, { mcpServers: servers })
    },
    patchServers: mutate => patchJson(paths.servers, document => mutate(document.mcpServers)),
    patchSettings: mutate => patchJson(paths.settings, mutate),
  }
  t.after(async () => {
    for (const client of suite.clients) await client.close().catch(() => {})
    for (const child of suite.children) await stopChild(child)
    for (const upstream of suite.upstreams) await upstream.close().catch(() => {})
    for (const pid of suite.pids) await killPid(pid)
    await rm(dir, { recursive: true, force: true })
  })
  return suite
}

function newClient(suite) {
  const client = new Client({ name: 'mcp-manager-integration-test', version: '0.0.0' })
  client.onerror = error => { suite.log.push(`[客户端错误] ${error.message}\n`) }
  suite.clients.push(client)
  return client
}

/** 启动 `mcp-manager stdio`，参数放在子命令之后，连接后返回客户端。 */
async function startStdioManager(suite) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'stdio', '--config', suite.paths.settings, '--mcp-config', suite.paths.servers],
    env: suite.env,
    stderr: 'pipe',
  })
  transport.stderr?.on('data', chunk => { suite.log.push(`[stdio 管理进程] ${chunk}`) })
  const client = newClient(suite)
  await client.connect(transport, { timeout: REQUEST_TIMEOUT_MS })
  if (transport.pid !== null) suite.pids.add(transport.pid)
  suite.stdioTransport = transport
  return client
}

/**
 * 启动 `mcp-manager http --host 127.0.0.1 --port 0`，读到 stderr 里的
 * `http://127.0.0.1:<端口>/mcp` 后返回。
 */
async function startHttpManager(suite, entry = cli) {
  const child = spawn(
    process.execPath,
    [entry, 'http', '--host', '127.0.0.1', '--port', '0', '--config', suite.paths.settings, '--mcp-config', suite.paths.servers],
    { env: suite.env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  suite.children.push(child)
  let stderr = ''
  child.stdout.on('data', chunk => { suite.log.push(`[http 管理进程 stdout] ${chunk}`) })
  child.stderr.on('data', chunk => { stderr += chunk; suite.log.push(`[http 管理进程 stderr] ${chunk}`) })
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`http 子命令 20 秒内没有在 stderr 输出监听地址\n${stderr}`)), 20_000)
    const onExit = (code, signal) => {
      clearTimeout(timer)
      reject(new Error(`http 子命令提前退出（code=${code} signal=${signal}）\n${stderr}`))
    }
    child.stderr.on('data', () => {
      const match = /http:\/\/127\.0\.0\.1:(\d+)\/mcp/.exec(stderr)
      if (match === null) return
      clearTimeout(timer)
      child.off('exit', onExit)
      resolve(match[0])
    })
    child.once('exit', onExit)
  })
  return { child, url }
}

async function connectHttpManager(suite, url) {
  const client = newClient(suite)
  await client.connect(new StreamableHTTPClientTransport(new URL(url)), { timeout: REQUEST_TIMEOUT_MS })
  return client
}

/** 读取 http 管理进程的状态，即 Web 页面使用的 /api/state。 */
async function readState(manager) {
  const response = await fetch(manager.url.replace(/\/mcp$/, '/api/state'))
  assert.equal(response.status, 200)
  return response.json()
}

/** 子用例失败时附上被测进程的输出，便于定位。 */
function step(t, suite, name, run) {
  return t.test(name, async () => {
    try {
      await run()
    } catch (error) {
      if (error instanceof Error) {
        // V8 在构造错误时就固定了 stack 的首行，所以 stack 也要补。
        const output = `\n--- 被测进程输出 ---\n${suite.log.join('') || '(空)'}`
        error.message += output
        error.stack += output
      }
      throw error
    }
  })
}

/** 记下某个上游的 pid，用例组结束时统一清扫。 */
async function trackPid(suite, pidFile, what) {
  const pid = await runningPid(pidFile)
  assert.ok(pid !== null, `${what} 没有在运行（pid 文件 ${pidFile}）`)
  suite.pids.add(pid)
  return pid
}

async function waitUntilStopped(pidFile, what) {
  await waitFor(`${what} 进程退出`, async () => {
    const pid = await runningPid(pidFile)
    assert.ok(pid === null, `进程 ${pid} 仍在运行`)
  })
}

function assertServerListed(client, names, absent) {
  const instructions = client.getInstructions() ?? ''
  for (const name of names) assert.ok(instructions.includes(name), `初始化说明应列出服务器 ${name}：\n${instructions}`)
  for (const name of absent) assert.ok(!instructions.includes(name), `初始化说明不应列出服务器 ${name}：\n${instructions}`)
}

/** 资源三个入口对指定服务器的结果。 */
async function assertResourcesReachable(client, server) {
  const resources = await callOk(client, 'list_mcp_resources', { server })
  assert.ok(mentions(resources, 'memo://spec/naming'), `list_mcp_resources(${server})：${textOf(resources)}`)
  const templates = await callOk(client, 'list_mcp_resource_templates', { server })
  assert.ok(mentions(templates, 'memo://items/{id}'), `list_mcp_resource_templates(${server})：${textOf(templates)}`)
  const spec = await callOk(client, 'read_mcp_resource', { server, uri: 'memo://spec/naming' })
  assert.ok(mentions(spec, `naming spec v1 for ${server}`), `read_mcp_resource(${server})：${textOf(spec)}`)
  const item = await callOk(client, 'read_mcp_resource', { server, uri: 'memo://items/42' })
  assert.ok(mentions(item, `item 42 of ${server}`), `read_mcp_resource(${server})：${textOf(item)}`)
}

test('从 Git 安装时没有本地 dist，包内的命令仍能启动 HTTP 管理页', async t => {
  const suite = await createSuite(t, settingsDocument())
  const installed = path.join(suite.dir, 'node_modules', name)
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], { cwd: root }))
  // 只复制 npm 随包提供的文件，排除开发目录里编译过的产物。复用已安装的依赖，测试不联网。
  for (const file of pack.files) {
    if (file.path.startsWith('dist/')) continue
    const target = path.join(installed, file.path)
    await mkdir(path.dirname(target), { recursive: true })
    await copyFile(path.join(root, file.path), target)
  }
  await symlink(path.join(root, 'node_modules'), path.join(installed, 'node_modules'), 'junction')
  const manager = await startHttpManager(suite, path.join(installed, bin['mcp-manager']))
  const page = await fetch(new URL('/', manager.url))
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type'), /text\/html/)
})

// ---------------------------------------------------------------------------
// stdio 模式：延迟加载的完整流程（HTTP 上游 + stdio 上游）
// ---------------------------------------------------------------------------

test('stdio 模式：延迟加载的完整流程（HTTP 上游 + stdio 上游）', { timeout: SUITE_TIMEOUT_MS }, async t => {
  const suite = await createSuite(t, settingsDocument())
  const helios = await startHttpUpstream({ name: 'helios', token: 'helios-token' })
  suite.upstreams.push(helios)
  const titanCwd = path.join(suite.dir, 'titan-cwd')
  await mkdir(titanCwd)
  const titanPid = path.join(suite.dir, 'titan.pid')
  const orionPid = path.join(suite.dir, 'orion.pid')
  await suite.writeServers({
    helios: httpServer(helios.url, 'helios-token', { description: 'echo helpers for invoice reconciliation' }),
    titan: stdioServer('titan', titanPid, titanCwd, { description: 'Batch worker for arithmetic and environment facts' }),
    orion: stdioServer('orion', orionPid, suite.dir, { enabled: false, description: 'Retired upstream that must never start' }),
  })
  const client = await startStdioManager(suite)

  await step(t, suite, '引导：初始化说明列出允许的服务器，工具列表只有管理工具，尚未启动任何上游', async () => {
    assertServerListed(client, ['helios', 'titan'], ['orion'])
    assert.ok(client.getServerVersion()?.name, 'initialize 应返回服务名')
    assert.equal(client.getServerVersion()?.version, version, 'initialize 的版本号应与 package.json 一致')
    assert.ok(client.getServerCapabilities()?.tools, '应声明 tools 能力')

    const tools = await toolMap(client)
    assert.deepEqual([...tools.keys()].sort(), [...MANAGER_TOOLS].sort(), '延迟加载时上游工具不逐项列出')
    for (const [name, expected] of Object.entries(LAZY_TOOL_PARAMETERS)) assertParameters(tools.get(name), expected)
    for (const name of ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource']) {
      assert.ok(propertyNames(tools.get(name)).includes('server'), `${name} 应以 server 指定上游`)
    }
    assert.ok(propertyNames(tools.get('read_mcp_resource')).includes('uri'), 'read_mcp_resource 应带 uri')
    const searchDescription = tools.get('mcp_search').description ?? ''
    for (const name of ['helios', 'titan']) assert.ok(searchDescription.includes(name), `mcp_search 的描述应列出 ${name}`)
    assert.ok(!searchDescription.includes('orion'), 'mcp_search 的描述不应列出已禁用的服务器')

    assert.equal(await runningPid(titanPid), null, '连接不应启动 stdio 上游')
    assert.equal(helios.counters.initializations, 0, '连接不应连接 HTTP 上游')
  })

  await step(t, suite, 'mcp_load 与 mcp_call：加载 HTTP 上游后按名调用，带出参数定义、分页和上游错误', async () => {
    assert.match(await callRejected(client, 'mcp_call', { server: 'helios', tool: 'echo', arguments: { text: 'early' } }), /load/i,
      '未加载时不能调用')

    const loaded = dataOf(await callOk(client, 'mcp_load', { server: 'helios' }))
    assert.equal(loaded.server, 'helios')
    assert.equal(loaded.loaded, ALL_TOOLS.length, `加载结果：${JSON.stringify(loaded)}`)
    assert.equal(loaded.hidden, 0)
    assert.equal(loaded.truncated, false)
    assert.deepEqual(loaded.tools.map(tool => tool.name).sort(), [...ALL_TOOLS].sort())
    assert.equal(helios.counters.initializations, 1, '加载时连接一次上游')

    const echo = await callOk(client, 'mcp_call', { server: 'helios', tool: 'echo', arguments: { text: 'hello' } })
    assert.ok(textOf(echo).includes('echo:helios:hello'), `mcp_call 结果：${textOf(echo)}`)
    const sum = await callOk(client, 'mcp_call', { server: 'helios', tool: 'add', arguments: { a: 2, b: 3 } })
    assert.ok(textOf(sum).includes('5'), `mcp_call 结果：${textOf(sum)}`)

    const failure = await call(client, 'mcp_call', { server: 'helios', tool: 'fail', arguments: {} })
    assert.ok(failure.isError === true || dataOf(failure).isError === true, `上游的 isError 应带回：${textOf(failure)}`)
    assert.ok(textOf(failure).includes('upstream failure in helios'))

    const one = dataOf(await callOk(client, 'mcp_load', { server: 'helios', tool: 'add' }))
    assert.equal(one.tools.length, 1)
    assert.equal(one.tools[0].name, 'add')
    assert.deepEqual(Object.keys(schemaOf(one.tools[0]).properties).sort(), ['a', 'b'], '指名加载应给出参数定义')

    const names = dataOf(await callOk(client, 'mcp_load', { server: 'helios', detail: 'names' }))
    assert.ok(names.tools.every(tool => tool.description === ''), 'detail=names 只报名称')

    const first = dataOf(await callOk(client, 'mcp_load', { server: 'helios', limit: 1 }))
    assert.equal(first.shown, 1)
    assert.equal(first.total, ALL_TOOLS.length)
    assert.equal(typeof first.nextCursor, 'string', '超出页大小时应给 nextCursor')
    const second = dataOf(await callOk(client, 'mcp_load', { server: 'helios', cursor: first.nextCursor, limit: 1 }))
    assert.equal(second.shown, 1)
    assert.notEqual(second.tools[0].name, first.tools[0].name, '下一页应是另一件工具')

    assert.match(await callRejected(client, 'mcp_load', { server: 'helios', tool: 'no-such-tool' }), /no-such-tool/)
    const none = dataOf(await callOk(client, 'mcp_load', { server: 'helios', query: 'zzz-quux' }))
    assert.equal(none.total, 0)
    assert.equal(none.loaded, ALL_TOOLS.length, '不匹配的查询不改变已加载的范围')
  })

  await step(t, suite, 'mcp_search：只从已收录的服务器回答，不启动未收录的，服务器描述只用于搜索', async () => {
    const byName = dataOf(await callOk(client, 'mcp_search', { query: 'echo' }))
    assert.deepEqual(byName.hits.map(hit => `${hit.server}/${hit.tool}`), ['helios/echo'], JSON.stringify(byName))
    assert.ok(byName.pending.includes('titan'), `未收录的服务器应列在 pending：${JSON.stringify(byName)}`)
    assert.ok(!byName.pending.includes('helios'))

    const byDescription = dataOf(await callOk(client, 'mcp_search', { query: 'invoice reconciliation' }))
    assert.ok(byDescription.hits.some(hit => hit.server === 'helios' && hit.tool === 'echo'),
      `服务器描述里的词应把它的工具带进结果：${JSON.stringify(byDescription)}`)

    const scoped = dataOf(await callOk(client, 'mcp_search', { query: 'echo', server: 'titan' }))
    assert.deepEqual(scoped.hits, [])
    assert.deepEqual(scoped.pending, ['titan'])
    assert.equal(await runningPid(titanPid), null, '搜索不应启动未收录的服务器')

    const narrow = dataOf(await callOk(client, 'mcp_load', { server: 'helios', query: 'invoice' }))
    assert.equal(narrow.total, 0, 'mcp_load 的 query 只匹配工具本身，不读服务器描述')
  })

  await step(t, suite, 'stdio 上游：env 与 cwd 透传，收窄的加载之后可以放宽', async () => {
    const narrowed = dataOf(await callOk(client, 'mcp_load', { server: 'titan', tool: 'echo' }))
    assert.equal(narrowed.loaded, 1)
    const pid = await trackPid(suite, titanPid, 'titan')
    assert.match(await callRejected(client, 'mcp_call', { server: 'titan', tool: 'describe_env', arguments: {} }), /describe_env/,
      '未加载的工具不能调用')

    const widened = await callOk(client, 'mcp_load', { server: 'titan' })
    assert.equal(dataOf(widened).loaded, ALL_TOOLS.length)
    assert.equal(dataOf(widened).widened, true, '不带 query/tool 的再次加载应放宽')
    assert.ok(mentions(widened, 'Read memo://spec/naming'), `mcp_load 应带回上游的使用说明：${textOf(widened)}`)

    const facts = await callOk(client, 'mcp_call', { server: 'titan', tool: 'describe_env', arguments: {} })
    assert.ok(textOf(facts).includes('titan-label'), `env 应透传给 stdio 上游：${textOf(facts)}`)
    assert.ok(textOf(facts).includes(await realpath(titanCwd)), `cwd 应透传给 stdio 上游：${textOf(facts)}`)
    assert.ok(textOf(facts).includes('inherited'), `stdio 上游应继承管理进程的环境变量：${textOf(facts)}`)
    assert.equal(await runningPid(titanPid), pid, '放宽加载不应重启上游')

    const both = dataOf(await callOk(client, 'mcp_search', { query: 'echo' }))
    assert.deepEqual(both.hits.map(hit => `${hit.server}/${hit.tool}`).sort(), ['helios/echo', 'titan/echo'])
    const page = dataOf(await callOk(client, 'mcp_search', { query: 'echo', limit: 1 }))
    assert.equal(page.total, 2)
    assert.equal(page.shown, 1)
    assert.equal(typeof page.nextCursor, 'string')
    const rest = dataOf(await callOk(client, 'mcp_search', { query: 'echo', limit: 1, cursor: page.nextCursor }))
    assert.equal(rest.shown, 1)
    assert.notEqual(rest.hits[0].server, page.hits[0].server)
  })

  await step(t, suite, '资源：已加载的服务器可以列出资源、查看模板、读取正文', async () => {
    for (const server of ['helios', 'titan']) await assertResourcesReachable(client, server)
  })

  await step(t, suite, 'mcp_unload：释放后不能调用，最后一个会话释放时停掉进程，再次加载会重启', async () => {
    const first = dataOf(await callOk(client, 'mcp_unload', { server: 'titan' }))
    assert.equal(first.server, 'titan')
    assert.equal(first.released, true)
    await waitUntilStopped(titanPid, 'titan')
    assert.match(await callRejected(client, 'mcp_call', { server: 'titan', tool: 'echo', arguments: { text: 'late' } }), /load/i)

    const again = dataOf(await callOk(client, 'mcp_unload', { server: 'titan' }))
    assert.equal(again.released, false)

    await callOk(client, 'mcp_load', { server: 'titan' })
    await trackPid(suite, titanPid, '重启后的 titan')
    assert.ok(textOf(await callOk(client, 'mcp_call', { server: 'titan', tool: 'echo', arguments: { text: 'again' } })).includes('echo:titan:again'))

    const released = dataOf(await callOk(client, 'mcp_unload', { server: 'helios' }))
    assert.equal(released.released, true)
    assert.match(await callRejected(client, 'mcp_call', { server: 'helios', tool: 'echo', arguments: { text: 'late' } }), /load/i)
  })

  await step(t, suite, '已禁用或未配置的服务器不能加载，也不会被启动', async () => {
    assert.match(await callRejected(client, 'mcp_load', { server: 'orion' }), /unknown|disabled|orion/i)
    assert.match(await callRejected(client, 'mcp_load', { server: 'ghost' }), /unknown|disabled|ghost/i)
    assert.match(await callRejected(client, 'mcp_call', { server: 'orion', tool: 'echo', arguments: { text: 'x' } }), /unknown|disabled|orion/i)
    assert.equal(await runningPid(orionPid), null, '已禁用的服务器不应被启动')
  })

  await step(t, suite, '关闭标准输入：管理进程释放已加载的 stdio 上游并自行退出，不靠客户端强杀', async () => {
    await callOk(client, 'mcp_load', { server: 'titan' })
    await trackPid(suite, titanPid, '退出前的 titan')
    const manager = suite.stdioTransport._process
    const exited = once(manager, 'exit')
    await client.close()
    const [code, signal] = await exited
    assert.equal(signal, null, '管理进程应在标准输入关闭后自行退出，而不是被信号结束')
    assert.equal(code, 0)
    await waitUntilStopped(titanPid, 'titan')
  })
})

// ---------------------------------------------------------------------------
// http 模式：跨会话隔离与配置热更新（stdio 上游 + HTTP 上游）
// ---------------------------------------------------------------------------

test('http 模式：跨会话隔离与配置热更新（stdio 上游 + HTTP 上游）', { timeout: SUITE_TIMEOUT_MS }, async t => {
  const suite = await createSuite(t, settingsDocument())
  const helios = await startHttpUpstream({ name: 'helios', token: 'helios-token' })
  suite.upstreams.push(helios)
  const titanCwd = path.join(suite.dir, 'titan-cwd')
  await mkdir(titanCwd)
  const titanPid = path.join(suite.dir, 'titan.pid')
  const orionPid = path.join(suite.dir, 'orion.pid')
  await suite.writeServers({
    helios: httpServer(helios.url, 'helios-token', { description: 'echo helpers for invoice reconciliation' }),
    titan: stdioServer('titan', titanPid, titanCwd, { description: 'Batch worker for arithmetic and environment facts' }),
    orion: stdioServer('orion', orionPid, suite.dir, { enabled: false }),
  })
  const manager = await startHttpManager(suite)
  let alice
  let bob
  const changes = { alice: 0, bob: 0 }

  await step(t, suite, '启动：stderr 给出回环随机端口的 /mcp 地址，两个会话各自完成初始化并拿到服务器名单', async () => {
    assert.match(manager.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/, '监听地址')
    alice = await connectHttpManager(suite, manager.url)
    bob = await connectHttpManager(suite, manager.url)
    for (const [client, key] of [[alice, 'alice'], [bob, 'bob']]) {
      assertServerListed(client, ['helios', 'titan'], ['orion'])
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => { changes[key] += 1 })
    }
  })
  const connected = () => assert.ok(alice !== undefined && bob !== undefined, '前一步没有建立会话')

  await step(t, suite, '跨会话隔离：加载状态按会话记录，上游连接与进程由会话共用', async () => {
    connected()
    await callOk(alice, 'mcp_load', { server: 'titan' })
    const pid = await trackPid(suite, titanPid, 'titan')
    assert.match(await callRejected(bob, 'mcp_call', { server: 'titan', tool: 'echo', arguments: { text: 'x' } }), /load/i,
      '另一个会话不能借用这次的加载')

    const connections = helios.counters.initializations
    await callOk(alice, 'mcp_load', { server: 'helios' })
    await callOk(bob, 'mcp_load', { server: 'helios' })
    await callOk(bob, 'mcp_load', { server: 'titan' })
    assert.equal(helios.counters.initializations, connections + 1, '同一进程内的会话共用一条上游连接')
    assert.equal(await runningPid(titanPid), pid, '同一进程内的会话共用一个上游进程')
    assert.ok(textOf(await callOk(bob, 'mcp_call', { server: 'titan', tool: 'echo', arguments: { text: 'bob' } })).includes('echo:titan:bob'))

    const aliceRelease = dataOf(await callOk(alice, 'mcp_unload', { server: 'titan' }))
    assert.equal(aliceRelease.released, true)
    assert.ok(isAlive(pid), '另一个会话仍在使用，不应停掉上游进程')
    assert.match(await callRejected(alice, 'mcp_call', { server: 'titan', tool: 'echo', arguments: { text: 'x' } }), /load/i)
    assert.ok(textOf(await callOk(bob, 'mcp_call', { server: 'titan', tool: 'echo', arguments: { text: 'still' } })).includes('echo:titan:still'))

    const bobRelease = dataOf(await callOk(bob, 'mcp_unload', { server: 'titan' }))
    assert.equal(bobRelease.released, true)
    await waitUntilStopped(titanPid, 'titan')

    const heliosByBob = dataOf(await callOk(bob, 'mcp_unload', { server: 'helios' }))
    assert.equal(heliosByBob.released, true)
    assert.ok(textOf(await callOk(alice, 'mcp_call', { server: 'helios', tool: 'echo', arguments: { text: 'alice' } })).includes('echo:helios:alice'),
      '另一个会话仍在使用，上游连接不应断开')
    assert.match(await callRejected(bob, 'mcp_call', { server: 'helios', tool: 'echo', arguments: { text: 'x' } }), /load/i)
    const heliosByAlice = dataOf(await callOk(alice, 'mcp_unload', { server: 'helios' }))
    assert.equal(heliosByAlice.released, true)
    await waitFor('最后一个会话释放后断开 HTTP 上游连接', async () => {
      assert.equal(helios.counters.openSessions, 0)
    })
  })

  await step(t, suite, '动态禁用：改上游配置后，已加载的调用和新加载立即受限，并通知客户端重新获取工具', async () => {
    connected()
    await callOk(alice, 'mcp_load', { server: 'titan' })
    await trackPid(suite, titanPid, 'titan')
    const notified = changes.alice

    await suite.patchServers(servers => { servers.titan.enabled = false })
    await waitFor('已加载的 titan 调用被拒绝', async () => {
      assert.match(await callRejected(alice, 'mcp_call', { server: 'titan', tool: 'echo', arguments: { text: 'x' } }), /titan/)
    })
    assert.match(await callRejected(bob, 'mcp_load', { server: 'titan' }), /unknown|disabled|titan/i)
    await waitFor('mcp_search 的描述不再列出 titan', async () => {
      assert.ok(!(await toolMap(alice)).get('mcp_search').description.includes('titan'))
    })
    await waitFor('tools/list_changed 通知', async () => { assert.ok(changes.alice > notified) })

    await suite.patchServers(servers => { delete servers.titan.enabled })
    await waitFor('重新启用后可以加载', async () => { await callOk(bob, 'mcp_load', { server: 'titan' }) })
    await trackPid(suite, titanPid, 'titan')
  })

  await step(t, suite, '动态过滤：排除规则和保留规则隐藏的工具不可调用，其余工具照常', async () => {
    connected()
    await callOk(alice, 'mcp_load', { server: 'helios' })
    assert.ok(textOf(await callOk(alice, 'mcp_call', { server: 'helios', tool: 'wipe', arguments: {} })).includes('wiped helios'))

    await suite.patchServers(servers => { servers.helios.tools = ['!wipe'] })
    await waitFor('被排除的 wipe 不可调用', async () => {
      assert.match(await callRejected(alice, 'mcp_call', { server: 'helios', tool: 'wipe', arguments: {} }), /wipe/)
    })
    assert.ok(textOf(await callOk(alice, 'mcp_call', { server: 'helios', tool: 'echo', arguments: { text: 'kept' } })).includes('echo:helios:kept'))
    const excluded = dataOf(await callOk(alice, 'mcp_load', { server: 'helios' }))
    assert.ok(!excluded.tools.some(tool => tool.name === 'wipe'), '隐藏的工具不出现在加载结果里')
    assert.equal(excluded.hidden, 1)
    assert.equal(excluded.loaded, ALL_TOOLS.length - 1)

    await suite.patchServers(servers => { servers.helios.tools = ['echo'] })
    await waitFor('保留规则之外的 add 不可调用', async () => {
      assert.match(await callRejected(alice, 'mcp_call', { server: 'helios', tool: 'add', arguments: { a: 1, b: 1 } }), /add/)
    })
    assert.ok(textOf(await callOk(alice, 'mcp_call', { server: 'helios', tool: 'echo', arguments: { text: 'still' } })).includes('echo:helios:still'))

    await suite.patchServers(servers => { delete servers.helios.tools })
    await waitFor('移除规则后 wipe 恢复可调用', async () => {
      await callOk(alice, 'mcp_call', { server: 'helios', tool: 'wipe', arguments: {} })
    })
  })

  await step(t, suite, '动态关闭搜索：mcp_search 离开工具列表，mcp_load 仍可用', async () => {
    connected()
    const notified = changes.bob
    await suite.patchSettings(settings => { settings.optimize.search = false })
    await waitFor('mcp_search 从工具列表消失', async () => {
      assert.equal((await toolMap(bob)).has('mcp_search'), false)
    })
    await waitFor('tools/list_changed 通知', async () => { assert.ok(changes.bob > notified) })
    assert.ok((await toolMap(bob)).has('mcp_load'), '关闭搜索后仍应能 mcp_load')

    await suite.patchSettings(settings => { settings.optimize.search = true })
    await waitFor('mcp_search 回到工具列表', async () => {
      assert.equal((await toolMap(bob)).has('mcp_search'), true)
    })
  })

  await step(t, suite, '手动编辑配置文件：新增、重新启用或连接参数有变化的服务器自动读取工具目录，读完即释放，只改描述的不重连；内容无效时沿用上一次有效的配置', async () => {
    connected()
    const entryOf = async name => (await readState(manager)).servers.find(entry => entry.name === name)
    const settled = async name => {
      const entry = await entryOf(name)
      assert.ok(entry?.count > 0 && entry.refreshing === undefined, `${name} 的工具数未读取：${JSON.stringify(entry)}`)
    }
    // 没有会话加载过 vega：它的每一次初始化都只可能来自配置文件变化触发的读取。
    const vega = await startHttpUpstream({ name: 'vega', token: 'vega-token' })
    suite.upstreams.push(vega)
    const lyraPid = path.join(suite.dir, 'lyra.pid')
    const initializations = async (expected, what) => { assert.equal(vega.counters.initializations, expected, what) }
    const released = () => waitFor('读取后释放上游连接', async () => { assert.equal(vega.counters.openSessions, 0) })

    await suite.patchServers(servers => {
      servers.vega = httpServer(vega.url, 'vega-token', { description: '发票核对' })
      servers.lyra = stdioServer('lyra', lyraPid, suite.dir)
    })
    await waitFor('新增的服务器自动读取工具目录', async () => { await settled('vega'); await settled('lyra') })
    await initializations(1, 'HTTP 上游应被连接一次')
    await released()
    await waitUntilStopped(lyraPid, 'lyra')

    await suite.patchServers(servers => { servers.vega.description = '只改描述' })
    await waitFor('描述已更新', async () => { assert.equal((await entryOf('vega')).description, '只改描述') })
    await sleep(600)
    await initializations(1, '只改描述不应连接上游')

    await suite.patchServers(servers => { servers.vega.headers['X-Trace'] = '2' })
    await waitFor('连接参数变化后自动读取工具目录', async () => {
      await initializations(2, '连接参数变化后应重新连接')
      await settled('vega')
    })
    await released()

    await suite.patchServers(servers => { servers.vega.enabled = false })
    await waitFor('禁用已生效', async () => { assert.equal((await entryOf('vega')).enabled, false) })
    await suite.patchServers(servers => { delete servers.vega.enabled })
    await waitFor('重新启用后自动读取工具目录', async () => {
      await initializations(3, '重新启用后应重新连接')
      await settled('vega')
    })
    await released()

    const valid = JSON.parse(await readFile(suite.paths.servers, 'utf8'))
    const before = (await readState(manager)).servers
    await writeFile(suite.paths.servers, '{ "mcpServers": { "titan": ')
    await waitFor('内容无效时报告错误', async () => { assert.ok((await readState(manager)).error) })
    assert.deepEqual((await readState(manager)).servers, before, '内容无效时沿用上一次有效的配置')
    valid.mcpServers.titan.description = '修好了'
    await writeJson(suite.paths.servers, valid)
    await waitFor('改对后应用新配置并清除错误', async () => {
      const state = await readState(manager)
      assert.equal(state.error, undefined)
      assert.equal(state.servers.find(entry => entry.name === 'titan').description, '修好了')
    })
  })
})

// ---------------------------------------------------------------------------
// 全部加载：客户端连接后直接列出并调用上游工具
// ---------------------------------------------------------------------------

/** 全部加载时上游工具的公开名：mcp__<服务器>__<工具>（src/mcp-tool-name.ts）。 */
const publicName = (server, tool) => `mcp__${server}__${tool}`

test('全部加载（loading=eager）：连接后直接列出并调用上游工具', { timeout: SUITE_TIMEOUT_MS }, async t => {
  const suite = await createSuite(t, settingsDocument({ loading: 'eager' }))
  const helios = await startHttpUpstream({ name: 'helios', token: 'helios-token', tools: ['echo', 'add', 'fail'] })
  suite.upstreams.push(helios)
  const titanCwd = path.join(suite.dir, 'titan-cwd')
  await mkdir(titanCwd)
  const titanPid = path.join(suite.dir, 'titan.pid')
  await suite.writeServers({
    helios: httpServer(helios.url, 'helios-token'),
    titan: stdioServer('titan', titanPid, titanCwd, { tools: ['!wipe'] }),
  })
  const client = await startStdioManager(suite)

  await step(t, suite, '连接即启动上游，上游工具以 mcp__<服务器>__<工具> 出现在列表里，被规则隐藏的不出现', async () => {
    const tools = await toolMap(client)
    for (const [server, tool] of [['helios', 'echo'], ['helios', 'add'], ['helios', 'fail'], ['titan', 'describe_env']]) {
      assert.ok(tools.has(publicName(server, tool)), `工具列表应有 ${publicName(server, tool)}：${[...tools.keys()].join(', ')}`)
    }
    assert.equal(tools.has(publicName('titan', 'wipe')), false, '被 !wipe 排除的工具不应列出')
    await trackPid(suite, titanPid, 'titan')
  })

  await step(t, suite, '无需 mcp_load 即可按名调用，隐藏的工具不可调用，资源无需加载即可读取', async () => {
    const echo = await callOk(client, publicName('helios', 'echo'), { text: 'direct' })
    assert.ok(textOf(echo).includes('echo:helios:direct'), textOf(echo))
    const sum = await callOk(client, publicName('helios', 'add'), { a: 20, b: 22 })
    assert.ok(textOf(sum).includes('42'), textOf(sum))
    const facts = await callOk(client, publicName('titan', 'describe_env'), {})
    assert.ok(textOf(facts).includes('titan-label'), textOf(facts))
    const failure = await call(client, publicName('helios', 'fail'), {})
    assert.ok(failure.isError === true && textOf(failure).includes('upstream failure in helios'), textOf(failure))
    await callRejected(client, publicName('titan', 'wipe'), {})

    const spec = await callOk(client, 'read_mcp_resource', { server: 'helios', uri: 'memo://spec/naming' })
    assert.ok(mentions(spec, 'naming spec v1 for helios'), textOf(spec))
  })
})

// ---------------------------------------------------------------------------
// 动态插入：加载的工具进入本会话的工具列表，按名调用，卸载后移除
// ---------------------------------------------------------------------------

/** 动态插入时 mcp-manager 提供给 Agent 的全部工具：与延迟加载相比没有 mcp_call。 */
const DYNAMIC_MANAGER_TOOLS = [
  'mcp_load', 'mcp_search', 'mcp_unload',
  'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
]

test('动态插入（loading=dynamic）：加载的工具进入本会话的工具列表，按名调用，卸载后移除', { timeout: SUITE_TIMEOUT_MS }, async t => {
  const suite = await createSuite(t, settingsDocument({ loading: 'dynamic' }))
  const helios = await startHttpUpstream({ name: 'helios', token: 'helios-token' })
  suite.upstreams.push(helios)
  const titanCwd = path.join(suite.dir, 'titan-cwd')
  await mkdir(titanCwd)
  const titanPid = path.join(suite.dir, 'titan.pid')
  await suite.writeServers({
    helios: httpServer(helios.url, 'helios-token', { description: 'echo helpers for invoice reconciliation' }),
    titan: stdioServer('titan', titanPid, titanCwd, { tools: ['!wipe'] }),
  })
  const manager = await startHttpManager(suite)
  const alice = await connectHttpManager(suite, manager.url)
  const bob = await connectHttpManager(suite, manager.url)
  const changes = { alice: 0, bob: 0 }
  const own = async client => [...(await toolMap(client)).keys()].filter(name => name.startsWith('mcp__'))
  for (const [client, key] of [[alice, 'alice'], [bob, 'bob']]) {
    assertServerListed(client, ['helios', 'titan'], [])
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => { changes[key] += 1 })
  }
  /** 执行一次会改变工具列表的操作，并等这个会话收到 tools/list_changed。 */
  const changing = async (client, key, run) => {
    const before = changes[key]
    const result = await run()
    await waitFor(`${key} 收到 tools/list_changed`, async () => { assert.ok(changes[key] > before) })
    return result
  }
  const load = (client, key, args) => changing(client, key, () => callOk(client, 'mcp_load', args))
  const unload = (client, key, server) => changing(client, key, () => callOk(client, 'mcp_unload', { server }))

  await step(t, suite, '初始：工具列表只有管理工具（没有 mcp_call），未加载的工具不能按名调用，上游未启动', async () => {
    assert.deepEqual([...(await toolMap(alice)).keys()].sort(), [...DYNAMIC_MANAGER_TOOLS].sort())
    await callRejected(alice, 'mcp_call', { server: 'helios', tool: 'echo', arguments: { text: 'x' } })
    assert.match(await callRejected(alice, publicName('helios', 'echo'), { text: 'early' }), /Unknown tool/)
    assert.match(await callRejected(alice, 'read_mcp_resource', { server: 'helios', uri: 'memo://spec/naming' }), /load/i)
    assert.equal(helios.counters.initializations, 0)
    assert.equal(await runningPid(titanPid), null)
  })

  await step(t, suite, '加载：mcp_load 后本会话的工具列表出现 mcp__<服务器>__<工具> 并带参数定义，按名调用通到上游；另一个会话不受影响', async () => {
    assert.equal(dataOf(await load(alice, 'alice', { server: 'helios', tool: 'echo' })).loaded, 1)
    const tools = await toolMap(alice)
    assert.deepEqual([...tools.keys()].filter(name => name.startsWith('mcp__')), [publicName('helios', 'echo')])
    assert.deepEqual(tools.get(publicName('helios', 'echo')).inputSchema, toolDefinitions(['echo'])[0].inputSchema)
    const echo = await callOk(alice, publicName('helios', 'echo'), { text: 'direct' })
    assert.ok(textOf(echo).includes('echo:helios:direct'), textOf(echo))
    await callRejected(alice, publicName('helios', 'add'), { a: 1, b: 1 })
    assert.deepEqual(await own(bob), [])
    assert.equal(changes.bob, 0)
    assert.equal(helios.counters.initializations, 1)
  })

  await step(t, suite, '放宽：再次加载补齐其余工具；被规则隐藏的工具不出现也不能调用；资源入口随加载开放', async () => {
    await load(alice, 'alice', { server: 'helios' })
    await load(alice, 'alice', { server: 'titan' })
    await trackPid(suite, titanPid, 'titan')
    const tools = await toolMap(alice)
    for (const [server, tool] of [['helios', 'add'], ['helios', 'fail'], ['titan', 'echo'], ['titan', 'describe_env']]) {
      assert.ok(tools.has(publicName(server, tool)), `工具列表应有 ${publicName(server, tool)}：${[...tools.keys()].join(', ')}`)
    }
    assert.equal(tools.has(publicName('titan', 'wipe')), false, '被 !wipe 排除的工具不应出现')
    assert.ok(textOf(await callOk(alice, publicName('helios', 'add'), { a: 20, b: 22 })).includes('42'))
    assert.ok(textOf(await callOk(alice, publicName('titan', 'describe_env'), {})).includes('titan-label'))
    const failure = await call(alice, publicName('helios', 'fail'), {})
    assert.ok(failure.isError === true && textOf(failure).includes('upstream failure in helios'), textOf(failure))
    await callRejected(alice, publicName('titan', 'wipe'), {})
    await assertResourcesReachable(alice, 'helios')
  })

  await step(t, suite, '热更新：禁用服务器后它的工具从列表消失且不能调用，重新启用后要再次加载', async () => {
    await suite.patchServers(servers => { servers.helios.enabled = false })
    await waitFor('禁用后 mcp__helios__echo 不能调用', async () => {
      await callRejected(alice, publicName('helios', 'echo'), { text: 'late' })
    })
    await waitFor('禁用后 mcp__helios__echo 离开工具列表', async () => {
      assert.equal((await toolMap(alice)).has(publicName('helios', 'echo')), false)
    })
    assert.ok((await toolMap(alice)).has(publicName('titan', 'echo')), '未受影响的服务器保持已加载')
    await suite.patchServers(servers => { delete servers.helios.enabled })
    await waitFor('重新启用后可以加载', async () => { await callOk(alice, 'mcp_load', { server: 'helios', tool: 'echo' }) })
    assert.ok(textOf(await callOk(alice, publicName('helios', 'echo'), { text: 'again' })).includes('echo:helios:again'))
  })

  await step(t, suite, '卸载：mcp_unload 后工具从本会话的列表消失、不能调用；另一个会话的加载不受影响，最后一个会话释放时才停上游', async () => {
    await load(bob, 'bob', { server: 'titan', tool: 'echo' })
    assert.deepEqual(await own(bob), [publicName('titan', 'echo')])
    assert.equal(dataOf(await unload(alice, 'alice', 'titan')).released, true)
    assert.deepEqual([...(await toolMap(alice)).keys()].filter(name => name.startsWith('mcp__titan')), [])
    await callRejected(alice, publicName('titan', 'echo'), { text: 'late' })
    assert.ok(textOf(await callOk(bob, publicName('titan', 'echo'), { text: 'bob' })).includes('echo:titan:bob'),
      '另一个会话仍在使用，上游不应停止')
    assert.equal(dataOf(await unload(bob, 'bob', 'titan')).released, true)
    await waitUntilStopped(titanPid, 'titan')
    assert.deepEqual(await own(bob), [])
    assert.equal(dataOf(await unload(alice, 'alice', 'helios')).released, true)
    assert.deepEqual(await own(alice), [])
    await waitFor('最后一个会话释放后断开 HTTP 上游连接', async () => {
      assert.equal(helios.counters.openSessions, 0)
    })
  })
})
