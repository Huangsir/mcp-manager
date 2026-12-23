import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  annotationSummary,
  applyAnnotationPolicy,
  decodeToolCursor,
  encodeToolCursor,
  MCP_OPTIMIZE_DEFAULTS,
  paginateTools,
  parseMcpOptimizeFlags,
} from '../dist/mcp-optimize.js'

const tool = (name, extra = {}) => ({ name, ...extra })

describe('parseMcpOptimizeFlags', () => {
  it('输入不是设置对象时回落到默认值', () => {
    assert.deepStrictEqual(parseMcpOptimizeFlags(undefined), MCP_OPTIMIZE_DEFAULTS)
    assert.deepStrictEqual(parseMcpOptimizeFlags('nonsense'), MCP_OPTIMIZE_DEFAULTS)
    assert.deepStrictEqual(parseMcpOptimizeFlags([1, 2]), MCP_OPTIMIZE_DEFAULTS)
    assert.deepStrictEqual(parseMcpOptimizeFlags({}), MCP_OPTIMIZE_DEFAULTS)
  })

  it('写错的字段收敛到默认值，其余字段保持不变', () => {
    // 设置文档可能被人手工编辑：一个笔误不能把其它字段一起带走。
    const flags = parseMcpOptimizeFlags({ search: 'yes', namesOnly: false })
    assert.equal(flags.search, MCP_OPTIMIZE_DEFAULTS.search)
    assert.equal(flags.namesOnly, false)
  })

  it('页大小越界时夹到范围内，而不是拒绝', () => {
    assert.equal(parseMcpOptimizeFlags({ pageSize: 0 }).pageSize, 1)
    assert.equal(parseMcpOptimizeFlags({ pageSize: 10_000 }).pageSize, 50)
    assert.equal(parseMcpOptimizeFlags({ pageSize: 12.6 }).pageSize, 13)
    assert.equal(parseMcpOptimizeFlags({ pageSize: Number.NaN }).pageSize, MCP_OPTIMIZE_DEFAULTS.pageSize)
  })

  it('忽略已移除的手动缓存有效期设置', () => {
    assert.deepStrictEqual(parseMcpOptimizeFlags({ catalogTtlMs: 0 }), MCP_OPTIMIZE_DEFAULTS)
    assert.equal(Object.hasOwn(parseMcpOptimizeFlags({ catalogTtlMs: 1e12 }), 'catalogTtlMs'), false)
  })
})

describe('applyAnnotationPolicy', () => {
  const destructive = tool('drop_table', { annotations: { destructiveHint: true } })
  const plain = tool('read_file', { annotations: { readOnlyHint: true } })
  const silent = tool('unknown')

  it('策略关闭时全部保留', () => {
    const selection = applyAnnotationPolicy([destructive, plain, silent], MCP_OPTIMIZE_DEFAULTS)
    assert.equal(selection.visible.length, 3)
    assert.equal(selection.hidden, 0)
  })

  it('只隐藏明确声明为破坏性的工具', () => {
    // 规范把缺省的 destructiveHint 当作 true，所以若把「缺省」也读成破坏性，
    // 就会隐藏所有未标注服务器上的每一个工具。
    const policy = { ...MCP_OPTIMIZE_DEFAULTS, hideDestructive: true }
    const selection = applyAnnotationPolicy([destructive, plain, silent], policy)
    assert.deepStrictEqual(selection.visible.map(entry => entry.name), ['read_file', 'unknown'])
    assert.equal(selection.hidden, 1)
  })
})

describe('annotationSummary', () => {
  it('只报告服务器实际公布的提示', () => {
    const policy = MCP_OPTIMIZE_DEFAULTS
    assert.deepStrictEqual(
      annotationSummary(tool('a', { annotations: { readOnlyHint: true, idempotentHint: true } }), policy),
      ['read-only', 'idempotent'],
    )
    assert.deepStrictEqual(
      annotationSummary(tool('b', { annotations: { destructiveHint: true, openWorldHint: true } }), policy),
      ['destructive', 'open-world'],
    )
  })

  it('没有注解、或设置关闭时什么都不报告', () => {
    assert.deepStrictEqual(annotationSummary(tool('a'), MCP_OPTIMIZE_DEFAULTS), [])
    const off = { ...MCP_OPTIMIZE_DEFAULTS, annotations: false }
    assert.deepStrictEqual(annotationSummary(tool('a', { annotations: { readOnlyHint: true } }), off), [])
  })
})

describe('paginateTools', () => {
  const items = ['a', 'b', 'c', 'd', 'e']

  it('返回第一页并附带下一页的游标', () => {
    const page = paginateTools(items, undefined, 2)
    assert.deepStrictEqual(page.page, ['a', 'b'])
    assert.equal(page.offset, 0)
    assert.equal(page.total, 5)
    assert.notEqual(page.nextCursor, undefined)
  })

  it('走到末尾后不再提供游标', () => {
    const first = paginateTools(items, undefined, 2)
    const second = paginateTools(items, first.nextCursor, 2)
    const third = paginateTools(items, second.nextCursor, 2)
    assert.deepStrictEqual(second.page, ['c', 'd'])
    assert.deepStrictEqual(third.page, ['e'])
    assert.equal(third.nextCursor, undefined)
  })

  it('偏移量越过末尾时返回空页而不是崩溃', () => {
    const page = paginateTools(items, encodeToolCursor(99), 2)
    assert.deepStrictEqual(page.page, [])
    assert.equal(page.nextCursor, undefined)
  })

  it('拒绝不是本次构建签发的游标', () => {
    assert.throws(() => paginateTools(items, 'not-a-cursor', 2), /invalid cursor/)
    assert.throws(() => decodeToolCursor(''), /invalid cursor/)
    assert.throws(() => decodeToolCursor('o-1'), /invalid cursor/)
  })

  it('不透明游标能把偏移量原样来回转换', () => {
    assert.equal(decodeToolCursor(encodeToolCursor(41)), 41)
  })
})
