import { DatabaseSync } from 'node:sqlite'
import type { HistoryEntry } from '../shared/types'

export class HistoryStore {
  private db?: DatabaseSync

  constructor(private path: string, private changed: () => void) {}

  private database(): DatabaseSync {
    if (!this.db) {
      const db = new DatabaseSync(this.path)
      db.exec(`PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS visits (
          id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL,
          title TEXT NOT NULL, visitedAt INTEGER NOT NULL
        )`)
      this.db = db
    }
    return this.db
  }

  visit(raw: string, title: string): number | undefined {
    if (!/^https?:/i.test(raw)) return
    const url = new URL(raw)
    url.username = url.password = ''
    const result = this.database().prepare('INSERT INTO visits(url,title,visitedAt) VALUES(?,?,?)')
      .run(url.href, title, Date.now())
    this.changed()
    return Number(result.lastInsertRowid)
  }

  rename(id: number, title: string): void {
    if (this.database().prepare('UPDATE visits SET title=? WHERE id=? AND title<>?').run(title, id, title).changes)
      this.changed()
  }

  suggest(query: string): HistoryEntry[] {
    const term = query.trim().toLowerCase()
    if (!term || term.length > 2048) return []
    const encoded = encodeURI(term).toLowerCase()
    const rows = this.database().prepare(`
      SELECT * FROM visits
      WHERE instr(lower(title), ?) OR instr(lower(url), ?) OR instr(lower(url), ?)
      ORDER BY id DESC
    `).iterate(term, term, encoded)
    const results: HistoryEntry[] = []
    for (const row of rows) {
      if (results.some(item => item.url === row.url)) continue
      results.push(row as unknown as HistoryEntry)
      if (results.length === 6) break
    }
    return results
  }

  list(): HistoryEntry[] {
    return this.database().prepare('SELECT * FROM visits ORDER BY id DESC').all() as unknown as HistoryEntry[]
  }

  clear(ids: number[]): void {
    if (!Array.isArray(ids) || !ids.every(Number.isSafeInteger)) throw new Error('记录编号无效')
    // 只删除确认时选中的记录，即使此时有新访问也不会被误删。
    this.database().prepare('DELETE FROM visits WHERE id IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids))
    this.changed()
  }
}
