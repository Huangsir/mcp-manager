import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { editServers, loadConfig, paths, serverName, watchConfig, writeSettings } from '../dist/config.js'

test('默认读取两份配置，缺失时使用默认值', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-manager-config-'))
  try {
    const files = paths(join(dir, 'config.json'), join(dir, 'mcp.json'))
    const config = loadConfig(files)
    assert.equal(config.settings.host, '127.0.0.1')
    assert.equal(config.settings.port, 3333)
    assert.equal(config.settings.loading, 'lazy')
    assert.equal(config.settings.lifecycle.idleTimeoutSec, 300)
    assert.equal(Object.keys(config.servers).length, 0)
    editServers(files, servers => {
      servers.demo = { type: 'stdio', command: 'node', args: ['server.js'], description: '演示' }
    })
    assert.equal(loadConfig(files).servers.demo.description, '演示')
    assert.deepEqual(JSON.parse(await readFile(files.mcp, 'utf8')).mcpServers.demo.args, ['server.js'])
    writeSettings(files, { port: 0, loading: 'eager', optimize: { search: false, pageSize: 50 } })
    const settings = loadConfig(files).settings
    assert.equal(settings.port, 0)
    assert.equal(settings.loading, 'eager')
    assert.equal(settings.optimize.search, false)
    assert.equal(settings.optimize.pageSize, 50)
    writeSettings(files, { loading: 'dynamic' })
    assert.equal(loadConfig(files).settings.loading, 'dynamic')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('校验连接字段、名称和端口，错误不包含凭据', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-manager-invalid-'))
  try {
    const files = paths(join(dir, 'a.json'), join(dir, 'b.json'))
    assert.throws(() => paths(join(dir, 'same.json'), join(dir, 'same.json')), /不同/)
    assert.throws(() => serverName(' two\nlines '), /单行/)
    await writeFile(files.mcp, JSON.stringify({ mcpServers: { demo: {
      type: 'streamable-http', url: 'https://example.com/mcp', headers: { Authorization: 'secret-token' },
    } } }))
    const config = loadConfig(files)
    assert.equal(config.servers.demo.headers.Authorization, 'secret-token')
    await writeFile(files.mcp, '{"mcpServers":{"demo":{"type":"stdio","command":"node","env":{"TOKEN":"secret-token"')
    assert.throws(() => loadConfig(files), error => !error.message.includes('secret-token'))
    await writeFile(files.mcp, JSON.stringify({ mcpServers: {
      v4: { url: 'http://127.0.0.1:52053/mcp' }, local: { url: 'http://localhost:3333/mcp' }, v6: { url: 'http://[::1]:3333/mcp' },
    } }))
    for (const name of ['v4', 'local', 'v6']) assert.ok(loadConfig(files).servers[name].url.startsWith('http://'))
    await writeFile(files.mcp, JSON.stringify({ mcpServers: { demo: { type: 'http', url: 'ftp://example.com/mcp' } } }))
    assert.throws(() => loadConfig(files), /HTTP/)
    await writeFile(files.mcp, JSON.stringify({ mcpServers: { demo: { type: 'http', url: 'not-a-url' } } }))
    assert.throws(() => loadConfig(files), /HTTP/)
    await writeFile(files.config, JSON.stringify({ port: 65536 }))
    assert.throws(() => loadConfig(files), /程序配置无效/)
    await writeFile(files.config, JSON.stringify({ loading: 'sometimes' }))
    assert.throws(() => loadConfig(files), /程序配置无效/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('监听配置变化并忽略重复内容，内容无效时沿用上一次的配置，释放后不再回调', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-manager-watch-'))
  const sleeps = []
  const wait = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); sleeps.push(timer) })
  try {
    const files = paths(join(dir, 'config.json'), join(dir, 'mcp.json'))
    let current = loadConfig(files)
    const changes = []
    const errors = []
    const stop = watchConfig(files, () => current, next => { current = next; changes.push(next) }, error => errors.push(error))
    editServers(files, servers => { servers.demo = { type: 'stdio', command: 'node' } })
    let deadline = Date.now() + 3000
    while (changes.length === 0 && Date.now() < deadline) await wait(50)
    assert.equal(changes.length, 1)
    assert.equal(current.servers.demo.command, 'node')
    assert.deepEqual(errors, [undefined])
    await writeFile(files.mcp, '{ invalid')
    await wait(300)
    assert.equal(changes.length, 1)
    assert.ok(errors.at(-1))
    assert.equal(current.servers.demo.command, 'node', '内容无效时沿用上一次有效的配置')
    await writeFile(files.mcp, JSON.stringify({ mcpServers: { demo: { type: 'stdio', command: 'node', description: '修好了' } } }))
    deadline = Date.now() + 3000
    while (changes.length < 2 && Date.now() < deadline) await wait(50)
    assert.equal(changes.length, 2)
    assert.equal(errors.at(-1), undefined, '改对后清除错误')
    assert.equal(current.servers.demo.description, '修好了')
    stop()
    await writeFile(files.mcp, JSON.stringify({ mcpServers: { demo: { type: 'stdio', command: 'changed' } } }))
    await wait(300)
    assert.equal(changes.length, 2)
  } finally {
    for (const timer of sleeps) clearTimeout(timer)
    await rm(dir, { recursive: true, force: true })
  }
})
