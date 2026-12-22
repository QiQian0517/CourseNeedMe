// Render calls are evidence about batches only. Never expose shaders, textures, text or uniform payloads.
export function spatialDraw(ctx: any, method: string, args: any[], programs: Map<any, any>, geometry = false) {
  const { width, height } = ctx.canvas
  const round = (v: number) => Math.round(v * 1000) / 1000
  if (!width || !height) return null
  if (method === 'fillRect' || method === 'strokeRect') {
    if (args.length < 4 || !args.slice(0, 4).every(Number.isFinite)) return null
    const [x, y, w, h] = args,
      t = ctx.getTransform()
    const corners = [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ].map(([u, v]) => [
      round((100 * (t.a * u + t.c * v + t.e)) / width),
      round((100 * (t.b * u + t.d * v + t.f)) / height),
    ])
    return { method, corners, unit: 'percent' }
  }
  const stateOnly = method === 'uniformMatrix4fv'
  if ((!stateOnly && !method.startsWith('draw')) || !ctx.getParameter || ctx.isContextLost()) return null
  const program = ctx.getParameter(ctx.CURRENT_PROGRAM)
  if (!program) return null
  if (!programs.has(program)) {
    const locations = new Map<string, any>()
    const n = Math.min(128, ctx.getProgramParameter(program, ctx.ACTIVE_UNIFORMS))
    for (let i = 0; i < n; i++) {
      const attr = ctx.getActiveUniform(program, i)
      if (!attr || attr.type !== ctx.FLOAT_MAT4 || attr.size !== 1) continue
      const name = attr.name
        .replace(/_/g, '')
        .toLowerCase()
        .replace(/^u(?=model|view|projection|world|mvp)/, '')
        .replace(/matrix$/, '')
      if (
        ![
          'projection',
          'modelview',
          'modelviewprojection',
          'worldviewprojection',
          'mvp',
          'viewprojection',
          'view',
          'world',
          'model',
        ].includes(name)
      )
        continue
      const loc = ctx.getUniformLocation(program, attr.name)
      if (loc !== null) locations.set(name, loc)
    }
    programs.set(program, { locations, id: programs.size + 1 })
  }
  const { locations, id } = programs.get(program)
  const read = (...names: string[]) => {
    for (const name of names) if (locations.has(name)) return ctx.getUniform(program, locations.get(name))
  }
  const mul = (mat: number[], v: number[]) =>
    [0, 1, 2, 3].map((i) => mat[i] * v[0] + mat[i + 4] * v[1] + mat[i + 8] * v[2] + mat[i + 12] * v[3])
  const viewport = Array.from(ctx.getParameter(ctx.VIEWPORT)) as number[]
  const direct = read('mvp', 'modelviewprojection', 'worldviewprojection')
  const model = read('model', 'world'),
    mv = read('modelview'),
    projection = read('projection'),
    view = read('view'),
    vp = read('viewprojection')
  const origin = [0, 0, 0, 1]
  const world = model ? mul(model, origin) : null
  const eye = mv ? mul(mv, origin) : world && view ? mul(view, world) : null
  const clip = direct
    ? mul(direct, origin)
    : projection && eye
      ? mul(projection, eye)
      : vp && world
        ? mul(vp, world)
        : null
  const screen = ctx.getParameter(ctx.FRAMEBUFFER_BINDING) === null
  const instanced = method.endsWith('Instanced')
  const entry: any = stateOnly
    ? { method, program: id, screen, viewport, confidence: 'intermediate_state' }
    : {
        method,
        program: id,
        mode: args[0],
        count: args[method.startsWith('drawArrays') ? 2 : 1],
        instances: instanced ? args.at(-1) : 1,
        screen,
        viewport,
      }
  if (!instanced && world && world.every(Number.isFinite) && world[3] === 1)
    entry.modelOrigin = world.slice(0, 3).map(round)
  if (!instanced && clip && clip.every(Number.isFinite) && clip[3] > 0) {
    const [x, y, z] = clip.map((v) => v / clip[3])
    if (!screen) entry.offscreenNdc = [round(x), round(y), round(z)]
    else
      entry[stateOnly ? 'tentativeOriginPercent' : 'originPercent'] = [
        round(((viewport[0] + ((1 + x) * viewport[2]) / 2) * 100) / width),
        round(100 - ((viewport[1] + ((1 + y) * viewport[3]) / 2) * 100) / height),
      ]
    entry.inClipVolume = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= 1
  }
  // Optional, bounded readback for conventional float position streams. Never return raw buffers.
  if (
    geometry &&
    screen &&
    !stateOnly &&
    !instanced &&
    ctx.getBufferSubData &&
    entry.count > 0 &&
    entry.count <= 16384 &&
    (direct || (projection && mv) || (model && (vp || (projection && view)))) &&
    !ctx.getParameter(ctx.TRANSFORM_FEEDBACK_ACTIVE)
  ) {
    const bounds = () => {
      const attr = ['position', 'aPosition', 'a_position', 'inPosition']
        .map((k) => ctx.getAttribLocation(program, k))
        .find((i) => i >= 0)
      if (attr === undefined) return
      const get = (key: number) => ctx.getVertexAttrib(attr, key)
      if (
        !get(ctx.VERTEX_ATTRIB_ARRAY_ENABLED) ||
        get(ctx.VERTEX_ATTRIB_ARRAY_TYPE) !== ctx.FLOAT ||
        get(ctx.VERTEX_ATTRIB_ARRAY_SIZE) !== 3 ||
        get(ctx.VERTEX_ATTRIB_ARRAY_DIVISOR)
      )
        return
      const buffer = get(ctx.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING)
      const stride = get(ctx.VERTEX_ATTRIB_ARRAY_STRIDE) || 12
      const offset = ctx.getVertexAttribOffset(attr, ctx.VERTEX_ATTRIB_ARRAY_POINTER)
      if (!buffer || stride % 4 || offset % 4) return
      let lo = Infinity,
        hi = -1
      let indices: Uint32Array | Uint16Array | Uint8Array | undefined
      if (method === 'drawElements') {
        const Index =
          args[2] === ctx.UNSIGNED_INT
            ? Uint32Array
            : args[2] === ctx.UNSIGNED_SHORT
              ? Uint16Array
              : args[2] === ctx.UNSIGNED_BYTE
                ? Uint8Array
                : null
        if (
          !Index ||
          !ctx.getParameter(ctx.ELEMENT_ARRAY_BUFFER_BINDING) ||
          args[3] < 0 ||
          args[3] + entry.count * Index.BYTES_PER_ELEMENT >
            ctx.getBufferParameter(ctx.ELEMENT_ARRAY_BUFFER, ctx.BUFFER_SIZE)
        )
          return
        indices = new Index(entry.count)
        ctx.getBufferSubData(ctx.ELEMENT_ARRAY_BUFFER, args[3], indices)
        for (const i of indices) {
          lo = Math.min(lo, i)
          hi = Math.max(hi, i)
        }
      } else {
        lo = args[1]
        hi = lo + entry.count - 1
      }
      const start = offset + stride * lo,
        bytes = (hi - lo) * stride + 12
      if (start < 0 || bytes < 12 || bytes > 262144) return
      const data = new Float32Array(bytes / 4),
        saved = ctx.getParameter(ctx.ARRAY_BUFFER_BINDING)
      try {
        ctx.bindBuffer(ctx.ARRAY_BUFFER, buffer)
        if (start + bytes > ctx.getBufferParameter(ctx.ARRAY_BUFFER, ctx.BUFFER_SIZE)) return
        ctx.getBufferSubData(ctx.ARRAY_BUFFER, start, data)
      } finally {
        ctx.bindBuffer(ctx.ARRAY_BUFFER, saved)
      }
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity
      const unique = indices ? new Set(indices) : null
      for (const i of unique ?? Array.from({ length: entry.count }, (_, j) => lo + j)) {
        const j = ((i - lo) * stride) / 4,
          p = [data[j], data[j + 1], data[j + 2], 1]
        const v = direct
          ? mul(direct, p)
          : projection && mv
            ? mul(projection, mul(mv, p))
            : vp
              ? mul(vp, mul(model, p))
              : mul(projection, mul(view, mul(model, p)))
        if (!v.every(Number.isFinite) || v[3] <= 0 || Math.abs(v[2]) > v[3]) return
        const x = (100 * (viewport[0] + ((1 + v[0] / v[3]) * viewport[2]) / 2)) / width
        const y = 100 - (100 * (viewport[1] + ((1 + v[1] / v[3]) * viewport[3]) / 2)) / height
        minX = Math.min(minX, x)
        minY = Math.min(minY, y)
        maxX = Math.max(maxX, x)
        maxY = Math.max(maxY, y)
      }
      if (maxX <= 0 || maxY <= 0 || minX >= 100 || minY >= 100) return
      const x = Math.max(0, minX),
        y = Math.max(0, minY)
      return {
        region: [x, y, Math.min(100, maxX) - x, Math.min(100, maxY) - y].map(round),
        vertices: unique?.size ?? entry.count,
        source: 'projected_vertices',
      }
    }
    entry.geometry = bounds()
  }
  return entry
}
