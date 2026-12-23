import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { filterMcpTools, parseMcpToolFilter } from '../dist/mcp-tool-filter.js'

const tools = [
  { name: 'create_workitem' },
  { name: 'get_workitem' },
  { name: 'delete_workitem' },
  { name: 'list_pipelines' },
]

const visible = rules => filterMcpTools(tools, parseMcpToolFilter(rules)).visible.map(tool => tool.name)

describe('mcp-tool-filter', () => {
  it('没有规则时不隐藏任何工具', () => {
    assert.equal(visible(undefined).length, 4)
    assert.equal(visible([]).length, 4)
  })

  it('普通条目作为保留列表', () => {
    assert.deepStrictEqual(visible(['create_workitem', 'get_workitem']), ['create_workitem', 'get_workitem'])
  })

  it('带感叹号的条目作为排除列表', () => {
    assert.deepStrictEqual(visible(['!delete_*']), ['create_workitem', 'get_workitem', 'list_pipelines'])
  })

  it('先按保留列表筛，再应用排除列表', () => {
    assert.deepStrictEqual(visible(['*item*', '!delete_*']), ['create_workitem', 'get_workitem'])
  })

  it('统计被隐藏的数量', () => {
    assert.equal(filterMcpTools(tools, parseMcpToolFilter(['get_workitem'])).hidden, 3)
    assert.deepStrictEqual(filterMcpTools(tools, parseMcpToolFilter(['!*'])).visible, [])
  })

  it('转义正则元字符', () => {
    assert.deepStrictEqual(visible(['a.b']), [])
    assert.deepStrictEqual(visible(['create_workitem']), ['create_workitem'])
  })

  it('区分大小写匹配', () => {
    assert.deepStrictEqual(visible(['Get_Workitem']), [])
  })

  it('忽略格式错误的存储值', () => {
    assert.equal(visible({ nope: true }).length, 4)
    assert.equal(visible([1, null, '   ', true]).length, 4)
    assert.deepStrictEqual(visible('create_workitem'), ['create_workitem'])
  })
})
