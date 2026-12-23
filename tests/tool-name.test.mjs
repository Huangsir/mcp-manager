import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mcpToolPublicName } from '../dist/mcp-tool-name.js'

// 这些固定样例钉住的是 harness `mcp-client` 公布的命名约定
// （@deepseek-ai/dsh-mcp-client 里的 `publicToolName`）。同一个工具无论由哪个载体注册，
// 都必须叫同一个名字。
describe('mcpToolPublicName', () => {
  it('干净的名称原样拼接', () => {
    assert.equal(mcpToolPublicName('github', 'create_issue'), 'mcp__github__create_issue')
    assert.equal(mcpToolPublicName('everything', 'get-sum'), 'mcp__everything__get-sum')
  })

  it('替换非法字符并追加身份哈希', () => {
    const name = mcpToolPublicName('srv', 'admin.reset')
    assert.match(name, /^mcp__srv__admin_reset_[0-9a-f]{12}$/)
    assert.ok(name.length <= 64)
  })

  it('截断过长的名称并追加身份哈希', () => {
    const name = mcpToolPublicName('srv', 'a'.repeat(80))
    assert.equal(name.length, 64)
    assert.match(name, /_[0-9a-f]{12}$/)
    assert.equal(name.startsWith('mcp__srv__aaa'), true)
  })

  it('结果确定，并让不同身份保持不同的名字', () => {
    assert.equal(mcpToolPublicName('srv', 'admin.reset'), mcpToolPublicName('srv', 'admin.reset'))
    assert.notEqual(mcpToolPublicName('srv', 'admin.reset'), mcpToolPublicName('srv', 'admin_reset'))
  })
})
