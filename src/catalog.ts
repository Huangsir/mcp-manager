import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Discovery, Entry, ServerConfig } from './model.js'

/** Only connection fields affect identity. Never store a command, URL, env or headers. */
export function identity(spec: ServerConfig): string {
  const fields = spec.type === 'stdio'
    ? [spec.type, spec.command, spec.args ?? [], spec.cwd ? resolve(spec.cwd) : '', Object.entries(spec.env ?? {}).sort()]
    : [spec.type, spec.url, Object.entries(spec.headers ?? {}).sort()]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

export function expired(entry: Entry): boolean {
  return entry.ttlMs !== undefined && (entry.ttlMs === 0 || Date.now() - entry.fetchedAt >= entry.ttlMs)
}

export class Catalog {
  private readonly db: DatabaseSync

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS catalog (
        name TEXT NOT NULL, identity TEXT NOT NULL, revision TEXT NOT NULL, entry TEXT,
        PRIMARY KEY (name, identity)
      );
    `)
  }

  get(name: string, key: string): Entry | undefined {
    const row = this.db.prepare('SELECT entry FROM catalog WHERE name = ? AND identity = ?').get(name, key)
    return typeof row?.entry === 'string' ? JSON.parse(row.entry) : undefined
  }

  // Another process can clear or refresh this entry while the upstream is answering.
  // Reserve a revision without hiding the last successful discovery or holding a lock.
  begin(name: string, key: string): (discovery: Discovery) => void {
    const revision = randomUUID()
    this.db.prepare(`INSERT INTO catalog (name, identity, revision) VALUES (?, ?, ?)
      ON CONFLICT(name, identity) DO UPDATE SET revision = excluded.revision`).run(name, key, revision)
    return discovery => {
      this.db.prepare('UPDATE catalog SET entry = ? WHERE name = ? AND identity = ? AND revision = ?')
        .run(JSON.stringify({ ...discovery, fetchedAt: Date.now() }), name, key, revision)
    }
  }

  clear(name?: string): void {
    if (name === undefined) this.db.exec('DELETE FROM catalog')
    else this.db.prepare('DELETE FROM catalog WHERE name = ?').run(name)
  }

  close(): void {
    this.db.close()
  }
}
