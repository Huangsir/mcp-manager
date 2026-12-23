# mcp-manager 配置

## stdio 客户端配置

在 MCP 客户端中添加 `mcp-manager`。以下示例适用于使用 `mcpServers` 的客户端，任选一种即可。

**全局安装后**

```json
{
  "mcpServers": {
    "mcp-manager": {
      "command": "mcp-manager",
      "args": ["stdio"]
    }
  }
}
```

**通过 npx 直接运行**

```json
{
  "mcpServers": {
    "mcp-manager": {
      "command": "npx",
      "args": ["-y", "git+https://github.com/Huangsir/mcp-manager.git", "stdio"]
    }
  }
}
```

## 上游服务器

在 `~/.mcp-manager/mcp.json` 的 `mcpServers` 下按名称添加服务器。下面的示例接入一个 HTTP 服务和一个本地进程，使用时请替换地址和脚本路径。

```json
{
  "mcpServers": {
    "docs": {
      "type": "streamable-http",
      "url": "https://example.com/mcp",
      "tools": ["read_*", "!read_private_*"]
    },
    "local": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/server.js"],
      "lifecycle": { "mode": "idle", "idleTimeoutSec": 60 }
    }
  }
}
```

| 字段 | 适用范围 | 说明 |
| --- | --- | --- |
| `type` | 通用 | `stdio` 或 `streamable-http`。省略时，有 `command` 则使用 stdio，否则使用 HTTP |
| `enabled` | 通用 | 默认 `true`，设为 `false` 可停用服务器并保留配置 |
| `description` | 通用 | 服务器说明，供工具搜索使用 |
| `tools` | 通用 | 按工具名过滤，省略或留空时保留全部工具 |
| `url` | HTTP | 必填，完整的 HTTP 或 HTTPS 地址 |
| `headers` | HTTP | 请求头，键和值均为字符串 |
| `command` | stdio | 必填，启动上游服务器的命令 |
| `args` | stdio | 命令行参数，每个参数是数组中的一个字符串 |
| `cwd` | stdio | 进程的工作目录 |
| `env` | stdio | 环境变量，字符串值覆盖从 mcp-manager 继承的同名变量 |
| `lifecycle` | stdio | 为这台服务器覆盖全局自动关闭设置，可单独指定 `mode` 或 `idleTimeoutSec` |

`tools` 中的 `*` 匹配任意数量的字符，`?` 匹配单个字符。普通规则指定保留范围，以 `!` 开头的规则优先排除匹配项。上例只允许 `read_` 开头的工具，并排除 `read_private_` 开头的工具。只有排除规则时，其余工具全部保留。

## 程序设置

`~/.mcp-manager/config.json` 中的字段均可省略。例如，以下配置将 HTTP 端口改为 `8080`，并启用动态插入。

```json
{
  "port": 8080,
  "loading": "dynamic"
}
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `host` | `"127.0.0.1"` | HTTP 监听地址。服务不提供身份验证，请限制可访问该端口的设备 |
| `port` | `3333` | HTTP 端口，设为 `0` 由系统分配 |
| `loading` | `"lazy"` | 工具加载方式，见下表 |
| `lifecycle.mode` | `"idle"` | `idle` 空闲后关闭，`per-call` 每次使用后关闭，`keep-alive` 在会话使用期间保持运行 |
| `lifecycle.idleTimeoutSec` | `300` | `idle` 模式的空闲秒数，须为正整数 |
| `optimize.search` | `true` | 在按需加载时提供 `mcp_search` |
| `optimize.searchIndex` | `false` | 搜索时允许连接尚未收录工具目录的服务器 |
| `optimize.pageSize` | `10` | 搜索和加载结果的每页工具数，范围为 1 到 50 |
| `optimize.namesOnly` | `true` | `mcp_load` 默认返回摘要，指定工具名时返回完整参数 |
| `optimize.annotations` | `true` | 显示上游提供的工具行为标注 |
| `optimize.hideDestructive` | `false` | 隐藏上游明确标注 `destructiveHint: true` 的工具 |

### 工具加载方式

| `loading` | 客户端如何调用工具 |
| --- | --- |
| `lazy` 延迟加载 | 用 `mcp_load` 加载工具，再由 `mcp_call` 转发调用 |
| `dynamic` 动态插入 | 用 `mcp_load` 加载后，客户端刷新工具列表，按名称直接调用 |
| `eager` 全部加载 | 连接时即可列出并直接调用所有已启用服务器中允许的工具 |

`lazy` 和 `dynamic` 支持用 `mcp_search` 查找工具，用 `mcp_unload` 释放当前会话加载的服务器。`lifecycle` 只对这两种模式下的 stdio 上游生效。

## 指定配置文件

使用 `--config` 指定程序设置，使用 `--mcp-config` 指定上游服务器配置。`--host` 和 `--port` 只覆盖本次 HTTP 启动的监听地址和端口。

```sh
mcp-manager http --config ./config.json --mcp-config ./mcp.json --port 8080
```

共用配置文件的进程会自动应用修改。更改监听地址或端口后需重启 HTTP 服务。运行中读到无效配置时，程序继续使用上一次有效的配置，文件修正后自动恢复。
