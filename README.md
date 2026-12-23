# mcp-manager

独立运行的 MCP 服务器管理程序。通过 stdio 或 Streamable HTTP 接入 Agent，让 Agent 先搜索、再按需加载和调用上游工具。提供命令行和 Web 管理页，运行时不依赖 DSH。

## 启动

本地运行需要 Node.js 22.13.0 或更高版本。在项目目录安装依赖并构建一次，之后可直接用 `npx` 离线启动。

```sh
npm install
npm run build
npx --offline -y . --help
```

按接入方式选择一条命令。

```sh
npx --offline -y . stdio
npx --offline -y . http
```

直接从 GitHub 运行。不带 tag 时安装运行那一刻的 `main`：

```sh
npx -y git+https://github.com/Huangsir/mcp-manager.git http
npx -y git+https://github.com/Huangsir/mcp-manager.git stdio
```

- 固定版本就在地址后加 tag：`npx -y git+https://github.com/Huangsir/mcp-manager.git#v0.1.2 http`
- 首次运行会克隆仓库并构建，比普通安装慢。
- npx 缓存第一次安装的结果，之后 `main` 有新提交也不会重新安装。要更新，换一个 tag，或删掉 `~/.npm/_npx` 下对应的目录再运行。
- `stdio`：只通过标准输入输出服务当前客户端，不开端口。
- `http`：在同一端口提供 Web 管理页和 `/mcp`。默认 `127.0.0.1:3333`，可用 `--host`、`--port` 覆盖，`--port 0` 使用随机端口。
- 不带子命令显示帮助。`instructions` 输出一段可手动加入 `AGENTS.md` 的说明，不修改该文件。

客户端 stdio 配置。本地使用时，将 `args` 改为 `["--offline", "-y", "<项目目录的绝对路径>", "stdio"]`，并填入实际路径。

```json
{
  "mcpServers": {
    "mcp-manager": {
      "command": "npx",
      "args": ["-y", "git+https://github.com/Huangsir/mcp-manager.git#v0.1.2", "stdio"]
    }
  }
}
```

## 配置

默认目录是 `~/.mcp-manager/`，可用 `--config` 和 `--mcp-config` 指定其他文件。

`config.json` 保存程序设置：

```json
{
  "host": "127.0.0.1",
  "port": 3333,
  "loading": "lazy",
  "lifecycle": { "mode": "idle", "idleTimeoutSec": 300 },
  "optimize": {
    "search": true,
    "searchIndex": false,
    "pageSize": 10,
    "namesOnly": true,
    "annotations": true,
    "hideDestructive": false
  }
}
```

`mcp.json` 保存上游服务器：

```json
{
  "mcpServers": {
    "example": {
      "type": "streamable-http",
      "url": "https://example.com/mcp",
      "enabled": true,
      "description": "示例服务",
      "tools": ["read_*", "!write_*"]
    },
    "local": {
      "type": "stdio",
      "command": "node",
      "args": ["server.js"],
      "env": {},
      "cwd": "",
      "lifecycle": { "mode": "idle", "idleTimeoutSec": 300 }
    }
  }
}
```

每台服务器的描述、启停、工具过滤和自动关闭策略跟随该服务器保存。CLI、Web 和手动编辑会自动作用于使用同一配置的进程；监听地址和端口变更需重启。

手动编辑文件后，新增、重新启用或连接参数有变化的服务器会自动读取工具目录，读完即释放上游。文件内容无效时，程序继续使用上一次有效的配置，并在管理页显示错误；改对后自动恢复。

stdio 上游继承 mcp-manager 进程的环境变量，`env` 里的同名项覆盖继承值。

## Agent 如何使用

默认延迟加载：

1. `mcp_search` 用任务原话查找工具。初始化说明和搜索工具描述都会列出可用服务器名。
2. `mcp_load({ "server": "example", "tool": "read_item" })` 查看参数并加载。
3. `mcp_call({ "server": "example", "tool": "read_item", "arguments": {} })` 调用。
4. `mcp_unload({ "server": "example" })` 释放当前会话对该服务器的使用。

设置 `"loading": "dynamic"` 后为动态插入：`mcp_load` 把选中的工具加入当前会话的工具列表（`mcp__<服务器名>__<工具名>`，带参数定义）并通知客户端刷新，模型按名称直接调用；`mcp_unload` 把它们移出列表。这个方式没有 `mcp_call`，各会话各记各的加载。

设置 `"loading": "eager"` 后，客户端可直接列出并调用所有允许的上游工具。工具以 `mcp__<服务器名>__<工具名>` 列出，避免不同服务器的同名工具冲突，按列出的名称调用。

加载服务器后，Agent 可自行决定是否使用 `list_mcp_resources`、`list_mcp_resource_templates` 和 `read_mcp_resource` 查看上游文档。程序不预读资源，也不要求读完才能调用工具。

## 命令行管理

```sh
mcp-manager list
mcp-manager add example '{"type":"streamable-http","url":"https://example.com/mcp"}'
mcp-manager get example
mcp-manager edit example '{"type":"streamable-http","url":"https://example.com/mcp","enabled":false}'
mcp-manager enable example on
mcp-manager probe '{"type":"stdio","command":"node","args":["server.js"]}'
mcp-manager refresh example
mcp-manager clear example
mcp-manager remove example
```

配置也可写成 `@path/to/config.json`，从文件读取。`settings` 不带参数显示当前设置，带 JSON 或 `@文件` 时替换设置。

## Web 管理页

`http` 模式下打开 `http://<监听地址>:<端口>/`，与 `/mcp` 同端口。

- **服务器**：列出名称、描述、工具数与 token 估算、启用开关。可筛选，点一行进入编辑。
- **新增 / 编辑**：粘贴 Claude Code 兼容的连接 JSON。「密钥」页遮罩显示 `env` 与 `headers`，「工具列表」页读取清单并勾选要加载的工具，「探测连接」在保存前验证。编辑态可删除。
- **设置**：加载方式、自动关闭、工具检索、目录缓存、注解与安全、监听地址。改监听地址后需重启。

页面里的操作会立即生效并显示。用命令行或手动改了配置后，页面在下一次操作或刷新后才会显示新的内容。

## 访问范围

程序不提供身份验证。默认仅监听本机；将 `host` 改为其他地址前，应确认网络范围。能访问端口的人可以调用上游工具、修改配置，并通过 stdio 配置启动本机命令。

## 验证

```sh
npm run typecheck
npm test
```

测试使用临时配置和模拟上游，不读取日常 MCP 配置。覆盖配置校验、协议层输出、stdio 模式完整流程（含客户端关闭标准输入后进程退出）、http 模式的会话隔离与配置热更新（含手动编辑后自动读取工具目录、内容无效时沿用旧配置）、全部加载和动态插入模式，以及从插件移植的搜索、过滤、命名和 token 估算模块。

发布前另做过：`npm pack` 后在临时目录安装，实测命令行帮助、stdio 握手与按需调用、Web 页面静态资源与 `/mcp`；Web 页面在桌面、窄屏（390 宽）和暗色下逐项操作过。

未做端到端验证：`hideDestructive`、`searchIndex` 的完整流程，`keep-alive`、`per-call` 自动关闭策略与空闲超时的进程回收，以及并发加载。
