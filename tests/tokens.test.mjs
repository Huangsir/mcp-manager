import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { estimateTokens, estimateToolTokens } from '../dist/mcp-tokens.js'

describe('estimateToolTokens', () => {
  it('按 schema 计量，因为定义的主要内容就是它', () => {
    const bare = estimateToolTokens({ name: 'ping', description: 'Ping.' })
    const schema = estimateToolTokens({
      name: 'ping',
      description: 'Ping.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Host to ping.' },
          count: { type: 'number', description: 'How many packets.' },
        },
        required: ['host'],
      },
    })
    assert.ok(schema > bare)
    assert.ok(bare > 0)
  })

  it('同样长度的中文文本比 ASCII 计得更高', () => {
    const ascii = estimateTokens('a'.repeat(40))
    const cjk = estimateTokens('测'.repeat(40))
    assert.ok(cjk > ascii)
    assert.equal(ascii, 10)
    assert.equal(cjk, 20)
  })

  it('绝不把一个定义报成零消耗，并计入它的标题', () => {
    assert.ok(estimateToolTokens({ name: 'x' }) > 0)
    assert.ok(estimateToolTokens({ name: 'x', title: 'A longer display name for the tool' })
      > estimateToolTokens({ name: 'x' }))
  })
})

describe('estimateTokens', () => {
  it('空字符串至少算一个 token', () => {
    assert.equal(estimateTokens(''), 1)
  })

  it('向上取整而不是向下', () => {
    assert.equal(estimateTokens('abcde'), 2)
  })
})
