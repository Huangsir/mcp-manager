/* mcp-manager 管理页。原生 JS，无依赖、不外载。
 *
 * 结构：文案 → DOM 小工具 → spec 解析（移植自 dsh-mcp-manager/src/mcp-spec.ts）→ 密钥字段
 * （移植自 dsh-mcp-manager/src/client/credential-fields.ts）→ API → 状态 → 控件工厂
 * → 提示条 → 服务器列表 → 设置页 → 编辑弹窗 → 启动。
 *
 * 纪律：服务端返回的文本一律经 textContent 进文档，不拼 HTML；innerHTML 只用于本文件内的常量 SVG。
 * 不轮询：首屏加载、每次写操作之后、窗口重新可见时重拉 state。
 */
(() => {
  'use strict'

  // ───────── 文案 ─────────

  const T = {
    loading: '正在读取……',
    rosterCount: '{n} 行 · 已启用 {m}',
    rosterMatched: '匹配 {n} / 共 {m} 行',
    searchBoth: '筛选名称或描述',
    searchName: '筛选名称',
    searchLabelBoth: '按名称或描述筛选服务器',
    searchLabelName: '按名称筛选服务器',
    editHint: '点击卡片打开编辑',
    emptyTitle: '还没有 MCP 服务器',
    emptyHint: '点「新增 MCP」粘贴一段连接 JSON，保存后出现在这里。',
    noMatchTitle: '没有匹配的服务器',
    noMatchHint: '换个关键词，或清空筛选框。',
    loadFailed: '读取失败：{reason}',
    retry: '重试',
    loadingList: '正在读取服务器列表',
    refreshing: '正在刷新列表……',
    tools: '{n} 个工具',
    toolsFiltered: '{n} / {m} 个工具',
    tokens: '≈{n} token',
    toolsUnread: '工具数未读取',
    toolsReading: '正在读取工具数…',
    toolsHint: '工具数与 token 来自最近一次读取的记录，这个列表不会为了计数去启动服务器。',
    fetchedAt: '{time} 读取',
    connected: '已连接',
    starting: '启动中',
    stopping: '停止中',
    switchLabel: '{name}：启用',
    toggleFailed: '这次开关没有生效：{reason}',
    noticeEnabled: '已启用 MCP 服务器',
    noticeDisabled: '已禁用 MCP 服务器',
    noticeAdded: '已新增 MCP 服务器',
    noticeSaved: '已保存 MCP 服务器',
    noticeRemoved: '已删除 MCP 服务器',

    modeTitle: 'MCP 加载方式',
    lazy: '延迟加载',
    dynamic: '动态插入',
    eager: '全部加载',
    modeLabel: 'MCP 加载方式',
    factTerms: {
      timing: '加载时机',
      tools: '工具怎么交给模型',
      call: '模型怎么调用',
      cache: '对请求缓存的影响',
      rules: '按行设置的工具规则',
      close: '自动关闭',
    },
    facts: {
      lazy: {
        timing: '客户端连接后不启动任何服务器；模型调用 mcp_load 时才启动那一台，已经在运行的直接复用。',
        tools: '不注册业务工具；只把 mcp_load 返回的一份文字清单（工具名、描述、需要时的参数格式）放进对话。',
        call: '模型通过 mcp_call 转发调用：参数由模型照清单里的格式填写，发送前不做校验。',
        cache: '业务工具不进工具列表，加载不会打断请求缓存前缀；清单文字本身占用少量 token。',
        rules: '生效：清单里和可调用的，都只有勾选的工具。',
        close: '适用：本地（stdio）服务器按「自动关闭」设置停止，下次调用时重新启动。',
      },
      dynamic: {
        timing: '与延迟加载相同：客户端连接后不启动任何服务器；模型调用 mcp_load 时才启动那一台，已经在运行的直接复用。',
        tools: 'mcp_load 选中的工具以「mcp__服务器名__工具名」加入本会话的工具列表，带真实参数格式，随每次请求发给模型；程序同时通知客户端刷新列表。',
        call: '模型直接按工具名调用；参数由模型按声明的格式填写，原样转发给服务器。',
        cache: '每次加载或卸载都会改变工具列表，请求缓存前缀从工具定义处重新计算；未加载的工具不占 token。',
        rules: '生效：加入工具列表和可调用的，都只有勾选的工具。',
        close: '适用：本地（stdio）服务器按「自动关闭」设置停止，下次调用时重新启动。',
      },
      eager: {
        timing: '客户端连接后第一次获取工具列表时，会连接每一台已启用的服务器，并在这段会话里保持连接。',
        tools: '每台服务器的工具以「mcp__服务器名__工具名」列入工具列表，带真实参数格式，随每次请求发给模型。',
        call: '模型直接按工具名调用；参数由模型按声明的格式填写，原样转发给服务器。',
        cache: '工具列表在运行期间固定不变，请求缓存前缀稳定；代价是每次请求都带上全部工具定义。',
        rules: '生效：勾选掉的工具不注册也不能调用，其余全部加载。',
        close: '不适用：「自动关闭」的空闲计时对它们没有作用，连接保持到使用它的会话结束。',
      },
    },
    modeSaveFailed: '加载方式没有保存：{reason}',

    lifecycleTitle: '本地服务器自动关闭',
    lifecycleHint: '用命令启动的本地 MCP 服务器（比如 npx …），没人在用的时候可以自动关掉，省内存；下次用到时会重新启动。远程（HTTP）服务器不是在本机启动的，不受影响。',
    lifecycleLabel: '关闭方式',
    lifecycleDefaultDesc: 'stdio 运行的 MCP 服务的关闭方式。',
    lifecycleInherit: '跟随默认',
    lifecycleModes: { idle: '空闲超时', 'per-call': '即用即停', 'keep-alive': '常驻' },
    lifecycleTimeout: '空闲多久后关闭（秒）',
    lifecycleDesc: {
      idle: '上一次调用结束 {n} 秒后关闭；下次调用时重新启动，所以停止后的第一次调用会慢一些。',
      'per-call': '每次调用结束就关闭；下一次调用重新启动服务器，所以每次调用都要等待启动。',
      'keep-alive': '从不自动关闭；直到 mcp-manager 退出。',
      inherit: '跟随「设置」页的默认关闭方式。',
    },

    searchTitle: '工具检索',
    searchHint: '不加载整台服务器也能按用途找到工具。',
    searchLabel: '工具检索（mcp_search）',
    searchDesc: '注册 mcp_search，让模型用关键词在已发现的全部 MCP 工具里查找，只返回命中的工具名与一行描述，不把参数 schema 带进上下文。关闭后模型只能自己猜该加载哪台服务器。',
    searchIndexLabel: '检索时索引未缓存的服务器',
    searchIndexDesc: '打开后，检索会为还没有工具目录的服务器临时连一次，结果写入缓存。关闭时检索只回答已缓存的服务器，并把未能查看的服务器名列出来，让模型先加载它们。',
    pageSizeLabel: '每次列出条数',
    pageSizeDesc: 'mcp_load / mcp_search 一次最多列出多少条工具；更长时结果会带 nextCursor，模型可以继续翻页，不必一次把整台服务器的工具倒进上下文。',
    pageSizeInvalid: '请输入 1–50 的整数',
    loadTitle: '加载与列出',
    loadHint: '一次调用把多少内容放进上下文。',
    namesOnlyLabel: '默认只列工具名与描述',
    namesOnlyDesc: '开启后 mcp_load 默认不返回参数 schema；模型确定要调用某个工具时，再用 mcp_load 的 tool 参数按名字取那一个的完整参数。关闭则每次列出都带完整参数。',

    catalogTitle: '工具目录缓存',
    catalogHint: '工具目录缓存在 mcp-manager 里，重启后可复用；保存配置后会后台读取。「刷新」重新连接服务器读取目录，本地服务器会临时启动一次；「清空」删掉全部缓存。',
    catalogSummary: '已缓存 {servers} 台服务器 / {tools} 个工具',
    catalogEmpty: '还没有缓存任何服务器目录。保存配置后、模型加载或检索过一台服务器，或手动刷新后，这里才会出现记录。',
    catalogRefresh: '刷新',
    catalogClear: '清空缓存',
    catalogRefreshing: '正在连接服务器并刷新目录（本地服务器会临时启动一次）……',
    catalogClearing: '正在清空全部目录缓存……',
    catalogRefreshed: '已刷新工具目录。',
    catalogCleared: '已清空工具目录缓存。',
    catalogRefreshFailed: '目录刷新未完成：{reason}。可重试刷新。',
    catalogClearFailed: '清空未完成：{reason}。可重试。',

    safetyTitle: '工具注解与安全',
    safetyHint: 'MCP 注解是服务器的自我声明，规范要求客户端按不可信处理，所以这里只作为提示展示。',
    annotationsLabel: '列出时带工具注解',
    annotationsDesc: '在工具列表里附带服务器声明的 read-only / destructive / idempotent / open-world 提示，让模型在调用前就知道哪些操作会改数据。',
    hideDestructiveLabel: '隐藏声明为破坏性的工具',
    hideDestructiveDesc: '把 annotations.destructiveHint 为 true 的工具从可见集合里去掉：既不注册也不能调用。只认显式声明，没有注解的工具不受影响；下一次加载生效。',

    listenTitle: '监听地址',
    listenHint: '修改后需重启 mcp-manager 生效。程序不做身份验证，监听范围决定谁能访问。',
    hostLabel: '主机',
    hostDesc: '监听的网卡地址；127.0.0.1 只允许本机访问。',
    portLabel: '端口',
    portDesc: '1–65535。',
    hostInvalid: '请输入主机名或 IP 地址。',
    portInvalid: '请输入 1–65535 的端口。',
    saving: '保存中',
    saveFailed: '保存失败',
    saveFailure: '保存失败：{reason}',
    restartNeeded: '已保存，重启 mcp-manager 后生效。',

    addTitle: '新增 MCP 服务器',
    editTitle: '编辑 MCP 服务器',
    close: '关闭',
    cancel: '取消',
    save: '保存',
    savingLong: '保存中……',
    remove: '删除',
    removing: '正在删除……',
    required: '请填写服务器名',
    jsonInvalid: 'JSON 格式或字段不合法',
    missingCommand: '缺少 command：stdio 行没有启动命令',
    missingUrl: '缺少 url：HTTP 行没有服务地址',
    saveFailedReason: '保存失败：{reason}',
    removeFailedReason: '这次删除没有生效：{reason}',
    probe: '探测连接',
    probeIdle: '可先探测连接，也可直接保存；探测不会保存 MCP 配置。',
    probePending: '正在探测连接并读取工具目录……',
    probeSuccess: '连接成功：{n} 个工具。MCP 配置尚未保存。',
    probeFailed: '连接探测失败：{reason}。可重试，或直接保存配置。',
    readConfigPending: '正在读取这行的配置……',
    readConfigFailed: '读取配置失败：{reason}',

    toolsNeedsName: '先填写服务器名，才能读取工具列表。',
    toolsNone: '还没有工具清单，点「刷新」连接读取。',
    toolsNoneAdd: '先填写服务器名与 JSON 配置，再点「探测连接」或「刷新」读取工具。',
    toolsEmpty: '这台服务器没有提供任何工具。',
    toolsEmptyMatch: '没有匹配的工具。',
    toolsFailed: '读取工具列表失败：{reason}。可点「刷新」重试。',
    toolsCountChecked: '{n} / {m} 已勾选',
    toolsAll: '全选',
    toolsNoneButton: '全不选',
    toolsRefresh: '刷新',
    toolsHint: '取消勾选则不加载进上下文：当前加载 ≈{n} token，取消 ≈{m} token。',
    toolTokens: '≈{n}',
    toolsCached: '工具列表来自上次读取的缓存，没有连接这台服务器。点「刷新」重新读取。',
    toolsLive: '工具列表来自刚才的连接读取。',
    toolsStale: 'JSON 配置已改动，清单可能过期；点「刷新」重新读取。',
    toolsFilterLabel: '筛选工具',

    credentialHint: 'env 与 headers 会随连接发出去。这里只遮住显示，改动会写回「配置」页的 JSON，保存时原样保存。',
    credentialUnreadable: 'JSON 暂时不可用：先到「配置」页把 JSON 改对，密钥才能编辑。',
    credentialEmpty: '这行配置里还没有密钥。',
    credentialNotEditable: 'env 或 headers 不是键值对象，无法在这里编辑；请到「配置」页直接修改 JSON。',
    credentialBusy: '正在读取这行的配置……',
    revealLabel: '显示密钥值',
  }

  // ───────── DOM 小工具 ─────────

  const $ = (selector, root = document) => root.querySelector(selector)
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  const failureText = cause => (cause instanceof Error ? cause.message : String(cause))
  const fmt = n => (Number.isFinite(n) ? n.toLocaleString('zh-CN') : String(n))
  const fill = (template, values) => template.replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match))

  /** 建元素。子节点只接受 Node；其它值转成文本节点，服务端文本因此永远进不了 HTML 解析。 */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag)
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue
        if (key === 'class') node.className = value
        else if (key === 'text') node.textContent = value
        else if (key === 'dataset') Object.assign(node.dataset, value)
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value)
        else node.setAttribute(key, value === true ? '' : String(value))
      }
    }
    for (const child of children) {
      if (child === undefined || child === null || child === false) continue
      node.append(child instanceof Node ? child : document.createTextNode(String(child)))
    }
    return node
  }

  const ICON = {
    close: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
    check: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><path d="M5.5 8l1.8 1.8L10.5 6.5"/></svg>',
  }

  /** 本文件内的常量 SVG。 */
  function icon(name) {
    const template = document.createElement('template')
    template.innerHTML = ICON[name]
    return template.content.firstElementChild
  }

  /** 重建 container 的内容；若焦点原本在里面，重建后落回同一序位的控件。 */
  function withFocus(container, rebuild) {
    const active = document.activeElement
    const targets = () => [...container.querySelectorAll('button, input, [tabindex]')]
    const had = active instanceof HTMLElement && container.contains(active)
    const index = had ? targets().indexOf(active) : -1
    rebuild()
    if (!had) return
    const next = targets()
    next[Math.min(index, next.length - 1)]?.focus({ preventScroll: true })
  }

  const fromControl = target => target instanceof Element && target.closest('button, input, select, textarea, a, label') !== null

  // ───────── spec 解析（移植自 dsh-mcp-manager/src/mcp-spec.ts）─────────

  const JSON_INDENT = 2
  const EXAMPLE_STDIO = { type: 'stdio', command: '', args: [], env: {} }
  const EXAMPLE_HTTP = { type: 'streamable-http', url: '', headers: {} }
  const stringRecord = value => (isRecord(value)
    ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, String(entry)]))
    : undefined)

  /**
   * 把一个 Claude 形状的服务器对象读成规范 spec。缺 type 时按 command / url 推断；
   * http / sse 归一为 streamable-http（本服务只支持这两种传输）。
   */
  function specFromObject(candidate) {
    const declared = candidate.type
    const type = declared === undefined
      ? (typeof candidate.command === 'string' ? 'stdio' : typeof candidate.url === 'string' ? 'streamable-http' : undefined)
      : declared
    if (type === 'stdio') {
      const command = candidate.command
      if (typeof command !== 'string' || command.trim() === '') throw new Error(T.missingCommand)
      const args = Array.isArray(candidate.args) ? candidate.args.map(String) : undefined
      const env = stringRecord(candidate.env)
      const cwd = typeof candidate.cwd === 'string' ? candidate.cwd : undefined
      return { type: 'stdio', command, ...(args === undefined ? {} : { args }), ...(env === undefined ? {} : { env }), ...(cwd === undefined ? {} : { cwd }) }
    }
    if (type === 'streamable-http' || type === 'http' || type === 'sse') {
      const url = candidate.url
      if (typeof url !== 'string' || url.trim() === '') throw new Error(T.missingUrl)
      const headers = stringRecord(candidate.headers)
      return { type: 'streamable-http', url, ...(headers === undefined ? {} : { headers }) }
    }
    throw new Error(T.jsonInvalid)
  }

  /** 一个未写完的对象声明的是哪种传输，不要求它完整。 */
  function transportKindOf(candidate) {
    const declared = candidate.type
    if (declared === 'stdio') return 'stdio'
    if (declared === 'streamable-http' || declared === 'http' || declared === 'sse') return 'http'
    if (declared !== undefined) return undefined
    if (typeof candidate.command === 'string') return 'stdio'
    return typeof candidate.url === 'string' ? 'http' : undefined
  }

  /** 接受裸 spec、单键命名映射、Claude 的 mcpServers 包裹；JSON 自带的名字随结果返回。 */
  function parseSpecValue(value) {
    if (!isRecord(value)) throw new Error(T.jsonInvalid)
    let root = value
    if (isRecord(root.mcpServers)) root = root.mcpServers
    let serverName
    if (root.type === undefined && root.command === undefined && root.url === undefined) {
      const pairs = Object.entries(root)
      if (pairs.length !== 1) throw new Error(T.jsonInvalid)
      const [name, entry] = pairs[0]
      if (!isRecord(entry)) throw new Error(T.jsonInvalid)
      serverName = name
      root = entry
    }
    const spec = specFromObject(root)
    return serverName === undefined ? { spec } : { spec, serverName }
  }

  function parseSpecText(text) {
    let value
    try {
      value = JSON.parse(text)
    } catch {
      throw new Error(T.jsonInvalid)
    }
    return parseSpecValue(value)
  }

  /** spec 摊平回 Claude 形状，用于显示与回写。 */
  function flattenSpec(spec) {
    if (spec.type === 'stdio') {
      const { command, args, env, cwd } = spec
      return { type: 'stdio', command, ...(args === undefined ? {} : { args }), ...(env === undefined ? {} : { env }), ...(cwd === undefined ? {} : { cwd }) }
    }
    const { url, headers } = spec
    return { type: 'streamable-http', url, ...(headers === undefined ? {} : { headers }) }
  }

  const specJsonText = value => JSON.stringify(value, null, JSON_INDENT)

  /** 启动命令里的程序名：去掉路径与脚本扩展名。 */
  function programName(command) {
    const last = command.split(/[\\/]/).at(-1) ?? command
    return last.replace(/\.(cmd|exe|ps1|js|mjs|cjs|py)$/i, '')
  }

  /** 只会启动别的程序的程序：单独一个 npx 不是名叫 npx 的服务器。 */
  const PACKAGE_RUNNERS = new Set(['bun', 'bunx', 'deno', 'dnx', 'node', 'npm', 'npx', 'pipx', 'pnpm', 'pnpx', 'python', 'python3', 'uv', 'uvx', 'yarn'])
  /** 指角色不指产品的主机标签，URL 取名时跳过。 */
  const GENERIC_HOST_LABELS = new Set(['mcp', 'www', 'api', 'server', 'sse', 'http', 'https'])

  /** 从启动命令或包参数推服务器名：去 scope、去 -mcp/-server 后缀、去版本。 */
  function serverNameFromCommand(command) {
    return programName(command)
      .replace(/^@[^/]+\//, '')
      .replace(/-mcp(-server)?$/, '')
      .replace(/-server$/, '')
      .replace(/@[^@]*$/, '')
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32)
  }

  /** spec 没带名字时它暗示的名字；地址与等待包名的启动器不给名。 */
  function serverNameFromSpec(spec) {
    if (spec.type === 'stdio') {
      const pkg = (spec.args ?? []).find(argument => !argument.startsWith('-'))
      if (pkg !== undefined) return serverNameFromCommand(pkg)
      return PACKAGE_RUNNERS.has(programName(spec.command)) ? '' : serverNameFromCommand(spec.command)
    }
    let host
    try {
      host = new URL(spec.url).hostname
    } catch {
      return ''
    }
    if (host === '' || /^[\d.]+$/.test(host)) return ''
    const labels = host.split('.').filter(label => label !== '')
    const label = labels.find(part => !GENERIC_HOST_LABELS.has(part)) ?? labels[0] ?? ''
    return serverNameFromCommand(label)
  }

  // ───────── 密钥字段（移植自 dsh-mcp-manager/src/client/credential-fields.ts）─────────

  /** 密钥映射所在的那个对象，拆开 mcpServers 与单键命名两种容器。 */
  function entryOf(decoded) {
    if (!isRecord(decoded)) return undefined
    const root = isRecord(decoded.mcpServers) ? decoded.mcpServers : decoded
    const keys = Object.keys(root)
    if (transportKindOf(root) === undefined && keys.length === 1) {
      const only = root[keys[0]]
      if (isRecord(only)) return only
    }
    return root
  }

  /** 读 JSON 框里的 env / headers；非字符串值按它的 JSON 文本显示。 */
  function credentialValues(json, kind) {
    let decoded
    try {
      decoded = JSON.parse(json)
    } catch {
      return undefined
    }
    const entry = entryOf(decoded)
    if (entry === undefined) return undefined
    const source = entry[kind]
    if (source === undefined) return { entries: [], editable: true }
    if (!isRecord(source)) return { entries: [], editable: false }
    return {
      entries: Object.entries(source).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]),
      editable: true,
    }
  }

  /** 把一个密钥值写回 JSON 框，其它字段原样保留。 */
  function credentialText(json, kind, key, value) {
    let decoded
    try {
      decoded = JSON.parse(json)
    } catch {
      return undefined
    }
    const entry = entryOf(decoded)
    if (entry === undefined) return undefined
    const source = entry[kind]
    if (source !== undefined && !isRecord(source)) return undefined
    entry[kind] = { ...(source ?? {}), [key]: value }
    return JSON.stringify(decoded, null, JSON_INDENT)
  }

  // ───────── API ─────────

  async function readJson(response) {
    let data = null
    try {
      data = await response.json()
    } catch {
      data = null
    }
    if (!response.ok) throw new Error(data && typeof data.error === 'string' ? data.error : `HTTP ${response.status}`)
    return data
  }

  const post = (action, body) => fetch(`api/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }).then(readJson)
  const fetchState = () => fetch('api/state', { cache: 'no-store' }).then(readJson)

  // ───────── 状态 ─────────

  const LIFECYCLE_MODES = ['idle', 'per-call', 'keep-alive']
  const LIFECYCLE_DEFAULTS = { mode: 'idle', idleTimeoutSec: 300 }

  /** 读一份可用的关闭策略：字段不可用时逐项回退。 */
  function normalizePolicy(value, fallback = LIFECYCLE_DEFAULTS) {
    const entry = isRecord(value) ? value : {}
    return {
      mode: LIFECYCLE_MODES.includes(entry.mode) ? entry.mode : fallback.mode,
      idleTimeoutSec: Number.isInteger(entry.idleTimeoutSec) && entry.idleTimeoutSec >= 1 ? entry.idleTimeoutSec : fallback.idleTimeoutSec,
    }
  }

  /** 服务端缺字段时按服务端默认值补齐（与 mcp-optimize.ts、mcp-lifecycle.ts 的默认一致）。 */
  function normalizeSettings(raw) {
    const s = isRecord(raw) ? raw : {}
    const optimize = isRecord(s.optimize) ? s.optimize : {}
    return {
      ...s,
      host: typeof s.host === 'string' ? s.host : '127.0.0.1',
      loading: ['lazy', 'dynamic', 'eager'].includes(s.loading) ? s.loading : 'lazy',
      optimize: {
        ...optimize,
        search: optimize.search !== false,
        searchIndex: optimize.searchIndex === true,
        namesOnly: optimize.namesOnly !== false,
        pageSize: Number.isInteger(optimize.pageSize) ? optimize.pageSize : 10,
        annotations: optimize.annotations !== false,
        hideDestructive: optimize.hideDestructive === true,
      },
      lifecycle: normalizePolicy(s.lifecycle),
    }
  }

  const state = {
    view: 'loading', // loading | error | ready
    settings: null,
    servers: [],
    error: null,
    loadError: '',
    refreshing: false,
    search: '',
    rowActions: new Map(), // name → { phase: 'enabling' | 'disabling' | 'failed', target, message }
    lastFetchAt: 0,
  }

  /** 按需加载（延迟加载、动态插入）才有的一组：检索、分页、只列名字、自动关闭、描述。 */
  const lazy = () => state.settings === null || state.settings.loading !== 'eager'

  const rosterBody = $('#rosterBody')
  const rosterCount = $('#rosterCount')
  const rosterSearch = $('#rosterSearch')
  const stateError = $('#stateError')
  const addButton = $('#addButton')
  const settingsPanel = $('#panel-settings')
  const toastHost = $('#toastHost')

  const dialog = $('#editor')
  const editorTitle = $('#editorTitle')
  const editorClose = $('#editorClose')
  const nameInput = $('#fieldName')
  const fieldDescription = $('#fieldDescription')
  const descInput = $('#fieldDescriptionInput')
  const jsonError = $('#jsonError')
  const jsonTextarea = $('#fieldJson')
  const fieldLifecycle = $('#fieldLifecycle')
  const probeButton = $('#probeButton')
  const probeHint = $('#probeHint')
  const editorLoading = $('#editorLoading')
  const toolsCount = $('#toolsCount')
  const toolsActions = $('#toolsActions')
  const toolsHint = $('#toolsHint')
  const toolsSource = $('#toolsSource')
  const toolsFilter = $('#toolsFilter')
  const toolsError = $('#toolsError')
  const toolsEmpty = $('#toolsEmpty')
  const toolsList = $('#toolsList')
  const toolsLoading = $('#toolsLoading')
  const editorError = $('#editorError')
  const removeButton = $('#removeButton')
  const cancelButton = $('#cancelButton')
  const saveButton = $('#saveButton')
  const credentialFields = $('#credentialFields')
  const probeField = probeButton.closest('.formField')

  // ───────── 控件工厂 ─────────

  function makeSwitch({ checked, label, labelledBy, title, onChange }) {
    const button = el('button', {
      type: 'button', role: 'switch', class: 'switch', 'aria-checked': checked ? 'true' : 'false',
      ...(labelledBy === undefined ? { 'aria-label': label } : { 'aria-labelledby': labelledBy }), title,
    }, el('span', { class: 'thumb', 'aria-hidden': 'true' }))
    // 点击时先自己翻转，再通知调用方；调用方可用 set() 用服务端结果覆盖。
    button.addEventListener('click', () => {
      const next = button.getAttribute('aria-checked') !== 'true'
      button.setAttribute('aria-checked', next ? 'true' : 'false')
      onChange(next)
    })
    return {
      root: button,
      set(value) { button.setAttribute('aria-checked', value ? 'true' : 'false') },
      setDisabled(value) { button.disabled = value },
      setLabel(next, nextTitle) { button.setAttribute('aria-label', next); if (nextTitle) button.setAttribute('title', nextTitle) },
    }
  }

  /** 分段控件（role=tablist，方向键与 Home/End 走动并改变选中）。 */
  function makeSegmented({ id, label, options, value, onChange }) {
    const root = el('div', { class: 'segmented', role: 'tablist', 'aria-label': label })
    const indicator = el('span', { class: 'segmentedIndicator', 'aria-hidden': 'true' })
    root.append(indicator)
    let current = value
    const buttons = options.map(option => {
      const button = el('button', { type: 'button', role: 'tab', id: `${id}-${option.value}`, class: 'segment', text: option.label })
      button.addEventListener('click', () => { if (option.value !== current) onChange(option.value) })
      root.append(button)
      return button
    })
    function sync() {
      const index = Math.max(0, options.findIndex(option => option.value === current))
      root.style.setProperty('--seg-count', String(options.length))
      root.style.setProperty('--seg-index', String(index))
      buttons.forEach((button, i) => {
        const active = i === index
        button.setAttribute('aria-selected', active ? 'true' : 'false')
        button.tabIndex = active ? 0 : -1
      })
    }
    root.addEventListener('keydown', event => {
      const index = options.findIndex(option => option.value === current)
      let next
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % options.length
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + options.length) % options.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = options.length - 1
      else return
      event.preventDefault()
      const option = options[next]
      if (option.value !== current) onChange(option.value)
      buttons[next].focus()
    })
    sync()
    return { root, update(next) { if (next !== undefined && next !== current) { current = next; sync() } } }
  }

  /** 页签（role=tablist）：方向键走动即切换，Home/End 到两端。 */
  function wireTabs(root, items, onChange) {
    const indicator = root.querySelector('.tabsIndicator')
    let current = Math.max(0, items.findIndex(item => item.button.getAttribute('aria-selected') === 'true'))
    function sync() {
      indicator.style.transform = `translateX(${current * 100}%)`
      items.forEach((item, i) => {
        const active = i === current
        item.button.setAttribute('aria-selected', active ? 'true' : 'false')
        item.button.tabIndex = active ? 0 : -1
        if (item.panel) item.panel.hidden = !active
      })
    }
    function select(i, focus) {
      const changed = i !== current
      current = i
      sync()
      if (changed) onChange(items[i].value)
      if (focus) items[i].button.focus()
    }
    items.forEach((item, i) => item.button.addEventListener('click', () => select(i, false)))
    root.addEventListener('keydown', event => {
      const i = items.findIndex(item => item.button === event.target)
      if (i < 0) return
      let next
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (i + 1) % items.length
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (i - 1 + items.length) % items.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = items.length - 1
      else return
      event.preventDefault()
      select(next, true)
    })
    sync()
    return { set(value) { const i = items.findIndex(item => item.value === value); if (i >= 0 && i !== current) select(i, false) } }
  }

  /** 失焦或回车提交的输入框：非法输入回退到上一次的值并说明原因；值没变不发请求。 */
  function commitInput(input, { parse, onCommit, onError = () => {} }) {
    let committed
    const commit = () => {
      const result = parse(input.value)
      if (result.error !== undefined) { input.value = String(committed ?? ''); onError(result.error); return }
      if (result.value === committed) return
      onCommit(result.value)
    }
    input.addEventListener('blur', commit)
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); commit() } })
    return {
      input,
      set(value) {
        committed = value
        if (document.activeElement !== input) input.value = String(value)
      },
    }
  }

  const FOLLOW_DEFAULT = 'default'

  /**
   * 自动关闭控件：一行（说明在左，状态与分段在右），下面是所选方式的秒数框与说明。
   * 值由持有者给回：override 为 undefined 表示跟随默认（仅 allowDefault 时可选）。
   */
  function makeLifecycle({ id, allowDefault, heading, statusEl, onChange }) {
    const options = [
      ...(allowDefault ? [{ value: FOLLOW_DEFAULT, label: T.lifecycleInherit }] : []),
      ...LIFECYCLE_MODES.map(mode => ({ value: mode, label: T.lifecycleModes[mode] })),
    ]
    let override
    let defaults = LIFECYCLE_DEFAULTS
    const current = () => override ?? defaults
    const selected = () => (override === undefined && allowDefault ? FOLLOW_DEFAULT : current().mode)
    const policyOf = choice => (choice === FOLLOW_DEFAULT ? current() : { ...current(), mode: choice })

    const secondsInput = el('input', { class: 'input numberInput', type: 'number', inputmode: 'numeric', id: `${id}-idle`, min: 1, 'aria-labelledby': `${id}-idle-label` })
    const seconds = commitInput(secondsInput, {
      parse: text => { const n = Number.parseInt(text, 10); return text.trim() !== '' && Number.isInteger(n) && n >= 1 ? { value: n } : { error: '' } },
      onCommit: value => onChange({ ...current(), idleTimeoutSec: value }),
    })
    const secondsField = el('div', { class: 'lifecycleField' },
      el('span', { class: allowDefault ? 'lifecycleFieldLabel' : 'lifecycleFieldLabel rowLabel', id: `${id}-idle-label`, text: T.lifecycleTimeout }),
      secondsInput)
    const panel = el('div', { class: 'lifecyclePanel', role: 'tabpanel' })
    const root = el('div', { class: 'lifecycle' })
    const head = el('div', { class: 'lifecycleHead' })
    if (heading) head.append(heading)
    const side = el('div', { class: 'lifecycleSide' })
    if (statusEl) side.append(statusEl)
    const segmented = makeSegmented({ id, label: T.lifecycleLabel, options, value: options[0].value, onChange: choice => onChange(policyOf(choice)) })
    side.append(segmented.root)
    head.append(side)
    root.append(head, panel)

    function renderPanel() {
      const sel = selected()
      const policy = current()
      panel.replaceChildren()
      panel.setAttribute('aria-labelledby', `${id}-${sel}`)
      if (policy.mode === 'idle') {
        panel.append(secondsField)
        seconds.set(policy.idleTimeoutSec)
        secondsInput.disabled = sel === FOLLOW_DEFAULT
        secondsInput.title = sel === FOLLOW_DEFAULT ? T.lifecycleDesc.inherit : ''
      }
      panel.append(el('p', { class: 'lifecycleDesc', text: fill(T.lifecycleDesc[sel === FOLLOW_DEFAULT ? 'inherit' : sel], { n: fmt(policy.idleTimeoutSec) }) }))
    }
    return {
      root,
      update(nextOverride, nextDefaults) {
        override = nextOverride
        defaults = nextDefaults
        segmented.update(selected())
        renderPanel()
      },
    }
  }

  // ───────── 提示条 ─────────

  function toast(text, tone = 'notice') {
    const hold = tone === 'error' ? 6000 : 3000
    const node = el('div', { class: 'toast', role: tone === 'error' ? 'alert' : 'status', style: `--toast-hold: ${hold}ms` })
    if (tone === 'success') node.append(el('span', { class: 'toastIcon', 'aria-hidden': 'true' }, icon('check')))
    node.append(el('span', { class: 'toastText', text }))
    toastHost.append(node)
    setTimeout(() => node.remove(), hold + 1200)
  }

  // ───────── 服务器列表 ─────────

  function toolMeta(server) {
    if (server.count === null || server.count === undefined) {
      return { text: server.refreshing === true ? T.toolsReading : T.toolsUnread, title: T.toolsHint }
    }
    const count = server.count
    const total = server.total
    let text = total !== null && total !== undefined && total !== count
      ? fill(T.toolsFiltered, { n: fmt(count), m: fmt(total) })
      : fill(T.tools, { n: fmt(count) })
    if (typeof server.tokens === 'number') text += ` · ${fill(T.tokens, { n: fmt(server.tokens) })}`
    let title = T.toolsHint
    if (typeof server.fetchedAt === 'number') title += ` ${fill(T.fetchedAt, { time: new Date(server.fetchedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) })}`
    return { text, title }
  }

  function skeleton() {
    return el('div', { class: 'skeletonList', 'aria-hidden': 'true' },
      ...Array.from({ length: 3 }, () => el('div', { class: 'skeletonRow' }, el('div', { class: 'skeletonBar' }), el('div', { class: 'skeletonBar' }))))
  }

  function emptyBlock(title, hint) {
    return el('div', { class: 'emptyBlock' }, el('p', { class: 'empty', text: title }), el('p', { class: 'emptyHint', text: hint }))
  }

  function rosterRow(server) {
    const action = state.rowActions.get(server.name)
    const pending = action && action.phase !== 'failed' ? action.phase : null
    const failure = action && action.phase === 'failed' ? action : null
    const enabled = pending === 'enabling' ? true : pending === 'disabling' ? false : server.enabled === true
    const status = pending === 'enabling'
      ? { label: T.starting, dot: 'warning' }
      : pending === 'disabling'
        ? { label: T.stopping, dot: 'warning' }
        : server.connected
          ? { label: T.connected, dot: 'done' }
          : null
    const meta = toolMeta(server)
    const main = el('div', { class: 'mcpMain' },
      el('div', { class: 'mcpTitle' }, el('span', { class: 'mcpName', text: server.name }), el('span', { class: 'toolCount', text: meta.text, title: meta.title })),
      ...(lazy() && typeof server.description === 'string' && server.description !== '' ? [el('span', { class: 'descText', text: server.description })] : []),
      ...(failure
        ? [el('div', { class: 'rowFailure' },
          el('p', { text: fill(T.toggleFailed, { reason: failure.message }) }),
          el('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: () => toggleRow(server, failure.target), text: T.retry }))]
        : []),
    )
    const toggle = makeSwitch({
      checked: enabled,
      label: fill(T.switchLabel, { name: server.name }),
      onChange: next => toggleRow(server, next),
    })
    if (pending !== null) toggle.setDisabled(true)
    const right = el('div', { class: 'mcpRight' },
      ...(status ? [el('span', { class: 'status' }, el('span', { class: 'dot', 'data-state': status.dot, 'aria-hidden': 'true' }), status.label)] : []),
      el('span', { class: 'rowScope', text: server.type === 'stdio' ? 'stdio' : 'HTTP' }),
      toggle.root,
    )
    const row = el('div', { class: 'mcpRow', dataset: { clickable: 'true', mcpName: server.name }, tabindex: '0', title: T.editHint }, main, right)
    const open = () => openEdit(server)
    row.addEventListener('click', event => { if (!fromControl(event.target)) open() })
    row.addEventListener('keydown', event => {
      if (fromControl(event.target) || (event.key !== 'Enter' && event.key !== ' ')) return
      event.preventDefault()
      open()
    })
    return row
  }

  function renderRoster() {
    rosterCount.textContent = ''
    if (state.view === 'loading') {
      rosterBody.replaceChildren(skeleton(), el('p', { class: 'visuallyHidden', role: 'status', text: T.loadingList }))
      return
    }
    if (state.view === 'error') {
      rosterBody.replaceChildren(el('div', { class: 'mcpFailure', role: 'alert' },
        el('p', { text: fill(T.loadFailed, { reason: state.loadError }) }),
        el('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: refreshState, text: T.retry })))
      return
    }
    const query = state.search.trim().toLowerCase()
    const all = state.servers
    const shown = query === ''
      ? all
      : all.filter(server => server.name.toLowerCase().includes(query) || (typeof server.description === 'string' && server.description.toLowerCase().includes(query)))
    rosterCount.textContent = query === ''
      ? fill(T.rosterCount, { n: fmt(all.length), m: fmt(all.filter(server => server.enabled === true).length) })
      : fill(T.rosterMatched, { n: fmt(shown.length), m: fmt(all.length) })
    withFocus(rosterBody, () => {
      rosterBody.replaceChildren(
        ...(shown.length === 0
          ? [emptyBlock(query === '' ? T.emptyTitle : T.noMatchTitle, query === '' ? T.emptyHint : T.noMatchHint)]
          : [el('div', { class: 'mcpList' }, ...shown.map(rosterRow))]),
        ...(state.refreshing ? [el('p', { class: 'mcpStatus', role: 'status', text: T.refreshing })] : []),
      )
    })
  }

  async function toggleRow(server, enabled) {
    const existing = state.rowActions.get(server.name)
    if (existing && existing.phase !== 'failed') return
    state.rowActions.set(server.name, { phase: enabled ? 'enabling' : 'disabling', target: enabled })
    renderRoster()
    try {
      await post('enable', { name: server.name, enabled })
      toast(enabled ? T.noticeEnabled : T.noticeDisabled)
      await refreshState()
      state.rowActions.delete(server.name)
    } catch (cause) {
      state.rowActions.set(server.name, { phase: 'failed', target: enabled, message: failureText(cause) })
    }
    renderRoster()
  }

  let stateRun = 0

  /** 重拉 state。首屏失败进错误态；之后的失败保留旧数据并提示。 */
  async function refreshState() {
    const run = ++stateRun
    if (state.view === 'ready') {
      state.refreshing = true
      renderRoster()
    } else {
      state.view = 'loading'
      renderRoster()
    }
    try {
      const data = await fetchState()
      if (run !== stateRun) return
      state.lastFetchAt = Date.now()
      applyState(data)
    } catch (cause) {
      if (run !== stateRun) return
      if (state.view === 'ready') {
        state.refreshing = false
        renderRoster()
        toast(fill(T.loadFailed, { reason: failureText(cause) }), 'error')
      } else {
        state.view = 'error'
        state.loadError = failureText(cause)
        renderRoster()
        renderSettingsStatus()
      }
    }
  }

  let pollTimer = null

  function applyState(data) {
    state.settings = normalizeSettings(data.settings)
    state.servers = Array.isArray(data.servers) ? data.servers.filter(server => isRecord(server) && typeof server.name === 'string') : []
    state.error = typeof data.error === 'string' && data.error !== '' ? data.error : null
    state.view = 'ready'
    state.refreshing = false
    stateError.textContent = state.error ?? ''
    stateError.hidden = state.error === null
    renderRoster()
    renderSettingsStatus()
    syncSettings()
    if (state.servers.some(server => server.refreshing === true)) pollState()
  }

  /** 服务端还在后台读工具目录时，隔一会儿再拉一次，行上的工具数才会出现。 */
  function pollState() {
    if (pollTimer !== null) clearTimeout(pollTimer)
    pollTimer = setTimeout(() => { pollTimer = null; refreshState() }, 600)
  }

  // ───────── 设置页 ─────────

  const settingsUi = { switches: {}, lazyOnly: [] }

  function setRowState(target, phase, message) {
    if (phase === null) {
      target.state.textContent = ''
      delete target.state.dataset.state
      return
    }
    target.state.textContent = message ?? (phase === 'saving' ? T.saving : T.saveFailed)
    target.state.dataset.state = phase
  }

  /** 写一组设置：先按选中的值显示，失败时回到服务端原来的值并在组底说明原因。 */
  function saveSettings(patch, target) {
    const previous = state.settings
    const next = { ...previous, ...patch }
    state.settings = next
    target.failure.hidden = true
    setRowState(target, 'saving')
    post('settings', next).then(
      async data => {
        setRowState(target, null)
        if (data && data.restart === true) settingsUi.restartNotice.hidden = false
        await refreshState()
      },
      cause => {
        state.settings = previous
        const message = fill(T.saveFailure, { reason: failureText(cause) })
        setRowState(target, 'failed', message)
        target.failure.textContent = message
        target.failure.hidden = false
        syncSettings()
        refreshState()
      },
    )
  }

  /** 加载方式选了即后台保存，不弹成功提示；失败时回到原来的方式并提示。 */
  function setLoading(mode) {
    if (state.settings === null || state.settings.loading === mode) return
    const previous = state.settings
    state.settings = { ...previous, loading: mode }
    syncSettings()
    renderRoster()
    post('settings', state.settings).then(
      () => refreshState(),
      cause => {
        state.settings = previous
        syncSettings()
        renderRoster()
        toast(fill(T.modeSaveFailed, { reason: failureText(cause) }), 'error')
      },
    )
  }

  function renderModeFacts(mode) {
    settingsUi.modeFacts.replaceChildren(...Object.entries(T.factTerms).map(([key, term]) => el('div', { class: 'modeFact' },
      el('dt', { class: 'modeTerm', text: term }),
      el('dd', { class: 'modeDetail', text: T.facts[mode][key] }))))
  }

  function switchRow({ id, label, desc, checked, onChange }) {
    const rowState = el('span', { class: 'rowState' })
    const control = makeSwitch({ checked, label, labelledBy: `${id}-label`, onChange })
    return {
      rowState,
      row: el('div', { class: 'row' },
        el('div', { class: 'rowText' }, el('span', { class: 'rowLabel', id: `${id}-label`, text: label }), el('span', { class: 'rowDesc', text: desc })),
        el('div', { class: 'rowControl' }, rowState, control.root)),
      control,
    }
  }

  function group(titleId, title, hint, ...body) {
    return el('section', { class: 'group', 'aria-labelledby': titleId },
      el('h3', { class: 'groupTitle', id: titleId, text: title }),
      ...(hint === undefined ? [] : [el('p', { class: 'groupHint', text: hint })]),
      ...body)
  }

  function buildSettings() {
    const modeSegmented = makeSegmented({
      id: 'mode', label: T.modeLabel, value: 'lazy',
      options: [{ value: 'lazy', label: T.lazy }, { value: 'dynamic', label: T.dynamic }, { value: 'eager', label: T.eager }],
      onChange: setLoading,
    })
    settingsUi.modeSegmented = modeSegmented
    settingsUi.modeFacts = el('dl', { class: 'modeFacts' })
    const modeBlock = el('section', { class: 'block', 'aria-labelledby': 'mode-title' },
      el('div', { class: 'modeRow' },
        el('div', { class: 'modeHead' }, el('h2', { class: 'modeLabel', id: 'mode-title', text: T.modeTitle }), el('div', { class: 'modeControl' }, modeSegmented.root)),
        el('div', { class: 'modeSub' }, settingsUi.modeFacts)))

    // 自动关闭
    const lifecycleFailure = el('p', { class: 'failure', role: 'alert', hidden: true })
    const lifecycleTarget = { state: el('span', { class: 'rowState' }), failure: lifecycleFailure }
    settingsUi.lifecycle = makeLifecycle({
      id: 'lifecycle', allowDefault: false, statusEl: lifecycleTarget.state,
      heading: el('div', { class: 'rowText' }, el('span', { class: 'rowLabel', text: T.lifecycleLabel }), el('span', { class: 'rowDesc', text: T.lifecycleDefaultDesc })),
      onChange: policy => saveSettings({ lifecycle: policy }, lifecycleTarget),
    })
    const lifecycleGroup = group('lifecycle-title', T.lifecycleTitle, T.lifecycleHint,
      el('div', { class: 'row rowStack' }, settingsUi.lifecycle.root), lifecycleFailure)

    // 工具检索
    const searchFailure = el('p', { class: 'failure', role: 'alert', hidden: true })
    const search = switchRow({ id: 'opt-search', label: T.searchLabel, desc: T.searchDesc, checked: true, onChange: next => saveSettings({ optimize: { ...state.settings.optimize, search: next } }, { state: search.rowState, failure: searchFailure }) })
    const searchIndex = switchRow({ id: 'opt-search-index', label: T.searchIndexLabel, desc: T.searchIndexDesc, checked: false, onChange: next => saveSettings({ optimize: { ...state.settings.optimize, searchIndex: next } }, { state: searchIndex.rowState, failure: searchFailure }) })
    const pageSizeFailure = el('p', { class: 'failure', role: 'alert', hidden: true })
    const pageSizeState = el('span', { class: 'rowState' })
    const pageSizeInput = el('input', { class: 'input numberInput', type: 'number', inputmode: 'numeric', id: 'opt-page-size', min: 1, max: 50, 'aria-labelledby': 'opt-page-size-label' })
    const pageSizeRow = el('div', { class: 'row' },
      el('div', { class: 'rowText' }, el('span', { class: 'rowLabel', id: 'opt-page-size-label', text: T.pageSizeLabel }), el('span', { class: 'rowDesc', text: T.pageSizeDesc })),
      el('div', { class: 'rowControl' }, pageSizeState, pageSizeInput))
    settingsUi.pageSize = commitInput(pageSizeInput, {
      parse: text => { const n = Number.parseInt(text, 10); return text.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 50 ? { value: n } : { error: T.pageSizeInvalid } },
      onCommit: value => saveSettings({ optimize: { ...state.settings.optimize, pageSize: value } }, { state: pageSizeState, failure: pageSizeFailure }),
      onError: message => { pageSizeFailure.textContent = message; pageSizeFailure.hidden = false },
    })
    const searchGroup = group('search-title', T.searchTitle, T.searchHint, search.row, searchIndex.row, pageSizeRow, pageSizeFailure)

    // 加载与列出
    const loadFailure = el('p', { class: 'failure', role: 'alert', hidden: true })
    const namesOnly = switchRow({ id: 'opt-names-only', label: T.namesOnlyLabel, desc: T.namesOnlyDesc, checked: true, onChange: next => saveSettings({ optimize: { ...state.settings.optimize, namesOnly: next } }, { state: namesOnly.rowState, failure: loadFailure }) })
    const loadGroup = group('load-title', T.loadTitle, T.loadHint, namesOnly.row, loadFailure)
    settingsUi.switches = { search, searchIndex, namesOnly }
    settingsUi.lazyOnly = [lifecycleGroup, searchGroup, loadGroup]

    // 工具目录缓存
    settingsUi.catalog = { summary: el('span', { class: 'catalogSummary' }), empty: el('p', { class: 'catalogEmpty' }), feedback: el('p', { class: 'catalogFeedback' }), busy: null, message: undefined }
    settingsUi.catalog.refresh = el('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: () => runCatalog('refresh'), text: T.catalogRefresh })
    settingsUi.catalog.clear = el('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: () => runCatalog('clear'), text: T.catalogClear })
    const catalogGroup = group('catalog-title', T.catalogTitle, T.catalogHint,
      el('div', { class: 'statusBlock' },
        el('div', { class: 'statusHead' }, settingsUi.catalog.summary, el('span', { class: 'statusActions' }, settingsUi.catalog.refresh, settingsUi.catalog.clear)),
        settingsUi.catalog.empty, settingsUi.catalog.feedback))

    // 工具注解与安全
    const safetyFailure = el('p', { class: 'failure', role: 'alert', hidden: true })
    const annotations = switchRow({ id: 'opt-annotations', label: T.annotationsLabel, desc: T.annotationsDesc, checked: true, onChange: next => saveSettings({ optimize: { ...state.settings.optimize, annotations: next } }, { state: annotations.rowState, failure: safetyFailure }) })
    const hideDestructive = switchRow({ id: 'opt-hide-destructive', label: T.hideDestructiveLabel, desc: T.hideDestructiveDesc, checked: false, onChange: next => saveSettings({ optimize: { ...state.settings.optimize, hideDestructive: next } }, { state: hideDestructive.rowState, failure: safetyFailure }) })
    const safetyGroup = group('safety-title', T.safetyTitle, T.safetyHint, annotations.row, hideDestructive.row, safetyFailure)
    settingsUi.switches.annotations = annotations
    settingsUi.switches.hideDestructive = hideDestructive

    // 监听地址
    settingsUi.restartNotice = el('p', { class: 'restartNotice', role: 'status', hidden: true, text: T.restartNeeded })
    const listenFailure = el('p', { class: 'failure', role: 'alert', hidden: true })
    const hostState = el('span', { class: 'rowState' })
    const hostInput = el('input', { class: 'input textInput', type: 'text', id: 'listen-host', autocomplete: 'off', spellcheck: 'false', 'aria-labelledby': 'listen-host-label' })
    const portState = el('span', { class: 'rowState' })
    const portInput = el('input', { class: 'input numberInput', type: 'number', inputmode: 'numeric', id: 'listen-port', min: 1, max: 65535, 'aria-labelledby': 'listen-port-label' })
    settingsUi.hostInput = commitInput(hostInput, {
      parse: text => { const value = text.trim(); return value === '' ? { error: T.hostInvalid } : { value } },
      onCommit: value => saveSettings({ host: value }, { state: hostState, failure: listenFailure }),
      onError: message => { listenFailure.textContent = message; listenFailure.hidden = false },
    })
    settingsUi.portInput = commitInput(portInput, {
      parse: text => { const n = Number.parseInt(text, 10); return text.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 65535 ? { value: n } : { error: T.portInvalid } },
      onCommit: value => saveSettings({ port: value }, { state: portState, failure: listenFailure }),
      onError: message => { listenFailure.textContent = message; listenFailure.hidden = false },
    })
    const listenGroup = group('listen-title', T.listenTitle, T.listenHint,
      el('div', { class: 'row' },
        el('div', { class: 'rowText' }, el('span', { class: 'rowLabel', id: 'listen-host-label', text: T.hostLabel }), el('span', { class: 'rowDesc', text: T.hostDesc })),
        el('div', { class: 'rowControl' }, hostState, hostInput)),
      el('div', { class: 'row' },
        el('div', { class: 'rowText' }, el('span', { class: 'rowLabel', id: 'listen-port-label', text: T.portLabel }), el('span', { class: 'rowDesc', text: T.portDesc })),
        el('div', { class: 'rowControl' }, portState, portInput)),
      listenFailure, settingsUi.restartNotice)

    settingsUi.content = el('div', { class: 'tabPanel', hidden: true }, modeBlock, lifecycleGroup, searchGroup, loadGroup, catalogGroup, safetyGroup, listenGroup)
    settingsUi.status = el('p', { class: 'mcpStatus', role: 'status', text: T.loading })
    settingsPanel.replaceChildren(settingsUi.status, settingsUi.content)
  }

  function renderSettingsStatus() {
    if (state.view === 'ready') {
      settingsUi.status.hidden = true
      settingsUi.content.hidden = false
      return
    }
    settingsUi.content.hidden = true
    settingsUi.status.hidden = false
    settingsUi.status.replaceChildren(state.view === 'error' ? `${fill(T.loadFailed, { reason: state.loadError })} ` : T.loading)
    if (state.view === 'error') settingsUi.status.append(el('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: refreshState, text: T.retry }))
  }

  function renderCatalog() {
    const catalog = settingsUi.catalog
    const cached = state.servers.filter(server => server.count !== null && server.count !== undefined)
    const tools = cached.reduce((sum, server) => sum + (server.total ?? server.count ?? 0), 0)
    catalog.summary.textContent = cached.length === 0 ? '' : fill(T.catalogSummary, { servers: fmt(cached.length), tools: fmt(tools) })
    catalog.empty.textContent = T.catalogEmpty
    catalog.empty.hidden = cached.length !== 0
    catalog.refresh.disabled = catalog.busy !== null
    catalog.clear.disabled = catalog.busy !== null || cached.length === 0
    catalog.refresh.textContent = catalog.busy === 'refresh' ? T.catalogRefreshing : T.catalogRefresh
    catalog.clear.textContent = catalog.busy === 'clear' ? T.catalogClearing : T.catalogClear
    catalog.feedback.hidden = catalog.message === undefined
    if (catalog.message !== undefined) {
      catalog.feedback.textContent = catalog.message.text
      catalog.feedback.dataset.tone = catalog.message.tone
    }
  }

  async function runCatalog(action) {
    const catalog = settingsUi.catalog
    if (catalog.busy !== null) return
    catalog.busy = action
    catalog.message = { tone: 'notice', text: action === 'refresh' ? T.catalogRefreshing : T.catalogClearing }
    renderCatalog()
    try {
      await post(action, {})
      if (action === 'refresh') await refreshState()
      catalog.message = { tone: 'success', text: action === 'refresh' ? T.catalogRefreshed : T.catalogCleared }
    } catch (cause) {
      catalog.message = { tone: 'error', text: fill(action === 'refresh' ? T.catalogRefreshFailed : T.catalogClearFailed, { reason: failureText(cause) }) }
    } finally {
      catalog.busy = null
      renderCatalog()
    }
  }

  /** state 更新后把设置页的控件对齐到服务端的值，不覆盖正在输入的草稿。 */
  function syncSettings() {
    const s = state.settings
    if (s === null) return
    settingsUi.modeSegmented.update(s.loading)
    renderModeFacts(s.loading)
    for (const node of settingsUi.lazyOnly) node.hidden = !lazy()
    settingsUi.lifecycle.update(s.lifecycle, s.lifecycle)
    for (const [key, entry] of Object.entries(settingsUi.switches)) entry.control.set(s.optimize[key])
    settingsUi.pageSize.set(s.optimize.pageSize)
    settingsUi.hostInput.set(s.host)
    settingsUi.portInput.set(s.port)
    renderCatalog()
    rosterSearch.placeholder = lazy() ? T.searchBoth : T.searchName
    rosterSearch.setAttribute('aria-label', lazy() ? T.searchLabelBoth : T.searchLabelName)
  }

  // ───────── 编辑弹窗 ─────────

  const editor = {
    open: false,
    mode: 'add', // add | edit
    tab: 'config',
    server: null,
    opener: null,
    enabled: true,
    nameTouched: false,
    specType: undefined,
    config: null, // 编辑态 get 返回的 ServerConfig
    loading: false,
    loadRun: 0,
    lifecycleChoice: undefined, // undefined = 跟随默认
    reveal: false,
    tools: null,
    toolsSource: null, // cache | live
    toolsKey: '',
    toolsError: null,
    hidden: new Set(),
    filter: '',
    probe: null, // { status: pending | success | failed, count?, reason? }
    probing: false,
    probeRun: 0,
    busy: false,
    removing: false,
  }

  const enabledSwitch = makeSwitch({ checked: true, labelledBy: 'enabledLabel', onChange: next => { editor.enabled = next } })
  $('#enabledSwitch').append(enabledSwitch.root)
  const revealSwitch = makeSwitch({ checked: false, labelledBy: 'revealLabel', onChange: next => { editor.reveal = next; renderCredentials() } })
  $('#revealSwitch').append(revealSwitch.root)
  editorClose.append(icon('close'))

  const editorTabs = wireTabs($('#editor-tab-config').parentElement, [
    { value: 'config', button: $('#editor-tab-config'), panel: $('#editor-pane-config') },
    { value: 'credentials', button: $('#editor-tab-credentials'), panel: $('#editor-pane-credentials') },
    { value: 'tools', button: $('#editor-tab-tools'), panel: $('#editor-pane-tools') },
  ], setTab)

  const editorLifecycle = makeLifecycle({
    id: 'editor-lifecycle', allowDefault: true,
    onChange: policy => { editor.lifecycleChoice = policy; editorLifecycle.update(policy, defaultLifecycle()) },
  })
  $('#lifecycleControl').append(editorLifecycle.root)

  function defaultLifecycle() {
    return state.settings === null ? LIFECYCLE_DEFAULTS : state.settings.lifecycle
  }

  function setTab(value) {
    editor.tab = value
    if (value === 'credentials') renderCredentials()
    if (value === 'tools') renderTools()
  }

  function setError(message) {
    editorError.textContent = message ?? ''
    editorError.hidden = message === null
  }

  function setJsonError(message) {
    jsonError.textContent = message ?? ''
    jsonTextarea.setAttribute('aria-invalid', message ? 'true' : 'false')
  }

  function syncButtons() {
    const locked = editor.busy || editor.removing
    saveButton.disabled = locked || editor.loading
    saveButton.textContent = editor.busy ? T.savingLong : T.save
    removeButton.disabled = locked
    removeButton.textContent = editor.removing ? T.removing : T.remove
    cancelButton.disabled = locked
    editorClose.disabled = locked
    probeButton.disabled = editor.probing || editor.loading
    jsonTextarea.disabled = editor.loading
  }

  function syncLoading() {
    editorLoading.hidden = !editor.loading
    syncButtons()
  }

  /** JSON 框当前声明的是哪种传输；决定自动关闭字段显示与否、密钥页编辑哪张表。 */
  function syncSpecType() {
    try {
      editor.specType = parseSpecText(jsonTextarea.value).spec.type
    } catch {
      editor.specType = undefined
    }
    fieldLifecycle.hidden = !(lazy() && editor.specType === 'stdio')
  }

  /** 新增态且名字没被改过时，名字跟着 JSON 走。 */
  function syncName() {
    if (editor.mode !== 'add' || editor.nameTouched) return
    let suggested
    try {
      const parsed = parseSpecText(jsonTextarea.value)
      suggested = parsed.serverName ?? serverNameFromSpec(parsed.spec)
    } catch {
      return
    }
    if (suggested !== '') nameInput.value = suggested
  }

  function openAdd() {
    openEditor('add', null)
  }

  function openEdit(server) {
    openEditor('edit', server)
  }

  function openEditor(mode, server) {
    Object.assign(editor, {
      open: true, mode, tab: 'config', server, opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      enabled: server === null ? true : server.enabled === true, nameTouched: false, specType: undefined, config: null, loading: false,
      lifecycleChoice: undefined, reveal: false, tools: null, toolsSource: null, toolsKey: '', toolsError: null, hidden: new Set(), filter: '',
      probe: null, probing: false, busy: false, removing: false,
    })
    editor.loadRun++
    editor.probeRun++
    editorTitle.textContent = mode === 'add' ? T.addTitle : T.editTitle
    nameInput.value = server === null ? '' : server.name
    descInput.value = server === null || typeof server.description !== 'string' ? '' : server.description
    jsonTextarea.value = mode === 'add'
      ? specJsonText(EXAMPLE_STDIO)
      : specJsonText(server.type === 'stdio' ? { type: 'stdio', command: '' } : { type: 'streamable-http', url: '' })
    enabledSwitch.set(editor.enabled)
    revealSwitch.set(false)
    setError(null)
    setJsonError(null)
    removeButton.hidden = mode !== 'edit'
    probeField.hidden = mode !== 'add'
    fieldDescription.hidden = !lazy()
    toolsFilter.value = ''
    editorTabs.set('config')
    syncSpecType()
    syncName()
    editorLifecycle.update(editor.lifecycleChoice, defaultLifecycle())
    renderProbe()
    renderTools()
    syncLoading()
    dialog.showModal()
    if (mode === 'edit') loadConfig(server.name)
    nameInput.focus()
  }

  function closeEditor() {
    if (!editor.open || editor.busy || editor.removing) return
    dialog.close()
  }

  dialog.addEventListener('close', () => {
    editor.open = false
    editor.loadRun++
    editor.probeRun++
    const opener = editor.opener
    const row = editor.mode === 'edit'
      ? [...rosterBody.querySelectorAll('.mcpRow')].find(node => node.dataset.mcpName === editor.server.name)
      : null
    if (opener !== null && opener.isConnected) opener.focus({ preventScroll: true })
    else (row ?? addButton).focus({ preventScroll: true })
  })

  // 保存或删除进行中不让 Esc 关掉弹窗。
  dialog.addEventListener('cancel', event => {
    if (editor.busy || editor.removing) event.preventDefault()
  })

  // 遮罩点击：按下与松开都落在弹窗盒子之外才关。
  let pressedOutside = false
  const outsideDialog = event => {
    const rect = dialog.getBoundingClientRect()
    return event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
  }
  dialog.addEventListener('pointerdown', event => { pressedOutside = outsideDialog(event) })
  dialog.addEventListener('click', event => {
    if (!pressedOutside) return
    pressedOutside = false
    if (outsideDialog(event)) closeEditor()
  })

  async function loadConfig(name) {
    const run = ++editor.loadRun
    editor.loading = true
    syncLoading()
    try {
      const result = await post('get', { name })
      if (!editor.open || run !== editor.loadRun) return
      const config = isRecord(result.config) ? result.config : {}
      editor.config = config
      const { enabled, description, tools, lifecycle, ...connection } = config
      jsonTextarea.value = specJsonText(connection)
      if (typeof description === 'string') descInput.value = description
      if (typeof enabled === 'boolean') { editor.enabled = enabled; enabledSwitch.set(enabled) }
      const stored = isRecord(lifecycle) ? lifecycle : {}
      editor.lifecycleChoice = LIFECYCLE_MODES.includes(stored.mode) ? normalizePolicy(stored, defaultLifecycle()) : undefined
      editorLifecycle.update(editor.lifecycleChoice, defaultLifecycle())
      // 行上的 count 为 null 表示目录还没读过：空数组不等于「没有工具」。
      const unread = editor.server === null || editor.server.count === null || editor.server.count === undefined
      if (!unread) setTools(Array.isArray(result.tools) ? result.tools : [], 'cache')
      syncSpecType()
      renderProbe()
      renderTools()
    } catch (cause) {
      if (!editor.open || run !== editor.loadRun) return
      setError(fill(T.readConfigFailed, { reason: failureText(cause) }))
    } finally {
      if (run === editor.loadRun) {
        editor.loading = false
        syncLoading()
        if (editor.tab === 'credentials') renderCredentials()
      }
    }
  }

  function resetProbe() {
    editor.probeRun++
    editor.probing = false
    editor.probe = null
    editor.toolsError = null
    renderProbe()
    renderTools()
  }

  function renderProbe() {
    const probe = editor.probe
    probeHint.className = 'fieldHint'
    probeHint.removeAttribute('role')
    if (probe === null) probeHint.textContent = T.probeIdle
    else if (probe.status === 'pending') { probeHint.textContent = T.probePending; probeHint.setAttribute('role', 'status') }
    else if (probe.status === 'success') { probeHint.textContent = fill(T.probeSuccess, { n: fmt(probe.count) }); probeHint.className = 'formNotice'; probeHint.setAttribute('role', 'status') }
    else { probeHint.textContent = fill(T.probeFailed, { reason: probe.reason }); probeHint.className = 'formError'; probeHint.setAttribute('role', 'alert') }
  }

  function jsonProblem(text) {
    try {
      parseSpecText(text)
      return null
    } catch (cause) {
      return failureText(cause)
    }
  }

  /** 读取表单当前描述的那台服务器的工具目录，不保存配置。 */
  async function listFromForm() {
    if (editor.probing || editor.loading) return
    const run = ++editor.probeRun
    editor.probing = true
    editor.probe = null
    editor.toolsError = null
    setJsonError(null)
    setError(null)
    syncButtons()
    const problem = jsonProblem(jsonTextarea.value)
    if (problem !== null) {
      setJsonError(problem)
      editorTabs.set('config')
      jsonTextarea.focus()
      finishProbe(run)
      return
    }
    const parsed = parseSpecText(jsonTextarea.value)
    const name = nameInput.value.trim() || parsed.serverName || ''
    if (name === '') {
      if (editor.tab === 'tools') editor.toolsError = T.toolsNeedsName
      else { setError(T.required); editorTabs.set('config'); nameInput.focus() }
      finishProbe(run)
      return
    }
    editor.probe = { status: 'pending' }
    renderProbe()
    renderTools()
    try {
      const result = await post('probe', { config: parsed.spec })
      if (!editor.open || run !== editor.probeRun) return
      const tools = Array.isArray(result.tools) ? result.tools : []
      setTools(tools, 'live')
      editor.probe = { status: 'success', count: tools.length }
    } catch (cause) {
      if (!editor.open || run !== editor.probeRun) return
      editor.probe = { status: 'failed', reason: failureText(cause) }
      editor.toolsError = fill(T.toolsFailed, { reason: failureText(cause) })
    }
    finishProbe(run)
  }

  function finishProbe(run) {
    if (run !== editor.probeRun) return
    editor.probing = false
    renderProbe()
    renderTools()
    syncButtons()
  }

  function setTools(tools, source) {
    // 第一次列出按规则的 visible 播种勾选；之后的刷新保留用户的选择，新出现的工具默认勾选。
    const first = editor.tools === null
    const previous = editor.hidden
    const hidden = new Set()
    for (const tool of tools) {
      if (first ? tool.visible === false : previous.has(tool.name)) hidden.add(tool.name)
    }
    editor.tools = tools
    editor.toolsSource = source
    editor.hidden = hidden
    editor.toolsKey = jsonTextarea.value
    editor.filter = ''
    toolsFilter.value = ''
    editor.toolsError = null
  }

  const tokensOf = list => list.reduce((sum, tool) => sum + (typeof tool.tokens === 'number' ? tool.tokens : 0), 0)

  function renderToolsHead() {
    const tools = editor.tools
    toolsCount.textContent = ''
    toolsHint.textContent = ''
    withFocus(toolsActions, () => {
      toolsActions.replaceChildren(el('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: listFromForm, text: T.toolsRefresh }))
      if (tools === null || tools.length === 0) return
      toolsActions.append(
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => setHidden(new Set()), text: T.toolsAll }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => setHidden(new Set(tools.map(tool => tool.name))), text: T.toolsNoneButton }))
      const checked = tools.filter(tool => !editor.hidden.has(tool.name))
      toolsCount.textContent = fill(T.toolsCountChecked, { n: fmt(checked.length), m: fmt(tools.length) })
      toolsHint.textContent = fill(T.toolsHint, { n: fmt(tokensOf(checked)), m: fmt(tokensOf(tools.filter(tool => editor.hidden.has(tool.name)))) })
    })
  }

  function renderToolsList() {
    const tools = editor.tools
    toolsFilter.hidden = true
    toolsSource.hidden = true
    toolsList.hidden = true
    toolsEmpty.hidden = true
    const probing = editor.probe !== null && editor.probe.status === 'pending'
    toolsLoading.hidden = !probing
    toolsError.hidden = editor.toolsError === null
    if (editor.toolsError !== null) toolsError.textContent = editor.toolsError
    if (probing || tools === null) {
      if (!probing) { toolsEmpty.textContent = editor.mode === 'add' ? T.toolsNoneAdd : T.toolsNone; toolsEmpty.hidden = false }
      return
    }
    if (tools.length === 0) { toolsEmpty.textContent = T.toolsEmpty; toolsEmpty.hidden = false; return }
    toolsFilter.hidden = false
    let source = editor.toolsSource === 'cache' ? T.toolsCached : T.toolsLive
    if (editor.toolsKey !== '' && editor.toolsKey !== jsonTextarea.value) source += ` ${T.toolsStale}`
    toolsSource.textContent = source
    toolsSource.hidden = false
    const query = editor.filter.trim().toLowerCase()
    const rows = tools.filter(tool => query === '' || tool.name.toLowerCase().includes(query) || (typeof tool.description === 'string' && tool.description.toLowerCase().includes(query)))
    toolsList.replaceChildren(...rows.map(toolRow))
    if (rows.length === 0) { toolsEmpty.textContent = T.toolsEmptyMatch; toolsEmpty.hidden = false; return }
    toolsList.hidden = false
  }

  function renderTools() {
    renderToolsHead()
    renderToolsList()
  }

  function setHidden(hidden) {
    editor.hidden = hidden
    renderToolsHead()
    renderToolsList()
  }

  function toolRow(tool) {
    const checked = !editor.hidden.has(tool.name)
    const input = el('input', { type: 'checkbox' })
    input.checked = checked
    input.setAttribute('aria-label', tool.name)
    input.addEventListener('change', () => {
      const next = new Set(editor.hidden)
      if (input.checked) next.delete(tool.name)
      else next.add(tool.name)
      editor.hidden = next
      renderToolsHead()
    })
    const detail = typeof tool.title === 'string' && tool.title !== '' ? `${tool.title} ${tool.description ?? ''}`.trim() : (tool.description ?? '')
    return el('label', { class: 'toolRow', title: detail === '' ? undefined : detail },
      input,
      el('span', { class: 'toolName', text: tool.name }),
      el('span', { class: 'toolDesc', text: detail }),
      el('span', { class: 'toolTokens', text: fill(T.toolTokens, { n: fmt(tool.tokens ?? 0) }) }))
  }

  let credentialSeq = 0

  function renderCredentials() {
    if (editor.loading) { credentialFields.replaceChildren(el('p', { class: 'mcpStatus', role: 'status', text: T.credentialBusy })); return }
    // 只看 JSON 声明的传输类型，不要求配置完整：模板里 command / url 还空着时也要能编辑密钥。
    let declared
    try { declared = transportKindOf(entryOf(JSON.parse(jsonTextarea.value))) } catch { declared = undefined }
    const kind = declared === 'stdio' ? 'env' : declared === 'http' ? 'headers' : undefined
    const values = kind === undefined ? undefined : credentialValues(jsonTextarea.value, kind)
    if (values === undefined) { credentialFields.replaceChildren(el('p', { class: 'formError', text: T.credentialUnreadable })); return }
    if (!values.editable) { credentialFields.replaceChildren(el('p', { class: 'formError', text: T.credentialNotEditable })); return }
    if (values.entries.length === 0) { credentialFields.replaceChildren(el('p', { class: 'fieldHint', text: T.credentialEmpty })); return }
    credentialFields.replaceChildren(...values.entries.map(([key, value]) => {
      const input = el('input', { class: 'input', type: editor.reveal ? 'text' : 'password', value, autocomplete: 'off', spellcheck: 'false', id: `credential-${credentialSeq++}` })
      input.addEventListener('input', () => {
        const next = credentialText(jsonTextarea.value, kind, key, input.value)
        if (next !== undefined) { jsonTextarea.value = next; resetProbe() }
      })
      return el('div', { class: 'credentialField' }, el('label', { class: 'credentialKey', for: input.id, text: key }), input)
    }))
  }

  async function submit() {
    if (editor.busy || editor.removing || editor.loading) return
    setError(null)
    let parsed
    try {
      parsed = parseSpecText(jsonTextarea.value)
    } catch (cause) {
      setJsonError(failureText(cause))
      editorTabs.set('config')
      jsonTextarea.focus()
      return
    }
    setJsonError(null)
    const name = (nameInput.value.trim() || parsed.serverName || '').trim()
    if (name === '') { setError(T.required); editorTabs.set('config'); nameInput.focus(); return }
    const spec = parsed.spec
    const config = { ...flattenSpec(spec), enabled: editor.enabled }
    if (lazy()) {
      const description = descInput.value.trim()
      if (description !== '') config.description = description
    } else if (typeof editor.config?.description === 'string') {
      config.description = editor.config.description
    }
    if (editor.tools !== null) {
      const hidden = editor.tools.filter(tool => editor.hidden.has(tool.name)).map(tool => `!${tool.name}`)
      if (hidden.length > 0) config.tools = hidden
    } else if (Array.isArray(editor.config?.tools)) {
      config.tools = editor.config.tools
    }
    if (spec.type === 'stdio' && lazy() && editor.lifecycleChoice !== undefined) config.lifecycle = { ...editor.lifecycleChoice }
    const previous = editor.mode === 'edit' ? editor.server.name : undefined
    editor.busy = true
    syncButtons()
    try {
      await post('put', previous === undefined ? { name, config } : { name, previous, config })
      editor.busy = false
      dialog.close()
      toast(previous === undefined ? T.noticeAdded : T.noticeSaved)
      refreshState()
    } catch (cause) {
      setError(fill(T.saveFailedReason, { reason: failureText(cause) }))
    } finally {
      editor.busy = false
      syncButtons()
    }
  }

  async function remove() {
    if (editor.mode !== 'edit' || editor.busy || editor.removing) return
    editor.removing = true
    setError(null)
    syncButtons()
    try {
      await post('remove', { name: editor.server.name })
      editor.removing = false
      editor.opener = addButton
      dialog.close()
      toast(T.noticeRemoved)
      refreshState()
    } catch (cause) {
      setError(fill(T.removeFailedReason, { reason: failureText(cause) }))
    } finally {
      editor.removing = false
      syncButtons()
    }
  }

  function applyExample(example) {
    jsonTextarea.value = specJsonText(example)
    setJsonError(null)
    setError(null)
    resetProbe()
    syncSpecType()
    syncName()
    jsonTextarea.focus()
  }

  // ───────── 事件 ─────────

  addButton.addEventListener('click', openAdd)
  rosterSearch.addEventListener('input', () => { state.search = rosterSearch.value; renderRoster() })
  editorClose.addEventListener('click', closeEditor)
  cancelButton.addEventListener('click', closeEditor)
  saveButton.addEventListener('click', submit)
  removeButton.addEventListener('click', remove)
  probeButton.addEventListener('click', listFromForm)
  $('#exampleStdio').addEventListener('click', () => applyExample(EXAMPLE_STDIO))
  $('#exampleHttp').addEventListener('click', () => applyExample(EXAMPLE_HTTP))
  nameInput.addEventListener('input', () => { editor.nameTouched = true; setError(null); resetProbe() })
  descInput.addEventListener('input', () => setError(null))
  jsonTextarea.addEventListener('input', () => { resetProbe(); setJsonError(null); setError(null); syncSpecType(); syncName() })
  jsonTextarea.addEventListener('blur', () => setJsonError(jsonProblem(jsonTextarea.value)))
  toolsFilter.addEventListener('input', () => { editor.filter = toolsFilter.value; renderToolsList() })

  wireTabs($('#tab-servers').parentElement, [
    { value: 'servers', button: $('#tab-servers'), panel: $('#panel-servers') },
    { value: 'settings', button: $('#tab-settings'), panel: settingsPanel },
  ], () => {})

  // 指针操作时不画焦点环（可编辑控件除外），键盘导航时才显示。
  document.addEventListener('pointerdown', () => { document.documentElement.dataset.inputModality = 'pointer' }, true)
  document.addEventListener('keydown', () => { document.documentElement.dataset.inputModality = 'keyboard' }, true)

  // 回到这个窗口时重拉一次；两秒内刚拉过、或正在拉，则不打扰。
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || state.view !== 'ready' || state.refreshing) return
    if (Date.now() - state.lastFetchAt < 2000) return
    refreshState()
  })

  // ───────── 启动 ─────────

  buildSettings()
  renderSettingsStatus()
  refreshState()
})()
