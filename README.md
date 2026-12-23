# mcp-manager

通过 Web 或命令行管理多个 MCP 服务器。Agent 只需连接 mcp-manager，就能按需查找和调用各个服务器的工具。

## 安装

需要 Git 和 Node.js 22.13.0 或更高版本。使用 `npx` 可直接跳到[运行](#运行)。

全局安装和 `npx` 都使用 GitHub 的 `main` 分支，可能包含尚未发布的改动。

```sh
npm install -g Huangsir/mcp-manager
```

## 运行

需要 Web 管理页时选 HTTP。希望 MCP 客户端自动启停进程时选 stdio。

### HTTP

**全局安装后**

```sh
mcp-manager http
```

**通过 npx 直接运行**

```sh
npx -y git+https://github.com/Huangsir/mcp-manager.git http
```

1. 打开 [Web 管理页](http://127.0.0.1:3333/)，点击「新增 MCP」，粘贴[服务器配置](#配置)并保存。
2. 在 MCP 客户端中选择 Streamable HTTP，填入 `http://127.0.0.1:3333/mcp`。

> HTTP 服务默认只监听本机，不提供身份验证。能访问该端口的人可以修改配置、调用工具和执行本机命令。

### stdio

将以下任一命令填入 [MCP 客户端配置](docs/config.md#stdio-客户端配置)，无需启动 HTTP 服务。

**全局安装后**

```sh
mcp-manager stdio
```

**通过 npx 直接运行**

```sh
npx -y git+https://github.com/Huangsir/mcp-manager.git stdio
```

## 配置

HTTP 和 stdio 默认共用两个配置文件。

| 文件 | 用途 |
| --- | --- |
| `~/.mcp-manager/mcp.json` | 上游服务器的连接信息、启用状态和工具过滤规则 |
| `~/.mcp-manager/config.json` | 监听地址、端口和工具加载方式 |

在 `mcp.json` 中添加 HTTP 服务器时，将示例地址替换为实际的 MCP 地址。

```json
{
  "mcpServers": {
    "example": {
      "type": "streamable-http",
      "url": "https://example.com/mcp"
    }
  }
}
```

服务器配置保存后自动生效。更改监听地址或端口后需重启 HTTP 服务。

查看[完整配置说明](docs/config.md)，或运行 `mcp-manager --help` 查看命令行用法。

## License

[Apache License 2.0](LICENSE) · [第三方声明](NOTICE)
