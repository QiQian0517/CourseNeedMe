<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { extensionSettings, toast, errorMessage } from '../../store'
import SideHeader from './SideHeader.vue'
const emit = defineEmits(['back'])
type Item = Record<string, any>
const request = (name: string, a: Item = {}) =>
  window.api.invoke('learning.request', name, JSON.parse(JSON.stringify(a)))
const modes = ['全部', '纯记忆', '工作流', '运行记录']
const mode = ref(0),
  query = ref(''),
  status = ref('all'),
  category = ref(''),
  rows = ref<Item[]>([]),
  runs = ref<Item[]>([])
const current = ref<Item>(),
  versions = ref<Item[]>([]),
  definition = ref(''),
  tags = ref(''),
  original = ref(''),
  preview = ref(false)
const templates = ref<Item[]>([]),
  validation = ref<Item>(),
  previousJson = ref(''),
  selected = ref<string[]>([]),
  bulkCategory = ref(''),
  bulkTags = ref('')
const allNotes = ref<Item[]>([])
const autoLearn = ref(true),
  permanent = ref(''),
  generation = ref(-1)
const file = ref<HTMLInputElement>(),
  active = ref<Item>(),
  busy = ref(false),
  issue = ref('')
const filtered = computed(() =>
  rows.value.filter(
    (r) =>
      (mode.value === 0 || r.kind === (mode.value === 1 ? 'memory' : 'workflow')) &&
      (!category.value || r.category === category.value),
  ),
)
const categories = computed(() => Array.from(new Set(rows.value.map((r) => r.category))).sort())
let serial = 0,
  timer: ReturnType<typeof setInterval>
async function refresh() {
  const token = ++serial
  try {
    const list: Item[] = []
    for (;;) {
      const r = await request('memory_find', {
        query: query.value,
        status: status.value,
        offset: list.length,
        limit: 100,
      })
      if (token !== serial) return
      list.push(...r.items)
      if (!r.items.length || list.length >= r.total) break
    }
    rows.value = list
    if (mode.value === 3) runs.value = await request('runs')
  } catch (e) {
    issue.value = errorMessage(e)
  }
}
watch([query, status, mode], () => {
  selected.value = []
  refresh()
})
async function applyBatch(action: string) {
  try {
    const revisions = Object.fromEntries(rows.value.map((r) => [r.id, r.revision]))
    for (const kind of ['memory', 'workflow']) {
      const ids = rows.value.filter((r) => r.kind === kind && selected.value.includes(r.id)).map((r) => r.id)
      if (ids.length)
        await request(kind + '_manage', {
          action,
          ids,
          revisions,
          ...(action === 'move'
            ? { category: bulkCategory.value }
            : {
                tags: bulkTags.value
                  .split(/[,，]/)
                  .map((t) => t.trim())
                  .filter(Boolean),
              }),
        })
    }
    selected.value = []
    await refresh()
  } catch (e) {
    issue.value = errorMessage(e)
  }
}
async function useTemplate(id: string) {
  const t = await request('workflow_help', { template: id })
  create('workflow')
  edit({ ...current.value, title: t.title, when: t.when, definition: t.definition })
}
async function checkPlan() {
  try {
    validation.value = await request('validate', { definition: JSON.parse(definition.value) })
    issue.value = ''
  } catch (e) {
    issue.value = errorMessage(e)
    validation.value = undefined
  }
}
async function loadNotes() {
  const items: Item[] = []
  for (;;) {
    const r = await request('memory_find', { kind: 'memory', status: 'active', offset: items.length, limit: 100 })
    items.push(...r.items)
    if (items.length >= r.total || !r.items.length) break
  }
  allNotes.value = items
}
onMounted(() => {
  request('workflow_help').then((v) => (templates.value = v.templates))
  refresh()
  timer = setInterval(async () => {
    try {
      const latest = await request('active')
      active.value = latest.active
      autoLearn.value = latest.autoLearn
      if (latest.generation !== generation.value && !current.value) {
        generation.value = latest.generation
        await refresh()
      }
    } catch {
      active.value = undefined
    }
  }, 1200)
})
onUnmounted(() => clearInterval(timer))
function edit(r: Item) {
  if (r.kind === 'workflow') {
    void loadNotes()
    r.memoryIds ??= []
  }
  validation.value = undefined
  current.value = r
  definition.value = JSON.stringify(
    r.definition ?? { schemaVersion: 1, steps: [{ op: 'return', fields: [] }] },
    null,
    2,
  )
  tags.value = (r.tags ?? []).join(', ')
  issue.value = ''
  preview.value = false
}
function backToList(){
  current.value=undefined
  issue.value=''
  void refresh()
}
function create(kind: string) {
  versions.value = []
  original.value = ''
  previousJson.value = ''
  edit({ kind, title: '', body: '', category: category.value || '未分类', type: 'note' })
}
async function open(r: Item) {
  try {
    const data = await request(r.kind + '_get', { id: r.id })
    versions.value = []
    for (let offset = 0; offset < data.revision; offset += 100) {
      const history = await request(r.kind + '_get', { id: r.id, part: 'history', limit: 100, offset })
      versions.value.push(...history)
      if (history.length < 100) break
    }
    previousJson.value = JSON.stringify(data.definition ?? {}, null, 2)
    original.value = data.body
    edit(data)
  } catch (e) {
    issue.value = errorMessage(e)
  }
}
async function loadRevision(revision: number) {
  const old = current.value!
  const data = await request(old.kind + '_get', { id: old.id, revision })
  edit({ ...data, revision: old.revision, note: '恢复版本 ' + revision })
  preview.value = true
}
function payload() {
  const r = current.value!
  return {
    id: r.id,
    expectedRevision: r.revision,
    title: r.title?.trim() || undefined,
    category: r.category || undefined,
    tags: tags.value
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean),
    scope: r.scope || undefined,
    when: r.when,
    avoid: r.avoid,
    favorite: !!r.favorite,
    type: r.type,
    verified: !!r.verified,
    note: r.note,
    ...(r.kind === 'memory'
      ? { body: r.body }
      : { guide: r.body, definition: JSON.parse(definition.value), memoryIds: r.memoryIds }),
  }
}
async function save(draft: boolean) {
  busy.value = true
  try {
    await request(current.value!.kind + '_save', { ...payload(), draft })
    toast('success', '已保存到本机')
    current.value = undefined
    issue.value = ''
    await refresh()
  } catch (e) {
    issue.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
async function purge(r: Item) {
  try {
    await request('purge', { id: r.id, revision: r.revision })
    permanent.value = ''
    await refresh()
  } catch (e) {
    issue.value = errorMessage(e)
  }
}
async function manage(r: Item, action: string) {
  try {
    await request(r.kind + '_manage', { id: r.id, action, expectedRevision: r.revision })
    await refresh()
  } catch (e) {
    issue.value = errorMessage(e)
  }
}
function download() {
  try {
    const r = current.value!,
      a = document.createElement('a')
    const markdown = r.kind === 'memory'
    a.href = URL.createObjectURL(
      new Blob([markdown ? r.body : JSON.stringify({ schemaVersion: 1, kind: r.kind, data: payload() }, null, 2)], {
        type: 'text/plain',
      }),
    )
    a.download = (r.title || '无标题') + (markdown ? '.md' : '.json')
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  } catch (e) {
    issue.value = errorMessage(e)
  }
}
async function importFile() {
  const f = file.value?.files?.[0]
  if (!f) return
  try {
    if (f.size > 1000000) throw Error('文件太大')
    const body = await f.text()
    if (f.name.endsWith('.md')) {
      create('memory')
      edit({ ...current.value, body, title: f.name.slice(0, -3) })
    } else {
      const item = JSON.parse(body)
      if (item.schemaVersion !== 1 || item.kind !== 'workflow' || !item.data?.definition)
        throw Error('不支持的工作流文件')
      create('workflow')
      edit({ ...item.data, id: undefined, revision: undefined, kind: 'workflow', body: item.data.guide || '' })
    }
  } catch (e) {
    issue.value = errorMessage(e)
  }
  file.value!.value = ''
}
</script>
<template>
  <section class="learn scroll-y">
    <SideHeader title="快速响应与记忆" subtitle="本地执行工作流 · 跨重启保留经验">
      <button v-if="extensionSettings === 'learning'" @click="emit('back')">返回拓展</button>
      <button v-else @click="refresh">刷新</button>
    </SideHeader>
    <div class="content">
      <div v-if="active" class="card">
        <b>{{ active.state }} · {{ active.step }}</b> {{ active.hits }} 次命中
        <button @click="request('cancel', { runId: active.runId })">停止</button>
      </div>
      <p v-if="issue" role="alert">{{ issue }}</p>
      <template v-if="!current">
        <label v-if="extensionSettings === 'learning'"
          ><input type="checkbox" v-model="autoLearn" @change="request('autoLearn', { enabled: autoLearn })" />允许 AI
          新建和更新本地记忆与工作流</label
        >
        <nav>
          <button v-for="(m, i) in modes" :key="m" :class="{ selected: mode === i }" @click="mode = i">{{ m }}</button>
        </nav>
        <template v-if="mode !== 3">
          <div class="row">
            <input v-model="query" type="search" placeholder="搜索标题、标签和正文" aria-label="搜索记忆与工作流" />
          </div>
          <div class="row">
            <select v-model="category">
              <option value="">全部分类</option>
              <option v-for="c in categories" :key="c">{{ c }}</option>
            </select>
            <select v-model="status">
              <option value="all">所有状态</option>
              <option value="active">可用</option>
              <option value="draft">草稿</option>
              <option value="archived">归档</option>
              <option value="trash">回收站</option>
            </select>
          </div>
          <div class="row">
            <button class="primary" @click="create('memory')">＋ 记忆</button
            ><button @click="create('workflow')">＋ 工作流</button> <button @click="file?.click()">导入</button
            ><input ref="file" type="file" hidden accept=".md,.json" @change="importFile" />
          </div>
          <details v-if="templates.length && mode !== 1">
            <summary>从内置模板创建</summary>
            <button v-for="t in templates" :key="t.id" :title="t.when" @click="useTemplate(t.id)">{{ t.title }}</button>
          </details>
          <div v-if="selected.length" class="card">
            <small>已选 {{ selected.length }} 条</small>
            <div class="row">
              <input v-model="bulkCategory" placeholder="例如 课程/表格" /><button
                :disabled="!bulkCategory.trim()"
                @click="applyBatch('move')"
              >
                批量移动
              </button>
            </div>
            <div class="row">
              <input v-model="bulkTags" placeholder="新标签，逗号分隔" /><button @click="applyBatch('tag')">
                替换标签
              </button>
            </div>
          </div>
          <small>{{ filtered.length }} 条 · 重启后保留</small>
          <article v-for="r in filtered" :key="r.id" class="card">
            <input type="checkbox" v-model="selected" :value="r.id" :aria-label="'选择 ' + r.title" />
            <small
              >{{ r.kind === 'memory' ? '纯记忆' : '工作流' }} · {{ r.category }} · v{{ r.revision }}
              {{ ({ trash: '回收站', archived: '归档', draft: '草稿' } as Item)[r.status] }}
              {{ r.stale ? '待复核' : '' }}</small
            >
            <button class="title" @click="open(r)">{{ r.title }}</button>
            <p v-if="r.when || r.summary !== r.title">{{ r.when || r.summary }}</p>
            <small v-if="r.tags?.length">{{ r.tags.join(' · ') }}</small>
            <div class="row">
              <button @click="manage(r, 'favorite')">{{ r.favorite ? '★ 收藏' : '☆' }}</button>
              <button @click="open(r)">详情与版本</button
              ><button @click="manage(r, 'stale')">{{ r.stale ? '已复核' : '标记过期' }}</button>
              <button v-if="r.status === 'active'" @click="manage(r, 'archive')">归档</button>
              <button v-else @click="manage(r, 'restore')">恢复</button>
              <button v-if="r.status !== 'trash'" @click="manage(r, 'trash')">移入回收站</button>
              <button v-else-if="permanent !== r.id" @click="permanent = r.id">永久删除</button>
              <template v-else
                ><button @click="permanent = ''">取消</button
                ><button class="danger" @click="purge(r)">确认删除所有版本</button></template
              >
            </div>
          </article>
          <p v-if="!filtered.length">暂无匹配条目。可先记下一条技巧，无需编写工作流。</p>
        </template>
        <template v-else
          ><p v-if="!runs.length">暂无运行记录</p>
          <details v-for="r in runs" :key="r.runId" class="card">
            <summary>{{ r.title }} · {{ r.state }} · {{ r.ms }} ms</summary>
            <pre>{{ JSON.stringify(r, null, 2) }}</pre>
          </details></template
        >
      </template>
      <template v-else>
        <div class="row">
          <button
            @click="backToList"
          >
            ‹ 列表</button
          ><b>{{ current.kind === 'memory' ? '纯记忆' : '工作流' }}</b
          ><button @click="download">导出</button>
        </div>
        <label>标题<input v-model="current.title" placeholder="可从正文生成" /></label>
        <div class="row">
          <label>分类<input v-model="current.category" /></label
          ><label>标签<input v-model="tags" placeholder="逗号分隔" /></label>
        </div>
        <label>范围<input v-model="current.scope" placeholder="站点域名或项目，留空为全局" /></label>
        <label v-if="current.kind === 'memory'"
          >类型<select v-model="current.type">
            <option
              v-for="(v, k) in {
                note: '笔记',
                tip: '技巧',
                pitfall: '踩坑',
                preference: '偏好',
                experience: '经验',
                procedure: '做法',
              }"
              :key="k"
              :value="k"
            >
              {{ v }}
            </option>
          </select></label
        >
        <label>何时使用<input v-model="current.when" /></label
        ><label>不适用条件<input v-model="current.avoid" /></label>
        <label
          >{{ current.kind === 'memory' ? '记忆正文' : '调用指南' }} · Markdown<textarea
            v-model="current.body"
            rows="8"
          ></textarea>
        </label>
        <button @click="preview = !preview">{{ preview ? '收起' : '预览与比较' }}</button>
        <div v-if="preview" class="card">
          <strong>当前编辑</strong>
          <div
            v-for="(line, i) in current.body.split('\n')"
            :key="i"
            :class="{ changed: original.split('\n')[Number(i)] !== line }"
          >
            <b v-if="line.startsWith('#')">{{ line.replace(/^#+ /, '') }}</b
            ><span v-else>{{ line || '　' }}</span>
          </div>
          <strong>保存前</strong>
          <pre>{{ original }}</pre>
          <template v-if="current.kind === 'workflow'"
            ><strong>保存前的流程</strong>
            <pre>{{ previousJson }}</pre>
          </template>
        </div>
        <label v-if="current.kind === 'workflow'"
          >工作流定义 · JSON<textarea v-model="definition" rows="12" spellcheck="false"></textarea>
        </label>
        <template v-if="current.kind === 'workflow'">
          <details>
            <summary>引用纯记忆 · {{ current.memoryIds?.length || 0 }}</summary>
            <label v-for="n in allNotes" :key="n.id"
              ><input type="checkbox" v-model="current.memoryIds" :value="n.id" />{{ n.title }}</label
            >
          </details>
          <button @click="checkPlan">只读预检 · 不执行</button>
          <div v-if="validation" class="card">
            {{ validation.count }} 个步骤 · {{ validation.writes ? '会操作网页' : '只读' }} ·
            {{ validation.timeoutMs / 1000 }} 秒上限
            <p>
              工具 {{ validation.required.join('、') || '无' }} · 缓存上限
              {{ Math.ceil(validation.bufferBytes / 1048576) }} MiB
            </p>
            <p v-if="validation.missing.length">缺少拓展 {{ validation.missing.join('、') }}</p>
          </div>
        </template>
        <small v-if="current.source">来源 {{ current.source }} · v{{ current.revision }}</small>
        <label>修订说明<input v-model="current.note" /></label>
        <label><input v-model="current.verified" type="checkbox" /> 已核实</label>
        <p v-if="issue" role="alert">{{ issue }}</p>
        <div class="row">
          <button class="primary" :disabled="busy" @click="save(false)">保存</button
          ><button :disabled="busy" @click="save(true)">存草稿</button>
        </div>
        <p v-if="current.missing?.length">引用的记忆部分已失效</p>
        <p v-if="current.references?.length">被引用于 {{ current.references.map((r: Item) => r.title).join('、') }}</p>
        <details v-if="versions.length" class="card">
          <summary>历史版本 · 选择后可比较并另存</summary>
          <button v-for="v in versions" :key="v.revision" @click="loadRevision(v.revision)">
            v{{ v.revision }} · {{ new Date(v.updated).toLocaleString() }} · {{ v.note }}
          </button>
        </details>
      </template>
    </div>
  </section>
</template>
<style scoped>
.learn {
  flex: 1;
  min-height: 0;
  font-size: 13px;
  overflow: auto;
}
.content {
  padding: 14px;
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(0, 1fr);
}
.row,
nav {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}
button,
select,
input:not([hidden]),
textarea {
  border: 1px solid var(--border);
  border-radius: 7px;
  color: inherit;
  background: var(--panel-bg);
  padding: 7px;
  font: inherit;
  min-width: 0;
  max-width: 100%;
}
button {
  cursor: pointer;
}
button:hover,
.selected {
  background: var(--accent-soft);
  color: var(--accent);
}
.changed {
  background: var(--accent-soft);
  color: var(--accent);
}
details > button {
  display: block;
  width: 100%;
  text-align: left;
  margin-top: 5px;
}
summary {
  cursor: pointer;
}
.card {
  background: var(--panel-bg);
}
button.danger {
  color: #bd4335;
}
.card .row {
  margin-top: 8px;
}
.card .row button {
  font-size: 12px;
  padding: 5px 7px;
}
button.primary {
  background: var(--accent);
  color: white;
}
label,
.row > input,
.row > select {
  flex: 1;
  min-width: 90px;
}
label {
  display: grid;
  gap: 6px;
}
label:has([type='checkbox']) {
  display: flex;
}
textarea {
  resize: vertical;
  line-height: 1.6;
  width: 100%;
}
.card {
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow-wrap: anywhere;
}
.title {
  display: block;
  font-size: 15px;
  font-weight: 600;
  padding: 6px 0;
  border: none;
  text-align: left;
}
small,
p {
  color: var(--text-2);
  line-height: 1.6;
}
p {
  margin: 4px 0 9px;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
p[role='alert'] {
  color: #d96044;
}
</style>
