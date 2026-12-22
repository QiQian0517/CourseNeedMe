import { DatabaseSync } from 'node:sqlite'
import type { HistoryEntry } from '../shared/types'

export class HistoryStore {
  private db?: DatabaseSync

  constructor(private path: string, private changed: () => void) {}

  private database(): DatabaseSync {
    if (!this.db) {
      const db = new DatabaseSync(this.path)
      db.exec(`PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS ai_history_access (allowed INTEGER PRIMARY KEY CHECK(allowed=1));
        CREATE TABLE IF NOT EXISTS visits (
          id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL,
          title TEXT NOT NULL, visitedAt INTEGER NOT NULL
        )`)
      this.db = db
    }
    return this.db
  }

  hasAiAccess(): boolean {
    return !!this.database().prepare('SELECT 1 FROM ai_history_access WHERE allowed=1').get()
  }

  setAiAccess(enabled: boolean): void {
    this.database().exec(enabled
      ? 'INSERT OR IGNORE INTO ai_history_access VALUES(1)'
      : 'DELETE FROM ai_history_access')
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

  byId(id: number) {
    return this.database().prepare('SELECT * FROM visits WHERE id=?').get(id) as unknown as HistoryEntry | undefined
  }

  forAI(query: string, offset: number, limit: number) {
    const term = query.trim().toLowerCase()
    const encoded = encodeURI(term).toLowerCase()
    const items: HistoryEntry[] = []
    // Filter only the exposed fields so a search cannot probe hidden URL parameters.
    const rows = this.database().prepare('SELECT id,title,url,visitedAt FROM visits ORDER BY id DESC').iterate()
    let skipped = 0
    for (const row of rows) {
      const url = String(row.url).split(/[?#]/, 1)[0]
      const title = String(row.title).replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1').slice(0, 300)
      if (term && !title.toLowerCase().includes(term) && !url.toLowerCase().includes(term) &&
          !url.toLowerCase().includes(encoded)) continue
      if (skipped++ < offset) continue
      if (items.length === limit) return { items, offset, hasMore: true }
      items.push({ id: Number(row.id), title, url, visitedAt: Number(row.visitedAt) })
    }
    return { items, offset, hasMore: false }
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
