import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { matchServerTools, matchTools, toolMatchesQuery } from '../dist/mcp-search.js'

const tool = (name, extra = {}) => ({ name, ...extra })

describe('matchTools', () => {
  it('空白查询返回全部工具', () => {
    const tools = [tool('a'), tool('b')]
    assert.deepStrictEqual(matchTools(tools, '   '), tools)
  })

  it('只匹配部分查询词的工具也列出，匹配到更多词的排在前面', () => {
    const tools = [
      tool('create_issue', { description: 'Open a work item' }),
      tool('list_projects', { description: 'List projects' }),
      tool('move_issue', { description: 'Move a work item between projects' }),
    ]
    const ranked = matchTools(tools, 'issue project').map(entry => entry.name)
    assert.equal(ranked.length, 3)
    assert.equal(ranked[0], 'move_issue')
  })

  it('一个查询词都不匹配的工具不列出', () => {
    const tools = [tool('create_issue', { description: 'Open a work item' }), tool('list_projects')]
    assert.deepStrictEqual(matchTools(tools, 'issue').map(entry => entry.name), ['create_issue'])
  })

  it('英文词按开头匹配，search 能找到 searching', () => {
    const tools = [
      tool('web_search', { description: 'Look up a page' }),
      tool('archive', { description: 'Searches old pages' }),
    ]
    assert.deepStrictEqual(matchTools(tools, 'search').map(entry => entry.name), ['web_search', 'archive'])
    // 反过来靠词干：查询里的 `searches` 能找到名称里的 `search`，名称命中仍排在描述命中之前。
    assert.deepStrictEqual(matchTools(tools, 'searches').map(entry => entry.name), ['web_search', 'archive'])
  })

  it('英文词按词干匹配，issues 找到 issue、searching 找到 search', () => {
    // 这些查询词都不是工具里对应词的开头：工具用的是同一个词的另一种形式。
    const tools = [
      tool('create_issue', { description: 'Open a work item' }),
      tool('run_query', { description: 'Run a saved query' }),
      tool('search', { description: 'Look up a page' }),
      tool('deploy', { description: 'Ship a build' }),
      tool('copy_file', { description: 'Copy one file' }),
    ]
    assert.deepStrictEqual(matchTools(tools, 'issues').map(entry => entry.name), ['create_issue'])
    assert.deepStrictEqual(matchTools(tools, 'queries').map(entry => entry.name), ['run_query'])
    assert.deepStrictEqual(matchTools(tools, 'searching').map(entry => entry.name), ['search'])
    assert.deepStrictEqual(matchTools(tools, 'deployment').map(entry => entry.name), ['deploy'])
    assert.deepStrictEqual(matchTools(tools, 'copied').map(entry => entry.name), ['copy_file'])
    assert.equal(toolMatchesQuery(tool('create_issue'), 'issues'), true)
  })

  it('只共享开头、其余无关的词不互相匹配', () => {
    // 词干化让每一对都保持不同，工具里的词也绝不会读作查询词的开头。
    const tools = [tool('git_add'), tool('go_build'), tool('format_c'), tool('git_status')]
    assert.deepStrictEqual(matchTools(tools, 'address'), [])
    assert.deepStrictEqual(matchTools(tools, 'google'), [])
    assert.deepStrictEqual(matchTools(tools, 'catalog'), [])
    assert.deepStrictEqual(matchTools(tools, 'github'), [])
  })

  it('一个词的每种拼法各自保留开头规则，与查询里的先后顺序无关', () => {
    // `log` 和 `logs` 词干相同，但只有 `log` 是 `login` 的开头：每种拼法都得保住自己的开头。
    const tools = [tool('login'), tool('filename'), tool('docker_run'), tool('copyright')]
    for (const query of ['logs log', 'log logs']) {
      assert.deepStrictEqual(matchTools(tools, query).map(entry => entry.name), ['login'])
    }
    assert.deepStrictEqual(matchTools(tools, 'file files').map(entry => entry.name), ['filename'])
    assert.deepStrictEqual(matchTools(tools, 'doc docs').map(entry => entry.name), ['docker_run'])
    assert.deepStrictEqual(matchTools(tools, 'copy copied').map(entry => entry.name), ['copyright'])
  })

  it('少于三个字母的片段只匹配它自己', () => {
    const tools = [
      tool('send_mail', { description: 'Send (e.g. HTML)' }),
      tool('lookup', { description: 'Enter the id of an item' }),
      tool('git_status', { description: 'Status of a repository' }),
      tool('json_query', { description: 'Run a query' }),
    ]
    assert.deepStrictEqual(matchTools(tools, 'git').map(entry => entry.name), ['git_status'])
    assert.deepStrictEqual(matchTools(tools, 'e-mail').map(entry => entry.name), ['send_mail'])
    assert.deepStrictEqual(matchTools(tools, 'identity'), [])
    assert.deepStrictEqual(matchTools(tools, 'js'), [])
  })

  it('在连续汉字中找到中文词，且只匹配字符相邻的位置', () => {
    const tools = [
      tool('capture_page', { description: '抓取网页并截图' }),
      tool('save_image', { description: '保存图片到相册' }),
    ]
    assert.deepStrictEqual(matchTools(tools, '截图').map(entry => entry.name), ['capture_page'])
    assert.deepStrictEqual(matchTools(tools, '网页').map(entry => entry.name), ['capture_page'])
    assert.deepStrictEqual(matchTools(tools, '图片').map(entry => entry.name), ['save_image'])
  })

  it('包含整个查询的中文描述排在只包含一部分的前面', () => {
    // 前两个在等长文本里都包含查询的每一部分，所以并列并保持列表顺序；第三个只包含「工具」。
    const tools = [
      tool('lookup', { description: '搜索工具的用法' }),
      tool('find', { description: '搜索工具在哪里' }),
      tool('hammer', { description: '一个工具' }),
    ]
    assert.deepStrictEqual(matchTools(tools, '搜索工具').map(entry => entry.name), ['lookup', 'find', 'hammer'])
  })

  it('匹配到少见词的工具排在匹配到常见词的前面', () => {
    // "issue" 出现在每个工具里，"deploy" 出现在两个里，所以匹配 "deploy" 的工具
    // 对 "issue deploy" 来说比不匹配的更有代表性。
    const tools = [
      tool('create_issue', { description: 'Open an issue' }),
      tool('deploy_scripts', { description: 'Ship the fix to an environment' }),
      tool('deploy_issue', { description: 'Ship the fix for an issue' }),
      tool('edit_issue', { description: 'Change an issue' }),
    ]
    assert.deepStrictEqual(matchTools(tools, 'issue deploy').map(entry => entry.name),
      ['deploy_issue', 'deploy_scripts', 'create_issue', 'edit_issue'])
  })

  it('忽略英文停用词，"search for issue" 与 "search issue" 的查询结果相同', () => {
    const tools = [
      tool('web_search', { description: 'Look up a page' }),
      tool('create_issue', { description: 'Open a work item' }),
      tool('unrelated', { description: 'Wait for the batch' }),
    ]
    assert.deepStrictEqual(matchTools(tools, 'search for issue').map(entry => entry.name), ['web_search', 'create_issue'])
    assert.deepStrictEqual(matchTools(tools, 'search issue').map(entry => entry.name), ['web_search', 'create_issue'])
  })

  it('只由停用词组成的查询什么都不匹配，而不是放宽到全部工具', () => {
    const tools = [tool('a'), tool('b')]
    assert.deepStrictEqual(matchTools(tools, 'the'), [])
    assert.equal(toolMatchesQuery(tool('a'), 'the'), false)
  })

  it('名称完全匹配排第一，其次是名称命中，再次是描述命中', () => {
    const tools = [
      tool('search_issues', { description: 'Search' }),
      tool('issues', { description: 'All issues' }),
      tool('create', { description: 'Create an issues entry' }),
    ]
    assert.deepStrictEqual(matchTools(tools, 'issues').map(entry => entry.name), ['issues', 'search_issues', 'create'])
  })

  it('不区分大小写，并做兼容性归一化', () => {
    const tools = [tool('Create_Issue', { description: 'ＦＵＬＬ width' })]
    assert.equal(matchTools(tools, 'create_issue').length, 1)
    assert.equal(matchTools(tools, 'full width').length, 1)
  })

  it('标识符按词拆开读，驼峰和下划线命名的工具可以按词搜到', () => {
    const tools = [tool('readMcpToolsCache'), tool('create_issue', { description: 'Open a work item' })]
    assert.deepStrictEqual(matchTools(tools, 'mcp tools cache').map(entry => entry.name), ['readMcpToolsCache'])
    assert.deepStrictEqual(matchTools(tools, 'mcp').map(entry => entry.name), ['readMcpToolsCache'])
  })

  it('通配符读作「无」，get_* 查的是 get 这个词', () => {
    const tools = [tool('get_issue'), tool('put_issue')]
    assert.deepStrictEqual(matchTools(tools, 'get_*').map(entry => entry.name), ['get_issue'])
  })

  it('相关度相同的工具保持服务器给出的顺序', () => {
    const tools = [tool('alpha_one'), tool('alpha_two')]
    assert.deepStrictEqual(matchTools(tools, 'alpha').map(entry => entry.name), ['alpha_one', 'alpha_two'])
  })

  it('toolMatchesQuery 与 matchTools 用的是同一个判定', () => {
    assert.equal(toolMatchesQuery(tool('get_issue', { description: 'Fetch one' }), 'fetch'), true)
    assert.equal(toolMatchesQuery(tool('get_issue'), 'fetch'), false)
    assert.equal(toolMatchesQuery(tool('get_issue'), ''), true)
  })
})

describe('matchServerTools', () => {
  const group = (description, tools) => ({ ...(description === undefined ? {} : { description }), tools })

  it('发现阶段忽略 URL 里的元数据，显式加载的查询保持原样', () => {
    const url = 'https://penpot.example.net/?screen=viewer&file-id=1&page-id=2&board-id=3&index=94&section=interactions'
    const tools = ['penpot_api_info', 'network_request', 'screen', 'file', 'page', 'board', 'index', 'interactions'].map(name => tool(name))
    const query = `你看看这个原型 ${url}`
    assert.deepStrictEqual(matchServerTools([group(undefined, tools)], query), [tools[0]])
    assert.ok(matchTools(tools, query).includes(tools[1]))
  })

  it('跨链接保留路径、周围文字，以及单标签主机名和 IP 主机', () => {
    const query = '（HTTP://localhost/project?screen=viewer），表结构 https://192.0.2.55:8080/#index'
    const tools = ['localhost', 'project', '表结构', '55', '8080', 'screen', 'index'].map(name => tool(name))
    assert.deepStrictEqual(matchServerTools([group(undefined, tools)], query).map(t => t.name).sort(),
      ['55', 'localhost', 'project', '表结构'])

    const hostTools = ['penpot', 'db8', 'api', 'alice', 'bob', 'network', '8080', 'screen', 'viewer'].map(name => tool(name))
    const matchHost = input => matchServerTools([group(undefined, hostTools)], input).map(t => t.name).sort()
    assert.deepStrictEqual(matchHost('看看 https://penpot.example.net...'), ['penpot'])
    assert.deepStrictEqual(matchHost(`https://${['alice', 'bob'].join(':')}@penpot.example.net./`), ['penpot'])
    assert.deepStrictEqual(matchHost('https://[2001:db8::1]:8080/api?screen=viewer'), ['api', 'db8'])
  })

  it('无法解析的链接按普通文本保留', () => {
    const tools = [tool('viewer')]
    assert.deepStrictEqual(matchServerTools([group(undefined, tools)], 'https://[?screen=viewer'), tools)
  })

  it('保留紧邻的文字、路径里成对的括号，以及逗号分隔的链接', () => {
    const tools = ['penpot', 'yapi', 'interface', 'bar', '表结构', 'network', 'screen', 'viewer'].map(name => tool(name))
    const match = query => matchServerTools([group(undefined, tools)], query).map(t => t.name).sort()

    assert.deepStrictEqual(match('[图](https://penpot.example.net/?screen=viewer)表结构'), ['penpot', '表结构'])
    assert.deepStrictEqual(match('[文档](https://penpot.example.net/wiki/Foo_(bar)?screen=viewer)表结构'), ['bar', 'penpot', '表结构'])
    assert.deepStrictEqual(match('https://penpot.example.net/?screen=viewer：表结构'), ['penpot', '表结构'])
    assert.deepStrictEqual(match('https://penpot.example.net/?screen=viewer（表结构）'), ['penpot', '表结构'])
    assert.deepStrictEqual(match('https://penpot.example.net/?fields=screen,viewer,https://yapi.example.org/interface'), ['interface', 'penpot', 'yapi'])
    assert.deepStrictEqual(match('[a](https://penpot.example.net/?screen=viewer)[b](https://yapi.example.org/interface)'), ['interface', 'penpot', 'yapi'])
  })

  it('路径里含有非法的百分号编码时，仍然裁剪 URL', () => {
    const tools = ['penpot', 'interface', 'network', 'screen', 'viewer', 'index', 'https'].map(name => tool(name))
    assert.deepStrictEqual(
      matchServerTools([group(undefined, tools)], 'https://penpot.example.net/interface/%FF?screen=viewer#index').map(t => t.name).sort(),
      ['interface', 'penpot'],
    )
  })

  it('成千个相邻的 Markdown 链接线性处理，不会爆栈', () => {
    const tools = ['penpot', '表结构', 'network', 'screen'].map(name => tool(name))
    const query = '[a](https://penpot.example.net/?screen=viewer)'.repeat(2000) + '表结构'
    assert.deepStrictEqual(matchServerTools([group(undefined, tools)], query).map(t => t.name).sort(),
      ['penpot', '表结构'])
  })

  it('行描述里的词若与同一行的可见工具名匹配，则把该工具提上来', () => {
    const groups = [
      group('访问生产和测试环境中的 MySQL、ClickHouse 数据库及数据表。', [
        tool('archery_check_workflow_sql', { description: '上线前 SQL 预检查' }),
        tool('mysql_query', { description: '查询指定 MySQL 实例的信息，支持执行只读 SQL 查询语句' }),
        tool('clickhouse_query', { description: '查询指定 ClickHouse 实例的信息，确认列结构' }),
        tool('mysql_kill', { description: '终止指定 MySQL 实例上正在运行的查询' }),
      ]),
      group(undefined, [tool('yapi_get_project', { description: '查看 YApi 项目详情：环境域名表' })]),
    ]
    const query = '帮我看看现在测试环境的表结构里，opr的测试环境，关于qianchuan，有哪些表'
    const hits = matchServerTools(groups, query).map(entry => entry.name)
    assert.ok(hits.includes('mysql_query'))
    assert.ok(hits.includes('clickhouse_query'))
    assert.ok(hits.includes('archery_check_workflow_sql'))
    const plain = matchTools(groups.flatMap(entry => entry.tools), query).map(entry => entry.name)
    assert.ok(!plain.includes('mysql_query'))
  })

  it('只出现在工具描述、从未出现在任何可见工具名里的英文描述词不用于扩展', () => {
    const groups = [
      group('访问测试环境的 MySQL 数据库，提供 api 接口', [
        tool('mysql_query', { description: 'Run read-only SQL via api' }),
        tool('other_tool', { description: 'Generic api helper' }),
      ]),
    ]
    assert.deepStrictEqual(matchServerTools(groups, '测试环境的表结构'), [])
  })

  it('没有描述提起任何工具时，非 URL 查询的结果与 matchTools 完全相同', () => {
    const tools = [
      tool('fetch_record', { description: 'Fetch one issue' }),
      tool('get_issue', { description: 'Read one' }),
    ]
    const cases = [
      [[group(undefined, tools)], 'issue'],
      [[group('专门处理常见问题的中文说明', tools)], '看看问题 issue'],
      [[group('获取 issue', tools)], 'issue'],
    ]
    for (const [groups, query] of cases) {
      const expected = matchTools(tools, query).map(entry => entry.name)
      assert.deepStrictEqual(expected, ['get_issue', 'fetch_record'])
      assert.deepStrictEqual(matchServerTools(groups, query).map(entry => entry.name), expected)
    }
  })

  it('不按非拉丁描述词扩展，也不按查询已经匹配到的词扩展', () => {
    // 纯数字和中文词即使匹配工具名也绝不提取出来。
    const nonLatin = [
      group('测试环境 2025 专用表', [tool('report_2025'), tool('专用_工具')]),
    ]
    assert.deepStrictEqual(matchServerTools(nonLatin, '测试环境'), [])

    // 查询已经匹配到的词不能再当作扩展词算第二次，否则第二行里得分相同的工具会超过第一行的工具。
    const alreadyMatched = [
      group(undefined, [tool('get_issue')]),
      group('获取 issue', [tool('put_issue')]),
    ]
    assert.deepStrictEqual(matchServerTools(alreadyMatched, 'issue').map(entry => entry.name), ['get_issue', 'put_issue'])
  })

  it('扩展只给描述被命中的那一行，绝不跨行', () => {
    const groups = [
      group('测试环境的 MySQL 数据库', [
        tool('archery_check_workflow_sql', { description: 'Check SQL' }),
        tool('mysql_query', { description: 'Run read-only SQL' }),
      ]),
      group(undefined, [tool('sql_kill', { description: 'Run SQL' })]),
    ]
    const names = matchServerTools(groups, '测试环境有哪些表').map(entry => entry.name)
    assert.deepStrictEqual(names, ['archery_check_workflow_sql', 'mysql_query'])
  })

  it('多行都命中查询时，每行的扩展词只留给本行', () => {
    const groups = [
      group('测试环境的 alpha 服务', [tool('alpha_tool'), tool('beta_in_first')]),
      group('测试环境的 beta 服务', [tool('beta_tool'), tool('alpha_in_second')]),
    ]
    assert.deepStrictEqual(matchServerTools(groups, '看看测试环境').map(entry => entry.name), ['alpha_tool', 'beta_tool'])
  })

  it('描述扩展的权重是直接查询命中的一半', () => {
    // `alpha_item` 在输入顺序里靠前，所以只要打平（权重 >= 1.0）它就会排在 `beta_item` 前面。
    // 两个词都出现在 3 个等长工具中的 1 个里，所以它们的 IDF 和长度归一化完全相同。
    const groups = [
      group('测试环境的 alpha 与 beta', [tool('alpha_item'), tool('beta_item')]),
      group(undefined, [tool('gamma_item')]),
    ]
    assert.deepStrictEqual(matchServerTools(groups, '测试环境 beta').map(entry => entry.name), ['beta_item', 'alpha_item'])
  })

  it('空白查询和只含停用词的查询，按 matchTools 的读法处理', () => {
    const groups = [group('MySQL', [tool('archery_sql'), tool('other')])]
    assert.deepStrictEqual(matchServerTools(groups, '   ').map(entry => entry.name), ['archery_sql', 'other'])
    assert.deepStrictEqual(matchServerTools(groups, 'the'), [])
  })

  it('可见工具全部被过滤掉的行直接跳过', () => {
    const groups = [group('测试环境的 MySQL', []), group(undefined, [tool('sql_runner', { description: 'Run SQL' })])]
    assert.deepStrictEqual(matchServerTools(groups, '看看测试环境的表'), [])
  })
})
