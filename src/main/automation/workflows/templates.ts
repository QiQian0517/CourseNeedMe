const view = { x: 0, y: 0, width: 100, height: 100, unit: 'percent' }
const preview = { id: 'preview', region: view, preMs: 500, warmup: true, width: 480, fps: 12 }
const freeze = { op: 'freeze', buffer: 'preview', postMs: 300, as: 'evidence' }
const waitFor = (id: string) => ({ op: 'wait', watch: id, timeoutMs: 10000, as: 'hit' })
const end = { op: 'return', fields: ['hit', 'evidence'] }
export const templates = [
  {
    title: '捕获短暂提示',
    when: '操作后出现短暂提示时，提前启动，并等到 armed 后再操作。',
    definition: {
      buffers: [preview],
      watch: [
        {
          id: 'notice',
          target: { selector: '[role=status], [role=alert]' },
          source: 'dom.mutation',
          once: true,
          onMatch: [freeze],
        },
      ],
      steps: [waitFor('notice'), end],
    },
  },
  {
    title: '等待局部稳定并提取',
    when: '替换目标区域。页面停止变化后截取一张证据图。',
    definition: {
      watch: [
        {
          id: 'still',
          source: 'change',
          region: view,
          baseline: 'previous',
          below: true,
          threshold: 0.01,
          stableMs: 300,
        },
      ],
      steps: [waitFor('still'), { op: 'capture', region: view, as: 'evidence' }, end],
    },
  },
  {
    title: '工具失败时保留前后证据',
    when: '需要观察其他工具失败前后的页面时，先启动本流程。',
    definition: {
      buffers: [preview],
      watch: [{ id: 'failure', source: 'tool', phase: 'failure', once: true, onMatch: [freeze] }],
      steps: [waitFor('failure'), end],
    },
  },
  {
    title: '颜色命中停止移动',
    when: '先调整搜索区域、颜色与移动点。小步移动，发现目标时不再发出下一步。',
    definition: {
      buffers: [preview],
      watch: [
        {
          id: 'color',
          source: 'color',
          buffer: 'preview',
          color: '#18B45B',
          threshold: 0.08,
          once: true,
          onMatch: [freeze, { op: 'set', key: 'found', value: true }],
        },
      ],
      steps: [
        {
          op: 'forEach',
          items: [25, 35, 45, 55, 65, 75],
          body: [
            { op: 'if', test: { truthy: { ref: 'found' } }, then: [{ op: 'break' }] },
            { op: 'call', tool: 'mouse_move', args: { x: { ref: 'item' }, y: 50, unit: 'percent', durationMs: 70 } },
            { op: 'sleep', ms: 80 },
          ],
        },
        { op: 'return', fields: ['found', 'evidence'] },
      ],
    },
  },
  {
    title: '表格加载后提取',
    when: '等待表格至少出现两行后，提取第一个表格。',
    definition: {
      watch: [
        { id: 'rows', source: 'dom.mutation', initial: true, target: { selector: 'table' }, condition: { minRows: 2 } },
      ],
      steps: [
        waitFor('rows'),
        { op: 'call', tool: 'page_tables', args: {}, as: 'tables' },
        {
          op: 'extract',
          source: 'tables.rows',
          filter: { eq: [{ ref: 'item.table' }, 0] },
          column: 'cells.0',
          as: 'firstColumn',
        },
        { op: 'return', fields: ['firstColumn'] },
      ],
    },
  },
].map((t, i) => ({
  ...t,
  id: 'builtin-' + (i + 1),
  definition: { schemaVersion: 1, metadata: { name: t.title }, ...t.definition },
}))
