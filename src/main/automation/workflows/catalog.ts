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
  scope: text.max(256).optional(),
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
    memory_find: tool(
      '任务前先查经验与流程。按关键词、分类、标签或当前普通 tab 匹配，默认返回 3 条简卡。纯记忆可独立使用。',
      search,
    ),
    memory_get: tool('按 id 读取 Markdown，section 按标题读取。part=history 查看版本。', get),
    memory_save: tool('单独保存可复用经验，只需 body。不得记录密码、令牌或隐私材料。修改须 id 和 expectedRevision。', {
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
      definition: data,
      guide: z.string().max(250000).optional(),
      memoryIds: z.array(id).max(50).optional(),
    }),
    workflow_manage: tool('分类、收藏、归档、回收或回滚工作流。', manage),
    workflow_validate: tool(
      '预检工作流。definition={schemaVersion:1,steps:[{op:"return",fields:[]}]}。传 mode=locate 只读试定位。',
      { ...start, mode: z.enum(['static', 'locate']).default('static') },
    ),
    workflow_run: tool('运行已保存的 id 或临时 definition，先监听再操作。返回 runId；依靠 workflow_status 查询。', {
      ...start,
      compact: z.boolean().optional(),
      requestId: text.max(120).optional(),
    }),
    workflow_status: tool('获取运行状态与增量事件。等待不占用操作队列。', {
      ...runId,
      afterSeq: z.number().int().min(0).optional(),
      waitMs: z.number().int().min(0).max(10000).default(0),
    }),
    workflow_result: tool('默认只取摘要。artifact=sheet 看证据拼图，frame 按 index 取帧，media 取临时片段。', {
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
