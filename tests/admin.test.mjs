import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Admin } from '../dist/admin.js'
import { Manager } from '../dist/backend.js'
import { loadConfig, paths } from '../dist/config.js'

test('管理操作共用配置并拒绝覆盖已有服务器', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-manager-admin-'))
  const files = paths(join(dir, 'config.json'), join(dir, 'mcp.json'))
  const manager = new Manager(loadConfig(files), join(dir, 'catalog.sqlite'))
  const admin = new Admin(files, manager)
  const config = { type: 'stdio', command: 'node', enabled: false, description: '测试' }
  try {
    assert.equal(admin.state().servers.length, 0)
    await admin.action('put', { name: 'demo', config })
    assert.equal(admin.state().servers[0].enabled, false)
    assert.equal((await admin.action('get', { name: 'demo' })).config.command, 'node')
    await assert.rejects(admin.action('put', { name: 'demo', config }), /已存在/)
    await admin.action('put', { name: 'renamed', previous: 'demo', config })
    assert.equal(admin.state().servers[0].name, 'renamed')
    await admin.action('put', { name: 'other', config })
    await assert.rejects(admin.action('put', { name: 'other', previous: 'renamed', config }), /已存在/)
    await admin.action('enable', { name: 'renamed', enabled: false })
    const result = await admin.action('settings', { port: 0 })
    assert.equal(result.restart, true)
    assert.equal((await admin.action('settings', { port: 0 })).restart, false)
    await admin.action('remove', { name: 'renamed' })
    await admin.action('remove', { name: 'other' })
    assert.equal(admin.state().servers.length, 0)
    await assert.rejects(admin.action('get', { name: 'missing' }), /找不到/)
    await assert.rejects(admin.action('unsupported', {}), /不支持/)
  } finally {
    await manager.close()
    await rm(dir, { recursive: true, force: true })
  }
})
