import { z } from 'zod'
const text = z.string().trim().min(1)
const id = z.string().uuid()
const rev = z.number().int().positive()
const kind = z.enum(['memory', 'workflow'])
const data = z.record(z.string(), z.unknown())
const page = { offset: z.number().int().min(0).default(0), limit: z.number().int().positive().max(60000).optional() }
const search = {
  ...page,
  query: z.string().max(512).optional(),
  tab: rev.optional(),
  category: text.max(120).optional(),
  tags: z.array(text.max(60)).max(30).optional(),
  kind: kind.optional(),
  scope: text.max(256).describe('仅填网站域名或 global。适用场景文字写到 when，勿写入 scope。').optional(),
  status: z.enum(['active', 'archived', 'trash', 'all', 'draft']).default('active'),
}
const get = {
  ...page,
  id,
  revision: rev.optional(),
  section: text.max(256).optional(),
  part: z.enum(['summary', 'guide', 'definition', 'history', 'full']).default('full'),
}
const meta = {
  id: id.optional(),
  expectedRevision: rev.optional(),
  title: text.max(160).optional(),
  category: text.max(120).optional(),
  aliases: z.array(text.max(60)).max(30).optional(),
  tags: search.tags,
  scope: search.scope,
  when: z.string().max(512).optional(),
  avoid: z.string().max(512).optional(),
  note: z.string().max(300).optional(),
  favorite: z.boolean().optional(),
  type: z.enum(['note', 'tip', 'pitfall', 'preference', 'experience', 'procedure']).optional(),
  draft: z.boolean().optional(),
  verified: z.boolean().optional(),
  source: z.string().max(180).optional(),
}
const manage = {
  action: z.enum(['move', 'tag', 'favorite', 'archive', 'trash', 'restore', 'rollback', 'stale', 'publish']),
  id: id.optional(),
  ids: z.array(id).min(1).max(100).optional(),
  category: meta.category,
  tags: meta.tags,
  favorite: meta.favorite,
  revision: rev.optional(),
  expectedRevision: rev.optional(),
  revisions: z.record(z.string(), rev).optional(),
}
const start = {
  tab: rev,
  id: id.optional(),
  revision: rev.optional(),
  definition: data.optional(),
  inputs: data.optional(),
}
const runId = { runId: id, compact: z.boolean().optional() }
export function learningTools<T>(tool: (description: string, shape: z.ZodRawShape) => T) {
  return {
    memory: tool('长期记忆。find 按 query 或 tab 查偏好、事实和踩坑记录，get 按 id 读详情，save 写 body，manage 整理。仅存笔记，不执行操作。例 {op:"find",args:{query:"偏好"}}。', {
      op:z.enum(['find','get','save','manage']).default('find'),args:data.default({}),schema:z.boolean().optional(),
    }),
    skill: tool('可复用工作流。建议按需新增、更新或调用技能。find 搜索，get 按 id 读取 SKILL.md，save 传 markdown（含 name 和 description 的 YAML 头及 Markdown 步骤），manage 整理。附加 definition 可交给 fast_response。', {
      op:z.enum(['find','get','save','manage']).default('find'),args:data.default({}),schema:z.boolean().optional(),
    }),
    fast_response: tool('限时或动态目标直接调用。本地监听与执行，空参数看方案。prepare 生成，help 查模板，validate/run 传 tab 和 definition 或 id，status/result/cancel 传 runId。例 {op:"status",args:{runId:"…"}}。', {
      op:z.enum(['prepare','help','validate','run','status','result','cancel']).default('prepare'),args:data.default({}),schema:z.boolean().optional(),
    }),
    workflow_fast_response: tool('快速响应入口。限时、重复、目标消失或第一次来不及时立即调用。空参数看本地方案，传 region 和 color 生成工作流，只生成不点击。', {
      region: z.object({
        x:z.number().nonnegative(), y:z.number().nonnegative(),
        width:z.number().positive(), height:z.number().positive(),
        unit:z.enum(['px','percent']).default('px')
      }).strict().refine(r=> {
        const max=r.unit==='percent'?100:100000
        return r.width>=0.001 && r.height>=0.001 && r.x+r.width<=max && r.y+r.height<=max
      }).optional(),
      color:z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      tolerance:z.number().int().min(0).max(100).default(16),
      threshold:z.number().min(0.000001).max(1).default(0.01),
      action:z.enum(['observe','click']).default('observe'),
    }),
    memory_find: tool(
      '任务前先查经验与流程。按关键词、分类、标签或当前普通 tab 匹配，默认返回 3 条简卡。纯记忆可独立使用。',
      search,
    ),
    memory_get: tool('按 id 读取 Markdown，section 按标题读取。part=history 查看版本。', get),
    memory_save: tool('验证有效或复现踩坑后主动记忆，写明条件、做法与证据。只需 body。不得记录密码、令牌或隐私材料。修改须 id 和 expectedRevision。', {
      ...meta,
      body: text.max(250000),
    }),
    memory_manage: tool('整理记忆，指定 id 与 expectedRevision，批量用 ids 和 revisions。', manage),
    workflow_help: tool('查询本地工作流语法、订阅类型和内置模板。template 传 builtin-1 至 builtin-5 取可编辑定义。', {
      template: z.string().optional(),
    }),
    workflow_find: tool('查询可执行工作流与适用条件。', search),
    workflow_get: tool('查看流程指南、定义、历史版本或单独章节。', get),
    workflow_save: tool('将可复用步骤保存为工作流版本。guide 是适用指南，memoryIds 可引用纯记忆。', {
      ...meta,
      definition: data.nullable().optional(),
      markdown:z.string().max(280000).optional(),
      guide: z.string().max(250000).optional(),
      memoryIds: z.array(id).max(50).optional(),
    }),
    workflow_manage: tool('分类、收藏、归档、回收或回滚工作流。', manage),
    workflow_validate: tool(
      '只预检，不执行。valid=true 后用 workflow_run 执行。definition={schemaVersion:1,steps:[{op:"return",fields:[]}]}。传 mode=locate 只读试定位。',
      { ...start, mode: z.enum(['static', 'locate']).default('static') },
    ),
    workflow_run: tool('快速响应：本地执行已校验的 id 或临时 definition，先监听再操作。返回 runId；依靠 workflow_status 查询。', {
      ...start,
      compact: z.boolean().optional(),
      requestId: text.max(120).optional(),
    }),
    workflow_status: tool('传 runId，不带 tab。用 waitMs=1000 等待完成，afterSeq 取增量。不要高频空轮询。', {
      ...runId,
      afterSeq: z.number().int().min(0).optional(),
      waitMs: z.number().int().min(0).max(10000).optional(),
    }),
    workflow_result: tool('传 runId，不带 tab。默认只取摘要。artifact=sheet 看证据拼图，frame 按 index 取帧，media 取临时片段。', {
      ...runId,
      ...page,
      fields: z.array(text).max(50).optional(),
      eventId: rev.optional(),
      artifact: z.enum(['sheet', 'frame', 'media', 'trace']).optional(),
      index: rev.optional(),
    }),
    workflow_cancel: tool('立即取消本次工作流并释放输入。', runId),
  }
}
