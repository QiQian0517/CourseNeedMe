import {parseSkill,skillDoc,skillName} from './skill.ts'
import type { PluginLearningPack, PluginLearningMemoryEntry, PluginLearningSkillEntry } from '../../../shared/plugins'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Row = Record<string, any>
const uid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
function atomic(file: string, body: string) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, body, { flag: 'wx', mode: 0o600, flush: true })
    renameSync(tmp, file)
  } finally {
    rmSync(tmp, { force: true })
  }
}
function read(file: string) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2000000) throw Error('无效的记忆文件')
  return readFileSync(file, 'utf8')
}
function safe(value: unknown) {
  const text = JSON.stringify(value)
  if (
    Buffer.byteLength(text) > 1500000 ||
    /(?:Bearer\s+[\w./+-]{12,}|ai-[a-f0-9]{18,}\.token|-----BEGIN [\w ]*PRIVATE KEY|(?:password|密码|api[_-]?key|cookie|access_token|authorization)["']?\s*[:=：]\s*["']?[^\s"',}]{3,}|https?:\/\/[^\s"]+[?&](?:token|key|code|secret)=)/i.test(
      text,
    )
  )
    throw Error('内容过大或包含疑似敏感信息')
}
function terms(s: string) {
  return [
    ...new Set(
      (s.toLowerCase().match(/[a-z0-9_-]+|[\u3400-\u9fff]+/g) ?? []).flatMap((w) =>
        /^[\u3400-\u9fff]/.test(w) && w.length > 2
          ? Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2))
          : [w],
      ),
    ),
  ].slice(0, 64)
}
function info(row: Row) {
  const { body, definition, header, ...card } = row
  return {
    ...card,
    ...(row.kind==='workflow'?{skillName:skillName(row),executable:!!definition}:{}),
    length: body.length,
    summary: body.slice(0, 120),
    requires: row.capabilities ?? definition?.requires ?? [],
    writes: row.writes ?? (definition ? JSON.stringify(definition).includes('"op":"call"') : false),
  }
}
export class LearningLibrary {
  private db: DatabaseSync
  private skills: string
  private notes: string
  private versions: string
  private pending: string
  private packStates = new Map<string, { name: string; enabled: boolean }>()
  private packOriginals = new Map<string, PluginLearningPack>()
  private rows = new Map<string, Row>()
  private lastScan = 0
  private settings: string
  private options = { first:true,skillFirst:true, required:true, interval:200, skillRequired:true, skillInterval:500, autoSkill:true }
  private enabled:(id:'memory'|'skill'|'fast_response')=>boolean
  generation = 0
  constructor(root: string, enabled:(id:'memory'|'skill'|'fast_response')=>boolean=()=>true) {
    this.enabled=enabled
    this.skills=join(root,'skills')
    this.settings = join(root, 'preferences.json')
    this.notes = join(root, 'memories')
    this.versions = join(root, 'revisions')
    this.pending = join(root, 'pending.json')
    for (const folder of [root, this.notes, this.versions,this.skills]) {
      mkdirSync(folder, { recursive: true })
      if (lstatSync(folder).isSymbolicLink()) throw Error('无效存储目录')
    }
    if (existsSync(this.settings)){
      const prefs=JSON.parse(read(this.settings))
      this.options={first:prefs.first!==false,skillFirst:prefs.skillFirst!==false,required:prefs.required!==false, interval:Number.isSafeInteger(prefs.interval)&&prefs.interval>0?prefs.interval:200,skillRequired:prefs.skillRequired!==false,
        skillInterval:Number.isSafeInteger(prefs.skillInterval)&&prefs.skillInterval>0?prefs.skillInterval:500,
        autoSkill:(prefs.autoSkill??prefs.autoLearn)!==false}
    }
    this.db = new DatabaseSync(join(root, 'workflows.sqlite'))
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS versions(id TEXT, rev INTEGER, data TEXT NOT NULL, PRIMARY KEY(id,rev));
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, updated INTEGER, data TEXT NOT NULL);
      PRAGMA user_version=1;`)
    const latest = this.db
      .prepare('SELECT data FROM versions v JOIN (SELECT id,max(rev) rev FROM versions GROUP BY id) USING(id,rev)')
      .all()
    for (const item of latest) {
      const row = JSON.parse(String(item.data))
      this.rows.set(row.id, row)
    }
    if (!latest.length) {
      for (const file of readdirSync(this.versions)
        .filter((f) => /^[\da-f-]{36}\.\d+\.json$/i.test(f))
        .sort((a, b) => parseInt(a.split('.')[1]) - parseInt(b.split('.')[1]))) {
        const row = JSON.parse(read(join(this.versions, file)))
        if (uid.test(row.id) && file === row.id + '.' + row.revision + '.json') this.index([row])
      }
    }
    if (existsSync(this.pending)) {
      const rows = JSON.parse(read(this.pending))
      if (!Array.isArray(rows) || rows.some((r) => !uid.test(r.id) || !Number.isSafeInteger(r.revision)))
        throw Error('无效的恢复日志')
      this.commit(rows)
    }
    this.refresh(true)

    if(this.enabled('memory'))this.writeIndex()
  }
  private packActive(row: Row) {
    return !row.pack || this.packStates.get(String(row.pack))?.enabled === true
  }
  private packRow(pack: PluginLearningPack, entry: PluginLearningMemoryEntry | PluginLearningSkillEntry, kind: 'memory' | 'workflow'): Row {
    const base = {
      id: entry.id,
      pack: pack.id,
      packName: pack.name,
      packFile: entry.file,
      packHash: entry.hash,
      source: '插件 · ' + pack.name,
      status: 'active',
    }
    if (kind === 'memory') {
      const item = entry as PluginLearningMemoryEntry
      return {
        ...base,
        kind: 'memory',
        title: item.title,
        category: item.category,
        type: item.type,
        tags: [...item.tags],
        ...(item.aliases ? { aliases: [...item.aliases] } : {}),
        ...(item.when !== undefined ? { when: item.when } : {}),
        ...(item.avoid !== undefined ? { avoid: item.avoid } : {}),
        ...(item.scope !== undefined ? { scope: item.scope } : {}),
        favorite: !!item.favorite,
        verified: !!item.verified,
        body: item.body,
      }
    }
    const item = entry as PluginLearningSkillEntry
    return {
      ...base,
      kind: 'workflow',
      skillName: item.skillName,
      header: item.header,
      when: item.when,
      title: item.title,
      category: '未分类',
      tags: [],
      type: 'procedure',
      verified: false,
      body: item.body,
    }
  }
  syncPacks(packs: PluginLearningPack[]) {
    const beforeStates = JSON.stringify([...this.packStates])
    const nextStates = new Map(packs.map((pack) => [pack.id, { name: pack.name, enabled: pack.enabled }]))
    this.packStates = nextStates
    for (const pack of packs) this.packOriginals.set(pack.id, pack)
    const rows: Row[] = []
    const planned = new Set<string>()
    const skillOwner = new Map<string, string>()
    for (const row of this.rows.values()) if (row.kind === 'workflow') skillOwner.set(skillName(row), row.id)
    for (const pack of packs) {
      for (const entry of pack.memory) {
        const old = this.rows.get(entry.id)
        if (planned.has(entry.id)) continue
        if (old && (old.kind !== 'memory' || old.pack !== pack.id)) continue
        if (!old || old.packHash !== entry.hash || old.packName !== pack.name) {
          planned.add(entry.id)
          rows.push(this.version(this.packRow(pack, entry, 'memory'), old ? '插件原版更新' : '插件内置记忆'))
        }
      }
      for (const entry of pack.skills) {
        const old = this.rows.get(entry.id)
        if (planned.has(entry.id)) continue
        if (old && (old.kind !== 'workflow' || old.pack !== pack.id)) continue
        const owner = skillOwner.get(entry.skillName)
        if (owner && owner !== entry.id) continue
        if (!old || old.packHash !== entry.hash || old.packName !== pack.name) {
          skillOwner.set(entry.skillName, entry.id)
          planned.add(entry.id)
          rows.push(this.version(this.packRow(pack, entry, 'workflow'), old ? '插件原版更新' : '插件内置 SKILL'))
        }
      }
    }
    if (rows.length) this.commit(rows)
    else if (beforeStates !== JSON.stringify([...this.packStates])) {
      if (this.enabled('memory')) this.writeIndex()
      this.generation++
    }
  }
  resetPack(packId: string, kind: 'memory' | 'workflow') {
    const pack = this.packOriginals.get(packId)
    if (!pack) throw Error('未找到插件内置资料')
    const entries = kind === 'memory' ? pack.memory : pack.skills
    if (!entries.length) throw Error(kind === 'memory' ? '插件未提供内置记忆' : '插件未提供内置 SKILL')
    const rows: Row[] = []
    for (const entry of entries) {
      const old = this.rows.get(entry.id)
      if (kind === 'workflow') {
        const clash = [...this.rows.values()].find((r) => r.id !== entry.id && r.kind === 'workflow' && skillName(r) === (entry as PluginLearningSkillEntry).skillName)
        if (clash) throw Error('SKILL 名称与现有技能冲突：' + (entry as PluginLearningSkillEntry).skillName)
      }
      if (old && (old.kind !== kind || old.pack !== packId)) throw Error('内置资料 ID 冲突：' + entry.id)
      rows.push(this.version(this.packRow(pack, entry, kind), '重置为插件原版'))
    }
    this.commit(rows)
    return rows.length
  }
  private writeIndex(){
    const lines=['# MEMORY','']
    for(const r of [...this.rows.values()].filter(r=>r.kind==='memory'&&r.status==='active'&&!r.conflict&&this.packActive(r))
      .sort((a,b)=>Number(b.favorite)-Number(a.favorite)||b.updated-a.updated)){
      const title=String(r.title).replace(/[\[\]\r\n]/g,' ').slice(0,100)
      const line='- ['+title+']('+r.id+'.md) · '+[r.type,r.scope,r.when].filter(Boolean).join(' · ').replace(/\s+/g,' ').slice(0,120)
      if(lines.length>=200||Buffer.byteLength(lines.join('\n')+'\n'+line+'\n')>25000)break
      lines.push(line)
    }
    atomic(join(this.notes,'MEMORY.md'),lines.join('\n')+'\n')
  }
  private publishSkill(r:Row,initial=false){
    const name=skillName(r)
    if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))throw Error('无效技能目录')
    const folder=join(this.skills,name)
    if(lstatSync(this.skills).isSymbolicLink())throw Error('技能目录无效')
    mkdirSync(folder,{recursive:true})
    if(lstatSync(folder).isSymbolicLink())throw Error('技能目录无效')
    const path=join(folder,'SKILL.md')
    if(r.status!=='active'){rmSync(path,{force:true});return}
    if(!initial||!existsSync(path))atomic(path,skillDoc(r))
  }
  reviewPolicy(change?: {required:boolean; interval:number; first?:boolean}, kind:"memory"|"skill"="memory"){
    if(change!==undefined){
      if(typeof change?.required!=='boolean'||!Number.isSafeInteger(change.interval)||change.interval<1)
        throw Error('调用间隔必须是正整数')
      if(change.first!==undefined && typeof change.first!=='boolean')throw Error('首次强制设置无效')
      const next=kind==='skill'
        ? {...this.options,skillFirst:change.first??this.options.skillFirst,skillRequired:change.required,skillInterval:change.interval}
        : {...this.options,first:change.first??this.options.first,required:change.required,interval:change.interval}
      atomic(this.settings,JSON.stringify(next))
      this.options=next
      this.generation++
    }
    if(kind==='skill')return {first:this.options.skillFirst,required:this.options.skillRequired,interval:this.options.skillInterval}
    const {required,interval,first}=this.options
    return {required,interval,first}
  }
  config(autoLearn?:boolean,kind:'skill'|'memory'='memory'){
    if(kind==='skill' && typeof autoLearn==='boolean'){
      const next={...this.options,autoSkill:autoLearn}
      atomic(this.settings,JSON.stringify(next))
      this.options=next
      this.generation++
    }
    return {autoLearn:kind==='memory'||this.options.autoSkill,generation:this.generation}
  }
  purge(id: string, revision: number) {
    if (!uid.test(id)) throw Error('条目不存在')
    const row = this.lookup(id)
    if (row.status !== 'trash' || row.revision !== revision) throw Error('仅可清空回收站内当前版本')
    for (const f of readdirSync(this.versions))
      if (f.startsWith(id + '.') && f.endsWith('.json')) rmSync(join(this.versions, f))
    rmSync(join(this.notes, id + '.md'), { force: true })
    this.db.prepare('DELETE FROM versions WHERE id=?').run(id)
    this.db.prepare("DELETE FROM runs WHERE json_extract(data,'$.workflow')=?").run(id)
    this.rows.delete(id)
    this.generation++
    return true
  }
  close() {
    this.db.close()
  }
  private index(rows: Row[]) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const stmt = this.db.prepare('INSERT OR REPLACE INTO versions VALUES(?,?,?)')
      for (const row of rows) stmt.run(row.id, row.revision, JSON.stringify(row))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    for (const row of rows) this.rows.set(row.id, row)
  }
  private commit(rows: Row[], external=false) {
    for(const row of rows)if(row.kind==='workflow'){
      const name=skillName(row)
      if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)||lstatSync(this.skills).isSymbolicLink())throw Error('无效技能目录')
      const dir=join(this.skills,name)
      if(existsSync(dir)&&(lstatSync(dir).isSymbolicLink()||!lstatSync(dir).isDirectory()))throw Error('无效技能目录')
    }
    const journal = JSON.stringify(rows)
    if (Buffer.byteLength(journal) > 1900000) throw Error('请分批处理')
    atomic(this.pending, journal)
    for (const row of rows) {
      if (!uid.test(row.id) || !Number.isSafeInteger(row.revision)) throw Error('无效的版本')
      atomic(join(this.versions, row.id + '.' + row.revision + '.json'), JSON.stringify(row))
      if (row.kind === 'memory') {
        const file = join(this.notes, row.id + '.md')
        if (row.status === 'trash') rmSync(file, { force: true })
        else atomic(file, row.body)
      }
    }
    this.index(rows)
    if(rows.some(r=>r.kind==='memory'))this.writeIndex()
    if(!external)for(const r of rows)if(r.kind==='workflow')this.publishSkill(r)
    this.generation++
    rmSync(this.pending, { force: true })
  }
  private refreshSkills(){
    if(lstatSync(this.skills).isSymbolicLink())throw Error('技能目录无效')
    const known=new Map([...this.rows.values()].filter(r=>r.kind==='workflow').map(r=>[skillName(r),r]))
    for(const r of known.values())if(r.status==='active'&&!existsSync(join(this.skills,skillName(r),'SKILL.md'))){
      try{this.publishSkill(r,true)}catch{r.conflict=true}
    }
    for(const entry of readdirSync(this.skills,{withFileTypes:true})){
      const old=known.get(entry.name)
      if(!entry.isDirectory()||entry.isSymbolicLink()){if(old)old.conflict=true;continue}
      if(old&&old.status!=='active')continue
      const file=join(this.skills,entry.name,'SKILL.md')
      if(!existsSync(file))continue
      try{
        const markdown=read(file)
        if(old&&markdown.replace(/\r\n/g,'\n')===skillDoc(old).replace(/\r\n/g,'\n')){old.conflict=false;continue}
        const {skillName:name,header,guide,when}=parseSkill(markdown)
        if(name!==entry.name||guide.length>250000)throw Error('无效技能')
        const row=this.version({...old,id:old?.id??randomUUID(),kind:'workflow',skillName:name,
          title:old?.title||name,body:guide,header,when,verified:false,source:'外部编辑'},'外部编辑 SKILL.md')
        safe(row)
        this.commit([row],true)
      }catch{if(old)old.conflict=true}
    }
  }
  refresh(force = false) {
    if (!force && Date.now() - this.lastScan < 2500) return
    this.lastScan = Date.now()
    if(this.enabled('skill'))this.refreshSkills()
    if(!this.enabled('memory'))return
    for (const file of readdirSync(this.notes)) {
      const id = file.slice(0, -3)
      if (!file.endsWith('.md') || !uid.test(id)) continue
      const old = this.rows.get(id)
      if (old && (old.kind !== 'memory' || old.status === 'trash')) continue
      let body: string
      try {
        body = read(join(this.notes, file))
      } catch {
        if (old) old.conflict = true
        continue
      }
      if (body === old?.body) {
        if (old) old.conflict = false
        continue
      }
      try {
        safe(body)
      } catch {
        if (old) old.conflict = true
        continue
      }
      const row = this.version(
        {
          ...old,
          id,
          kind: 'memory',
          verified: false,
          title: old?.title || body.split('\n')[0].slice(0, 100) || id,
          body,
          source: '外部编辑',
        },
        '外部编辑',
      )
      this.commit([row])
    }
  }
  private version(row: Row, note: string): Row {
    const revision = (this.rows.get(row.id)?.revision ?? 0) + 1
    return {
      category: '未分类',
      tags: [],
      scope: '',
      favorite: false,
      status: 'active',
      ...row,
      revision,
      updated: Date.now(),
      note,
      hash: digest(JSON.stringify([row.body, row.definition,row.header])),
      conflict: false,
    }
  }
  lookup(id: string, revision?: number): Row {
    const latest = this.rows.get(id)
    if(latest&&!this.enabled(latest.kind==='workflow'?'skill':'memory'))throw Error('EXTENSION_DISABLED')
    if (!latest) throw Error('条目不存在')
    if (!this.packActive(latest)) throw Error('插件未开启，内置资料未加载')
    if (!revision || revision === latest.revision) return latest
    const r = this.db.prepare('SELECT data FROM versions WHERE id=? AND rev=?').get(id, revision)
    if (!r) throw Error('版本不存在')
    return JSON.parse(String(r.data))
  }
  log(id: string, data: Row) {
    this.generation++
    this.db.prepare('INSERT OR REPLACE INTO runs VALUES(?,?,?)').run(id, Date.now(), JSON.stringify(data))
    this.db.exec('DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY updated DESC LIMIT 300)')
  }
  runs() {
    return this.db
      .prepare('SELECT data FROM runs ORDER BY updated DESC LIMIT 300')
      .all()
      .map((r) => JSON.parse(String(r.data)))
  }
  private find(a: Row, local: boolean) {
    const words = terms(a.query ?? '')
    const candidates = []
    const failures = new Map<string, number>(),
      closed = new Set<string>()
    for (const r of this.runs()) {
      const id = r.workflow
      if (!id || closed.has(id) || r.revision !== this.rows.get(id)?.revision) continue
      if (r.state === 'completed') {
        closed.add(id)
        continue
      }
      if (r.state === 'failed' || r.state === 'timed_out') failures.set(id, Math.min(3, (failures.get(id) ?? 0) + 1))
    }
    for (const r of this.rows.values()) {
      if (
        !this.enabled(r.kind==='memory'?'memory':'skill') ||
        !this.packActive(r) ||
        (a.kind && r.kind !== a.kind) ||
        (a.status !== 'all' && r.status !== (a.status ?? 'active')) ||
        (a.category && r.category !== a.category && !r.category.startsWith(a.category + '/')) ||
        a.tags?.some((t: string) => !r.tags.includes(t)) ||
        (!local && r.conflict)
      )
        continue
      if (!local && r.kind === 'workflow' && r.capabilities?.some((k: string) => a.unavailable?.includes(k))) continue
      if (!local && r.scope && r.scope !== 'global' && r.scope !== a.scope && !a.scope?.endsWith('.' + r.scope))
        continue
      const title = [r.title,r.skillName, ...(r.tags ?? []), r.category, r.when, r.aliases?.join(' ')].join(' ').toLowerCase()
      const body = r.body.toLowerCase()
      const matched = words.filter((w) => title.includes(w) || body.includes(w))
      if (words.length && !matched.length) continue
      const penalty = failures.get(r.id) || 0
      if (!local && r.avoid && a.query && r.avoid.length > 2 && a.query.includes(r.avoid)) continue
      const score =
        matched.reduce((n, w) => n + (title.includes(w) ? 4 : 1), 0) +
        (r.favorite ? 6 : 0) +
        (r.scope && r.scope === a.scope ? 5 : 0) +
        (r.verified ? 2 : 0) +
        (r.type === 'preference' && r.verified ? 8 : 0) -
        (r.stale ? 8 : 0) -
        penalty * 4
      const pos = Math.max(0, body.indexOf(matched.find((w) => body.includes(w)) || '') - 20)
      const reason = [
        r.favorite ? '收藏' : '',
        r.scope === a.scope && r.scope ? '范围匹配' : '',
        ...matched.slice(0, 5),
        penalty ? '最近运行失败' : '',
        r.stale ? '待复核' : '',
        r.type === 'preference' && !r.verified ? '尚未确认的偏好' : '',
      ].filter(Boolean)
      candidates.push({ r, score, reason, excerpt: r.body.slice(pos, pos + 100) })
    }
    candidates.sort((a, b) => b.score - a.score || b.r.updated - a.r.updated)
    const offset = a.offset ?? 0
    return {
      total: candidates.length,
      items: candidates
        .slice(offset, offset + Math.min(a.limit ?? 3, 100))
        .map(({ r, reason, excerpt }) =>
          local
            ? { ...info(r), reason }
            : {
                id: r.id,
                kind: r.kind,
                ...(r.pack?{pack:r.pack,packName:r.packName}:{}),
                ...(r.kind==='workflow'?{name:skillName(r),description:r.when||r.title,executable:!!r.definition}:{}),
                title: r.title,
                revision: r.revision,
                category: r.category,
                scope: r.scope,
                type: r.type,
                verified: !!r.verified,
                when: r.when?.slice(0, 120),
                avoid: r.avoid?.slice(0, 120),
                excerpt: r.kind==='workflow'?undefined:excerpt,
                reason,
                requires: r.capabilities ?? r.definition?.requires ?? [],
                writes: info(r).writes,
              },
        ),
    }
  }
  request(name: string, a: Row, local = false): any {
    if (!local && !name.startsWith('memory_') && !this.options.autoSkill && (name.endsWith('save') || name.endsWith('manage')))
      throw Error('用户已关闭自动学习')
    this.refresh(name.endsWith('save') || name.endsWith('manage'))
    const kind = name.startsWith('memory_') ? 'memory' : 'workflow'
    if (name.endsWith('_find')) return this.find({ ...a, kind: kind === 'workflow' ? kind : a.kind }, local)
    if (name.endsWith('_get')) {
      const r = this.lookup(a.id, a.revision)
      if (r.kind !== kind || (!local && this.lookup(a.id).conflict)) throw Error('条目不可用')
      if (a.part === 'history') {
        return this.db
          .prepare('SELECT data FROM versions WHERE id=? ORDER BY rev DESC LIMIT ? OFFSET ?')
          .all(a.id, Math.min(a.limit ?? 40, 100), a.offset ?? 0)
          .map((v) => info(JSON.parse(String(v.data))))
      }
      const base = {
        ...info(r),
        references: [...this.rows.values()]
          .filter((v) => this.enabled('skill')&&v.memoryIds?.includes(r.id))
          .map((v) => ({ id: v.id, title: v.title })),
        missing: (r.memoryIds ?? []).filter((id: string) => this.rows.get(id)?.status !== 'active'),
      }
      if (a.part === 'summary') return base
      const sections = r.body.split(/(?=^#{1,6} )/m) as string[]
      const body = !local&&kind==='workflow'&&a.part==='guide'&&!a.section?skillDoc(r):a.section
        ? (sections.find(
            (s) =>
              s
                .split('\n')[0]
                .replace(/^#+\s*/, '')
                .trim() === a.section,
          ) ?? '')
        : r.body
      const offset = a.offset ?? 0,
        limit = a.limit ?? (local ? 1500000 : 4000)
      return {
        ...base,
        ...(r.kind==='workflow'&&local?{header:r.header}:{}),
        definition: a.part === 'guide' ? undefined : r.definition,
        sections: sections
          .map((s) => s.split('\n')[0])
          .filter((s) => s.startsWith('#'))
          .slice(0, 100),
        body: a.part === 'definition' ? undefined : body.slice(offset, offset + limit),
        next: offset + limit < body.length ? offset + limit : undefined,
      }
    }
    const prior = (id: string) => {
      const old = this.lookup(id)
      if (old.kind !== kind || old.revision !== (a.revisions?.[id] ?? a.expectedRevision) || old.conflict)
        throw Error('版本冲突，请刷新后再试')
      return old
    }
    if (name.endsWith('_save')) {
      const old = a.id ? prior(a.id) : null
      const { expectedRevision, guide, draft, note, markdown, ...attrs } = a
      if(kind==='workflow'&&markdown!==undefined){
        const parsed=parseSkill(markdown)
        if(old&&skillName(old)!==parsed.skillName)throw Error('技能名不能更改，请另存新技能')
        if([...this.rows.values()].some(r=>r.kind==='workflow'&&r.id!==old?.id&&skillName(r)===parsed.skillName)
          ||(!old&&existsSync(join(this.skills,parsed.skillName,'SKILL.md'))))throw Error('技能名已存在，请使用原 id 和 expectedRevision 更新')
        attrs.skillName=parsed.skillName
        attrs.header=parsed.header
        attrs.when=parsed.when
        attrs.title=a.title||old?.title||parsed.skillName
        attrs.body=parsed.guide
      }
      const body = kind === 'memory' ? a.body : (attrs.body ?? guide ?? old?.body ?? '')
      const title =
        a.title ||
        old?.title ||
        a.definition?.metadata?.name ||
        body
          .split('\n')[0]
          .replace(/^#+\s*/, '')
          .slice(0, 100) ||
        '未命名'
      if (typeof title !== 'string' || title.length > 160) throw Error('标题过长')
      if (!local && (a.type ?? old?.type) === 'preference') attrs.verified = false
      if (!local && old?.type === 'preference' && old.verified) throw Error('用户已确认的偏好请另存草稿')
      const row = this.version(
        {
          type: 'note',
          ...old,
          ...attrs,
          title,
          id: old?.id ?? randomUUID(),
          kind,
          body,
          source: a.source ?? (local ? '用户' : 'AI'),
          status: draft ? 'draft' : draft === false ? 'active' : (old?.status ?? 'active'),
        },
        note ?? '保存',
      )
      if(kind==='workflow'&&row.header&&parseSkill(skillDoc(row)).when!==row.when)throw Error('请在 SKILL.md 的 description 修改适用条件')
      safe(row)
      const similar = this.find({ kind, query: title, scope: attrs.scope, limit: 3 }, false).items.filter(
        (r:Row) => r.id !== row.id,
      )
      this.commit([row])
      return { id: row.id, revision: row.revision, hash: row.hash, similar }
    }
    if (!name.endsWith('_manage')) throw Error('未知操作')
    const ids: string[] = a.ids ?? (a.id ? [a.id] : [])
    if (!ids.length || new Set(ids).size !== ids.length) throw Error('请选择条目')
    const rows = ids.map((id) => {
      const old = prior(id),
        r = { ...old }
      if (!local && old.type === 'preference' && old.verified) throw Error('请用户管理已确认偏好')
      switch (a.action) {
        case 'move':
          r.category = a.category ?? '未分类'
          break
        case 'tag':
          r.tags = a.tags ?? []
          break
        case 'favorite':
          r.favorite = a.favorite ?? !r.favorite
          break
        case 'trash':
          r.status = 'trash'
          break
        case 'restore':
        case 'publish':
          r.status = 'active'
          break
        case 'archive':
          r.status = 'archived'
          break
        case 'stale':
          r.stale = !r.stale
          break
        case 'rollback':
          if (!a.revision) throw Error('请指定历史版本')
          Object.assign(r, this.lookup(id, a.revision))
          break
        default:
          throw Error('未知操作')
      }
      safe(r)
      return this.version(r, a.action)
    })
    this.commit(rows)
    return rows.map((r) => ({ id: r.id, revision: r.revision }))
  }
}
