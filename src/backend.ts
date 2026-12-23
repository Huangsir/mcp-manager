import { isDeepStrictEqual } from 'node:util'
import { Catalog, identity } from './catalog.js'
import type { Backend, Config, Discovery, Entry, ServerConfig, Upstream } from './model.js'
import { Connection } from './pool.js'

export { expired } from './catalog.js'

export class Manager implements Backend {
  private current: Config
  private readonly catalog: Catalog
  private readonly listeners = new Set<(name?: string) => void>()
  private readonly connections = new Map<string, Connection>()
  // Session membership outlives an idle or per-call stdio transport.
  private readonly holders = new Map<string, Set<string>>()
  private readonly clients = new Set<Connection>()
  private closed = false

  constructor(config: Config, dbPath: string) {
    this.current = config
    this.catalog = new Catalog(dbPath)
  }

  config(): Config { return this.current }

  update(next: Config): void {
    if (isDeepStrictEqual(this.current, next)) return
    const previous = this.current
    this.current = next
    for (const [name, spec] of Object.entries(previous.servers)) {
      const replacement = next.servers[name]
      const connection = this.connections.get(name)
      if (!replacement || (spec.enabled !== false && replacement.enabled === false) || identity(spec) !== identity(replacement)) {
        this.holders.delete(name)
        if (connection) {
          this.connections.delete(name)
          // Detach immediately. Already dispatched operations can still finish.
          if (!connection.active || !connection.discovery) void this.stop(connection)
        }
      } else if (connection) this.settle(name, connection)
    }
    this.notify()
  }

  onChange(listener: (name?: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(name?: string): void {
    for (const listener of this.listeners) listener(name)
  }

  cached(name: string): Entry | undefined {
    const spec = this.current.servers[name]
    if (Object.hasOwn(this.current.servers, name)) return this.catalog.get(name, identity(spec))
  }

  clear(name?: string): void { this.catalog.clear(name) }

  connected(name: string): boolean { return !!this.connections.get(name)?.discovery }

  async probe(spec: ServerConfig): Promise<Discovery> {
    if (this.closed) throw new Error('服务已关闭')
    const probe = new Connection(spec, () => {}, () => {})
    this.clients.add(probe)
    try { return await probe.ready } finally { await this.stop(probe) }
  }

  async refresh(name: string, options?: { allowDisabled?: boolean }): Promise<Discovery> {
    const spec = this.server(name, options?.allowDisabled)
    const existing = this.connections.get(name)
    const connection = existing ?? this.open(name, spec)
    return this.busy(name, connection, async () => {
      if (!existing || !connection.discovery) return connection.ready
      const save = this.catalog.begin(name, identity(spec))
      const previous = connection.discovery
      const discovery = await connection.relist()
      this.check(name, connection)
      save(discovery)
      if (!isDeepStrictEqual(previous.tools, discovery.tools)) this.notify(name)
      return discovery
    })
  }

  async use<T>(session: string, name: string, run: (upstream: Upstream) => Promise<T>): Promise<T> {
    const spec = this.server(name)
    const connection = this.connections.get(name) ?? this.open(name, spec)
    const sessions = this.holders.get(name) ?? new Set<string>()
    this.holders.set(name, sessions)
    const held = sessions.has(session)
    sessions.add(session)
    return this.busy(name, connection, async () => {
      try {
        await connection.ready
        this.check(name, connection)
      } catch (error) {
        if (!held && this.holders.get(name) === sessions) this.release(session, name)
        throw error
      }
      if (!sessions.has(session)) throw new Error('会话已释放该服务器')
      return connection.run(run)
    })
  }

  release(session: string, name?: string): void {
    for (const [key, sessions] of this.holders) {
      if (name !== undefined && key !== name) continue
      if (!sessions.delete(session) || sessions.size) continue
      this.holders.delete(key)
      const connection = this.connections.get(key)
      if (connection) this.settle(key, connection)
    }
  }

  private server(name: string, allowDisabled = false): ServerConfig {
    if (this.closed) throw new Error('服务已关闭')
    const spec = this.current.servers[name]
    if (!Object.hasOwn(this.current.servers, name) || (!allowDisabled && spec.enabled === false)) {
      throw new Error(`找不到服务器或服务器已禁用：${name}`)
    }
    return spec
  }

  private check(name: string, connection: Connection): void {
    if (this.connections.get(name) !== connection) throw new Error('上游连接已关闭或配置已更改')
  }

  private open(name: string, spec: ServerConfig): Connection {
    const previous = this.cached(name)
    const save = this.catalog.begin(name, identity(spec))
    const connection = new Connection(spec, async () => {
      // A notification may arrive while the initial paginated list is in flight.
      try {
        if (!connection.discovery) await connection.ready
        if (this.connections.get(name) === connection) await this.refresh(name)
      } catch { /* Keep the last complete list until the next refresh. */ }
    }, () => {
      if (this.connections.get(name) === connection) this.connections.delete(name)
      clearTimeout(connection.timer)
      this.clients.delete(connection)
    })
    this.connections.set(name, connection)
    this.clients.add(connection)
    connection.ready = connection.ready.then(discovery => {
      this.check(name, connection)
      save(discovery)
      if (previous && !isDeepStrictEqual(previous.tools, discovery.tools)) this.notify(name)
      return discovery
    }).catch(error => {
      if (this.connections.get(name) === connection) this.connections.delete(name)
      void this.stop(connection)
      throw error
    })
    return connection
  }

  private async busy<T>(name: string, connection: Connection, operation: () => Promise<T>): Promise<T> {
    clearTimeout(connection.timer)
    connection.active++
    try { return await operation() } finally {
      connection.active--
      connection.idleSince = Date.now()
      this.settle(name, connection)
    }
  }

  private settle(name: string, connection: Connection): void {
    if (connection.active) return
    clearTimeout(connection.timer)
    const stop = () => {
      if (this.connections.get(name) === connection) this.connections.delete(name)
      void this.stop(connection)
    }
    if (this.connections.get(name) !== connection || !this.holders.has(name)) return stop()
    const { settings, servers } = this.current
    // Eager sessions keep every upstream open; on-demand sessions (lazy, dynamic) follow the lifecycle policy.
    if (settings.loading === 'eager' || connection.spec.type !== 'stdio') return
    const policy = { ...settings.lifecycle, ...servers[name].lifecycle }
    if (policy.mode === 'keep-alive') return
    const delay = policy.idleTimeoutSec * 1000 - (Date.now() - connection.idleSince)
    if (policy.mode === 'per-call' || delay <= 0) return stop()
    connection.timer = setTimeout(stop, delay).unref()
  }

  private async stop(connection: Connection): Promise<void> {
    await connection.close()
    this.clients.delete(connection)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.connections.clear()
    this.holders.clear()
    this.listeners.clear()
    this.catalog.close()
    await Promise.all([...this.clients].map(connection => this.stop(connection)))
  }
}
