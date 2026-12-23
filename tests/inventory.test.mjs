import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { renderMcpInventory } from '../dist/mcp-inventory.js'

const rows = (...names) => names.map(name => ({ name }))

describe('renderMcpInventory', () => {
  it('没有可加载的服务器时不产生任何内容', () => {
    assert.equal(renderMcpInventory([], 'dynamic'), '')
    assert.equal(renderMcpInventory([], 'lazy', true), '')
  })

  it('dynamic + search=true 时只列服务器名，并给出该模式实际存在的工具的引导', () => {
    assert.equal(renderMcpInventory(rows('github', 'yunxiao'), 'dynamic', true),
      'MCP servers available on demand (their tools are NOT listed individually until loaded):\n'
      + 'Before assuming a capability is unavailable — or falling back to a shell CLI (`gh`, `aws`, `kubectl`, '
      + '`curl`, ...) or raw HTTP for an external service — call `mcp_search` first with the user\'s original '
      + 'natural-language request (keep domain, system, and environment terms rather than reducing it to one vague '
      + 'keyword), and prefer the MCP tool it finds. If a first query returns nothing relevant, retry with different '
      + 'wording, or call `mcp_load` with a likely server name below to inspect its tools before concluding no tool '
      + 'exists.\n'
      + 'Call `mcp_load` with a server name below to add its tools to this session — pass `tool` for one tool and '
      + 'its argument schema, or `query` to add only what matches — and `mcp_unload` with the same name to release '
      + 'it again.\n'
      + '- github\n- yunxiao')
  })

  it('lazy + search=true 时只列服务器名，并给出该模式实际存在的工具的引导', () => {
    assert.equal(renderMcpInventory(rows('github', 'yunxiao'), 'lazy', true),
      'MCP servers available on demand (their tools are NOT listed individually until loaded):\n'
      + 'Before assuming a capability is unavailable — or falling back to a shell CLI (`gh`, `aws`, `kubectl`, '
      + '`curl`, ...) or raw HTTP for an external service — call `mcp_search` first with the user\'s original '
      + 'natural-language request (keep domain, system, and environment terms rather than reducing it to one vague '
      + 'keyword), and prefer the MCP tool it finds. If a first query returns nothing relevant, retry with different '
      + 'wording, or call `mcp_load` with a likely server name below to inspect its tools before concluding no tool '
      + 'exists.\n'
      + 'Call `mcp_load` with a server name below to list its tools — pass `tool` for one tool and its argument '
      + 'schema, or `query` to load only what matches — then `mcp_call` to invoke one, and `mcp_unload` with the '
      + 'same name to release it again.\n'
      + '- github\n- yunxiao')
  })

  it('search 关闭时（包括默认的 search=false）只点名该模式实际注册的工具', () => {
    const dynamic = renderMcpInventory(rows('github'), 'dynamic')
    const lazy = renderMcpInventory(rows('github'), 'lazy', false)

    assert.equal(dynamic,
      'MCP servers available on demand (their tools are NOT listed individually until loaded):\n'
      + 'Before assuming a capability is unavailable — or falling back to a shell CLI (`gh`, `aws`, `kubectl`, '
      + '`curl`, ...) or raw HTTP for an external service — check whether one of the servers below provides it '
      + 'and prefer the MCP tool. Call `mcp_load` with a server name below to add its tools to this session — '
      + 'pass `query` with the user\'s natural-language request or keywords to add only what matches, `tool` for '
      + 'one tool and its argument schema, or omit both to inspect all of that server\'s tools — and `mcp_unload` '
      + 'with the same name to release it again.\n'
      + '- github')
    assert.equal(lazy,
      'MCP servers available on demand (their tools are NOT listed individually until loaded):\n'
      + 'Before assuming a capability is unavailable — or falling back to a shell CLI (`gh`, `aws`, `kubectl`, '
      + '`curl`, ...) or raw HTTP for an external service — check whether one of the servers below provides it '
      + 'and prefer the MCP tool. Call `mcp_load` with a server name below to list its tools — pass `query` with '
      + 'the user\'s natural-language request or keywords to load only what matches, `tool` for one tool and its '
      + 'argument schema, or omit both to inspect all of that server\'s tools — then `mcp_call` to invoke one, '
      + 'and `mcp_unload` with the same name to release it again.\n'
      + '- github')
    assert.ok(!dynamic.includes('`mcp_search`'))
    assert.ok(!dynamic.includes('`mcp_call`'))
    assert.ok(!lazy.includes('`mcp_search`'))
  })

  it('无论 search 开关如何，都绝不把服务器描述写进系统提示', () => {
    const withExtra = [
      { name: 'yunxiao', description: '云效：任务与流水线' },
      { name: 'youmi-assetsmgr', description: '内部运维与资产平台，支持 mysql 与 K8s' },
    ]

    for (const search of [false, true]) {
      const text = renderMcpInventory(withExtra, 'dynamic', search)
      assert.ok(!text.includes('云效'))
      assert.ok(!text.includes('内部运维'))
      assert.deepStrictEqual(text.split('\n').filter(line => line.startsWith('- ')), [
        '- yunxiao',
        '- youmi-assetsmgr',
      ])
    }
  })

  it('每个名字按首次出现的顺序列一行，因为 mcp_load 把一个名字解析到一台服务器', () => {
    const text = renderMcpInventory(rows('dup', 'other', 'dup'), 'dynamic', true)
    assert.deepStrictEqual(text.split('\n').filter(line => line.startsWith('- ')), ['- dup', '- other'])
  })

  it('长列表里保留每一个服务器名，不截断', () => {
    const many = rows(...Array.from({ length: 40 }, (_, index) => `server-${index}`))
    const text = renderMcpInventory(many, 'dynamic', true)
    assert.deepStrictEqual(text.split('\n').filter(line => line.startsWith('- ')),
      many.map(row => `- ${row.name}`))
  })
})
