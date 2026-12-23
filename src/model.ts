import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { McpOptimizeFlags } from './mcp-optimize.js'

export interface Lifecycle {
  mode: 'idle' | 'keep-alive' | 'per-call'
  idleTimeoutSec: number
}

export interface Settings {
  host: string
  port: number
  loading: 'lazy' | 'dynamic' | 'eager'
  optimize: McpOptimizeFlags
  lifecycle: Lifecycle
}

export type Connection =
  | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; cwd?: string }
  | { type: 'streamable-http'; url: string; headers?: Record<string, string> }

export type ServerConfig = Connection & {
  enabled?: boolean
  description?: string
  tools?: string[]
  lifecycle?: Partial<Lifecycle>
}

export interface Config {
  settings: Settings
  servers: Record<string, ServerConfig>
}

export interface Discovery {
  tools: Tool[]
  instructions: string
  ttlMs?: number
}

export interface Entry extends Discovery {
  fetchedAt: number
}

export interface Upstream {
  client: Client
  discovery: Discovery
}

/** Shared by all sessions in one process. Session membership is managed separately. */
export interface Backend {
  config(): Config
  cached(name: string): Entry | undefined
  refresh(name: string): Promise<Discovery>
  use<T>(session: string, name: string, run: (upstream: Upstream) => Promise<T>): Promise<T>
  release(session: string, name?: string): void
  onChange(listener: (name?: string) => void): () => void
}
