# mcp-manager

## 使用场景

管理多个 MCP 服务器的人需要在本机检查连接、启停服务、控制工具的可见范围，并让不同 Agent 使用同一套配置。日常操作从服务器列表进入，编辑一条配置时可以先验证再保存。

## Platform

Web 管理页沿用 dsh-mcp-manager 的服务器与设置分区、工具筛选和 JSON 编辑方式。保留键盘操作和窄屏可用性。命令行可以独立管理同一批服务器。

## Stack

TypeScript 和 Node.js。管理页由提供 Streamable HTTP 的程序一并提供。程序不依赖 DSH，也无需用户另装 Web 服务。
