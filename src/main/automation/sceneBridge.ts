import type { spatialMath } from './spatialMath'

// Serialized into the page. Fixed operations only. No Electron APIs or host secrets.
export async function sceneBridge(
  op: string,
  a: any,
  meta: any,
  m: ReturnType<typeof spatialMath>,
  pixels: typeof import('./spatialPixels').spatialPixels,
  draw: typeof import('./spatialDraw').spatialDraw,
  discover: typeof import('./spatialStructure').structurePort,
) {
  const w = globalThis as any
  const fail = (code: string): never => {
    throw Error(code)
  }
  if (location.origin !== meta.origin || performance.timeOrigin !== meta.epoch) fail('STALE_SCENE')
  const roots: (Document | ShadowRoot)[] = [document]
  for (const root of roots)
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot)
  const surfaces = roots.flatMap((r) => Array.from(r.querySelectorAll('canvas,svg')))
  const canvas = surfaces[meta.index] as HTMLCanvasElement
  if (!canvas) fail('STALE_SCENE')
  const rect = canvas.getBoundingClientRect(),
    aspect = rect.width / rect.height || 1
  if (op === 'canvas_trace') {
    if (canvas.tagName.toLowerCase() !== 'canvas') fail('UNSUPPORTED')
    const counts: Record<string, number> = {}
    // A second overlapping prototype wrapper could restore the wrong descriptor.
    const traceKey = Symbol.for('courseNeedMe.activeSpatialTrace')
    if (w[traceKey]) fail('CONFLICT')
    const restore: Array<() => void> = []
    const programs = new Map<any, any>(),
      batches = new Map<string, any>()
    const states = new Map<string, any>()
    let stateSamples = 0
    let sampled = 0,
      skipped = 0
    const deadline = performance.now() + a.durationMs
    const hooks = [
      [
        'CanvasRenderingContext2D',
        'fill',
        'stroke',
        'drawImage',
        'fillRect',
        'fillText',
        'strokeRect',
        'putImageData',
      ],
      ['WebGLRenderingContext', 'drawArrays', 'drawElements', 'useProgram', 'uniformMatrix4fv', 'clear'],
      [
        'WebGL2RenderingContext',
        'drawArrays',
        'drawElements',
        'drawArraysInstanced',
        'drawElementsInstanced',
        'useProgram',
        'uniformMatrix4fv',
        'clear',
      ],
      ['GPUCanvasContext', 'getCurrentTexture'],
    ]
    w[traceKey] = true
    try {
      for (const [kind, ...methods] of hooks) {
        const proto = w[kind]?.prototype
        if (!proto) continue
        for (const method of methods) {
          const descriptor = Object.getOwnPropertyDescriptor(proto, method)
          if (!descriptor?.writable || typeof descriptor.value !== 'function') continue
          const key = kind + '.' + method
          const wrapper = function (this: any, ...args: any[]) {
            const result = Reflect.apply(descriptor.value, this, args)
            if (this.canvas === canvas && performance.now() <= deadline) {
              counts[key] = (counts[key] ?? 0) + 1
              if ((a.details || a.geometry) && method !== 'useProgram' && method !== 'clear') {
                const stateOnly = method === 'uniformMatrix4fv'
                const output = stateOnly ? states : batches
                if ((stateOnly ? stateSamples >= 32 : sampled >= 64) || output.size >= a.limit) skipped++
                else
                  try {
                    if (stateOnly) stateSamples++
                    else sampled++
                    const entry = draw(this, method, args, programs, a.geometry && !stateOnly && sampled <= 8)
                    if (entry && (!a.screenOnly || entry.screen !== false)) {
                      const k = JSON.stringify(entry)
                      if (output.has(k)) output.get(k).calls++
                      else output.set(k, { ...entry, calls: 1 })
                    } else skipped++
                  } catch {
                    skipped++
                  }
              }
            }
            return result
          }
          Object.defineProperty(proto, method, { ...descriptor, value: wrapper })
          restore.push(() => {
            if (proto[method] === wrapper) Object.defineProperty(proto, method, descriptor)
          })
        }
      }
      await new Promise((done) => setTimeout(done, a.durationMs))
      return {
        counts,
        observed: Object.keys(counts).length > 0,
        coverage: batches.size ? 'render_batches_only' : states.size ? 'intermediate_state_only' : 'counts_only',
        ...(a.details || a.geometry
          ? {
              batches: [...batches.values()],
              states: batches.size ? [] : [...states.values()],
              skipped,
              identity: 'unknown',
            }
          : {}),
        durationMs: a.durationMs,
      }
    } finally {
      delete w[traceKey]
      for (const undo of restore.reverse()) undo()
    }
  }
  const uuid = () => Array.from(crypto.getRandomValues(new Uint32Array(3)), (v) => v.toString(36)).join('')
  const registry = (w.__cnmSpatialV1 ??= new WeakMap())
  // Discover scene owners by exact canvas identity. No guessing from script filenames.
  const owner = w.courseNeedMeScenes?.get?.(canvas) ?? w.courseNeedMeScene
  let port = owner?.canvas === canvas && owner.apiVersion === 1 ? owner : null
  const af = canvas.closest('a-scene') as any
  const fiber = (canvas as any).__r3f?.root?.getState?.()
  const exposed = [
    owner,
    fiber && { ...fiber, renderer: fiber.gl },
    af && { scene: af.object3D, camera: af.camera, renderer: af.renderer, THREE: w.THREE },
    { scene: w.scene, camera: w.camera, renderer: w.renderer, controls: w.controls, THREE: w.THREE },
  ].find((t) => t?.scene?.isScene && t.camera?.isCamera && t.renderer?.domElement === canvas)
  const three = !port && exposed
  const B = w.BABYLON
  const scenes = B?.EngineStore?.Instances?.flatMap((e: any) => e.scenes ?? []) ?? []
  const babylon =
    !port &&
    !three &&
    [owner?.scene, w.scene, B?.EngineStore?.LastCreatedScene, ...scenes].find(
      (x) => x?.activeCamera && x.getEngine?.().getRenderingCanvas?.() === canvas,
    )
  const svg = canvas.tagName.toLowerCase() === 'svg'
  const scientific = !port && !three && !babylon && !svg ? await discover(canvas, owner).catch(() => null) : null
  if (scientific) port = scientific
  if (!canvas.isConnected) fail('STALE_SCENE')
  const adapter =
    scientific?.engine ?? (port ? 'scene-v1' : three ? 'three' : babylon ? 'babylon' : svg ? 'svg' : 'visual')
  const root = scientific?.nativeRoot ?? port ?? three?.scene ?? (babylon || canvas)
  if (!svg) {
    const watched = (w.__cnmSpatialContextWatches ??= new WeakSet())
    if (!watched.has(canvas)) {
      const invalidate = (event: Event) => {
        registry.delete(event.currentTarget)
      }
      canvas.addEventListener('webglcontextlost', invalidate)
      canvas.addEventListener('webglcontextrestored', invalidate)
      watched.add(canvas)
    }
    if (three?.renderer?.getContext?.()?.isContextLost?.()) fail('STALE_SCENE')
  }
  let state = registry.get(canvas)
  if (
    !state ||
    state.root !== root ||
    state.session !== meta.session ||
    scientific?.structures?.length !== state.structures?.length ||
    scientific?.structures?.some((s: any, i: number) => s !== state.structures[i])
  ) {
    state = {
      root,
      structures: scientific?.structures,
      session: meta.session,
      id: uuid(),
      refs: new WeakMap(),
      undo: new Map(),
      selection: new Set(),
    }
    registry.set(canvas, state)
  }
  const ref = (o: any) => {
    if ((typeof o === 'string' && o.length <= 100) || typeof o === 'number') return 'key:' + o
    if (!o || typeof o !== 'object') fail('INVALID_ARGUMENT')
    if (!state.refs.has(o)) state.refs.set(o, uuid())
    return state.refs.get(o) as string
  }
  const sceneId = state.id
  if (op !== 'canvas_inspect' && a.sceneId !== sceneId) fail('STALE_SCENE')
  const driver = port || three || null
  const canSelect = !!(driver?.select && driver?.getSelection)
  const unit = String(port?.unit ?? (svg ? 'css_px' : 'scene')).slice(0, 32)
  const caps = {
    rayCheck: !!(three?.THREE?.Raycaster || (babylon && B?.Ray)),
    pixelCheck: !!(three?.THREE?.WebGLRenderTarget && three.renderer?.isWebGLRenderer),
    query: adapter !== 'visual',
    writeCamera: !!(port?.setCamera || three || babylon?.activeCamera?.setTarget),
    camera: !!(port?.camera || three || babylon?.activeCamera?.getTarget),
    directSelect: canSelect && (!port?.objectAt || !!port.indexOf),
    viewerMeasure: !!port?.measure,
    display: !!(three || babylon),
    picking:
      three?.THREE?.Raycaster || (babylon && B?.Ray) ? 'mesh' : adapter === 'visual' ? 'unknown' : 'estimated',
  }
  if (adapter === 'visual' && op !== 'canvas_inspect' && op !== 'scene_inspect') fail('UNSUPPORTED')
  if (adapter === 'visual') return { adapter, sceneId, capabilities: caps, coverage: 'visual_only' }
  if (!canvas.isConnected) fail('STALE_SCENE')
  const nearby = op === 'scene_neighbors'
  const paged = ['scene_neighbors', 'scene_query', 'scene_tree', 'scene_export'].includes(op)
  const indexed = port && typeof port.objectAt === 'function' && typeof port.version === 'function'
  const version = indexed ? String(port.version()) : null
  if (indexed && version !== state.version) {
    state.version = version
    state.generation = (state.generation ?? 0) + 1
    state.cache = undefined
  }
  const rowPrefix = 'r' + state.generation + ':'
  const ranges: any[] = []
  let size = 0
  const range = (length: number, at: (i: number) => any, prefix: string, signature: any) => {
    if (!Number.isSafeInteger(length) || length < 0 || length + size > 10000000) fail('BUDGET_EXCEEDED')
    ranges.push({ start: size, length, at, prefix, signature })
    size += length
  }
  const rows: any[] = [],
    refs = new Map<string, any>()
  const push = (r: any, obj: any) => {
    if (refs.has(r.id)) fail('AMBIGUOUS_TARGET')
    if (rows.length >= 120000) fail('BUDGET_EXCEEDED')
    rows.push(r)
    refs.set(r.id, obj)
  }
  if (port) {
    if (indexed) {
      range(
        port.count,
        (i: number) => {
          const obj = port.objectAt(i)
          if (!obj || obj.position?.length !== 3 || !obj.position.every(Number.isFinite)) fail('STALE_SCENE')
          return {
            id: rowPrefix + i,
            label: String(obj.label ?? '').slice(0, 180),
            kind: String(obj.kind ?? 'object').slice(0, 50),
            parent: obj.parent == null ? null : rowPrefix + obj.parent,
            position: obj.position,
            visible: obj.visible ?? null,
            radius: obj.radius ?? 0.01,
            properties: obj.properties ?? {},
            anchor: obj.anchor ?? 'origin',
          }
        },
        rowPrefix,
        version,
      )
    } else
      for (const obj of port.objects()) {
        if (!Array.isArray(obj.position) || obj.position.length !== 3 || !obj.position.every(Number.isFinite))
          continue
        push(
          {
            id: ref(obj.key ?? obj),
            label: String(obj.label ?? '').slice(0, 180),
            kind: String(obj.kind ?? 'object').slice(0, 50),
            parent: obj.parent ? ref(obj.parent) : null,
            visible: obj.visible ?? null,
            position: obj.position,
            radius: Math.max(0.0001, Number(obj.radius) || 0.01),
            anchor: obj.anchor ?? 'origin',
            properties: obj.properties ?? {},
          },
          obj,
        )
      }
  } else if (babylon) {
    for (const obj of babylon.meshes) {
      obj.computeWorldMatrix(true)
      const sphere = obj.getBoundingInfo().boundingSphere
      push(
        {
          id: ref(obj),
          label: obj.name,
          kind: 'mesh',
          parent: obj.parent ? ref(obj.parent) : null,
          visible: obj.isEnabled() && obj.isVisible,
          position: sphere.centerWorld.asArray(),
          radius: sphere.radiusWorld,
          anchor: 'bounding_center',
        },
        obj,
      )
    }
  } else if (three) {
    const t = three.THREE ?? w.THREE
    three.scene.updateMatrixWorld(true)
    three.scene.traverse((obj: any) => {
      if (!obj.isMesh && !obj.isGroup) return
      const count = obj.isInstancedMesh ? obj.count : 1
      if (obj.isInstancedMesh && !t?.Matrix4) return
      const geo = obj.geometry
      if (geo && !geo.boundingSphere) geo.computeBoundingSphere()
      const at = (i: number) => {
        const id = ref(obj) + (obj.isInstancedMesh ? '.' + i : '')
        const mat = obj.matrixWorld.clone()
        if (obj.isInstancedMesh) {
          const im = new t.Matrix4()
          obj.getMatrixAt(i, im)
          mat.multiply(im)
        }
        const sphere = geo?.boundingSphere?.clone().applyMatrix4(mat)
        let visible = true
        for (let p = obj; p; p = p.parent) if (!p.visible) visible = false
        return {
          id,
          label: String(obj.name || obj.type).slice(0, 100),
          kind: obj.isMesh ? 'mesh' : 'group',
          parent: obj.parent?.isGroup ? ref(obj.parent) : null,
          instance: obj.isInstancedMesh ? i : undefined,
          visible,
          position: sphere?.center.toArray() ?? mat.elements.slice(12, 15),
          radius: sphere?.radius ?? 0,
          anchor: sphere ? 'bounding_center' : 'origin',
        }
      }
      if (obj.isInstancedMesh && count > 10000) {
        range(count, at, ref(obj) + '.', () => [
          obj.matrixWorld.elements,
          obj.instanceMatrix.version,
          obj.name,
          at(0).visible,
          geo?.attributes.position?.version,
          geo?.boundingSphere,
          obj.parent?.uuid,
        ])
        ranges[ranges.length - 1].native = obj
      } else for (let i = 0; i < count; i++) push(at(i), obj)
    })
  } else {
    for (const el of canvas.querySelectorAll('path,rect,circle,ellipse,line,polygon,polyline,text,g')) {
      const r = el.getBoundingClientRect()
      push(
        {
          id: ref(el),
          kind: el.tagName,
          label: (el.getAttribute('aria-label') || el.id || el.textContent || '').slice(0, 100),
          parent: el.parentElement === canvas ? null : ref(el.parentElement),
          position: [r.x + r.width / 2 - rect.x, r.y + r.height / 2 - rect.y, 0],
          radius: Math.hypot(r.width, r.height) / 2,
          visible: !!(r.width && r.height),
          anchor: 'screen_center',
        },
        el,
      )
    }
  }
  function camera() {
    if (port) return port.camera?.() ?? null
    if (babylon) {
      const cam = babylon.activeCamera
      if (!cam.getTarget) return null
      const height = cam.orthoTop - cam.orthoBottom
      return {
        position: cam.position.asArray(),
        target: cam.getTarget().asArray(),
        up: cam.upVector.asArray(),
        verticalFovDeg: (cam.fov * 180) / Math.PI,
        projection: cam.mode === 1 ? 'orthographic' : 'perspective',
        viewHeight: cam.mode === 1 ? height : undefined,
        leftHanded: !babylon.useRightHandedSystem,
      }
    }
    if (!three) return null
    const c = three.camera
    const target =
      three.controls?.target?.toArray() ??
      c.position.clone().add(c.getWorldDirection(c.position.clone())).toArray()
    return {
      position: c.position.toArray(),
      target,
      up: c.up.toArray(),
      verticalFovDeg: c.fov ?? 45,
      zoom: c.zoom,
      projection: c.isOrthographicCamera ? 'orthographic' : 'perspective',
      viewHeight: c.isOrthographicCamera ? (c.top - c.bottom) / c.zoom : undefined,
    }
  }
  const hash = (v: string) => {
    let h = 2166136261
    for (let i = 0; i < v.length; i++) h = Math.imul(h ^ v.charCodeAt(i), 16777619)
    return (h >>> 0).toString(36)
  }
  const revision = () =>
    hash(
      JSON.stringify(
        [
          sceneId,
          ranges.map((r) => [r.prefix, r.length, typeof r.signature === 'function' ? r.signature() : r.signature]),
          rows.map((r) => {
            const mat = three && refs.get(r.id)?.material
            return [
              r.id,
              r.label,
              r.kind,
              r.parent,
              r.properties,
              r.position,
              r.radius,
              r.visible,
              mat
                ? [
                    mat.uuid,
                    mat.transparent,
                    mat.opacity,
                    mat.alphaTest,
                    mat.visible,
                    mat.depthWrite,
                    mat.alphaMap?.version,
                    mat.map?.version,
                  ]
                : null,
            ]
          }),
          camera(),
          rect.width,
          rect.height,
          rect.x,
          rect.y,
        ],
        (_, v) => (typeof v === 'number' ? Math.round(v * 1e5) : v),
      ),
    )
  const rev = revision()
  const info = {
    adapter,
    sceneId,
    revision: rev,
    capabilities: caps,
    unit,
    count: rows.length + size,
    indexed: !!ranges.length,
    delegatedQuery: indexed && typeof port.queryPage === 'function',
    coverage: 'loaded_subset',
  }
  if (op === 'canvas_inspect' || op === 'scene_inspect') return info
  if (meta.write && (!a.expectedRevision || a.expectedRevision !== rev)) fail('STALE_SCENE')
  if (a.expectedRevision && a.expectedRevision !== rev) fail('STALE_SCENE')
  const resolve = (id: string) => {
    const group = ranges.find((g) => id.startsWith(g.prefix))
    if (!group) return
    const i = Number(id.slice(group.prefix.length))
    if (!Number.isInteger(i) || i < 0 || i >= group.length || id !== group.prefix + i) fail('STALE_SCENE')
    const row = group.at(i)
    if (indexed) refs.set(id, port.objectAt(i))
    else if (group.native) refs.set(id, group.native)
    return row
  }
  if (
    ranges.length &&
    !paged &&
    ![
      'scene_geometry',
      'scene_get',
      'scene_project',
      'scene_measure',
      'scene_compute',
      'scene_select',
      'camera_get',
    ].includes(op)
  )
    fail('BUDGET_EXCEEDED')
  const matches = (r: any) =>
    ['kind', 'parent', 'visible'].every((k) => a[k] === undefined || a[k] === r[k]) &&
    Object.entries(a.where ?? {}).every(([k, v]) => r.properties?.[k] === v) &&
    (!a.query || r.label.toLowerCase().includes(a.query.toLowerCase())) &&
    (!a.bounds || r.position.every((v: number, i: number) => v >= a.bounds.min[i] && v <= a.bounds.max[i]))
  const compact = (r: any) => {
    const fields = a.fields ?? (op === 'scene_export' ? null : ['label', 'kind', 'distance'])
    return fields ? Object.fromEntries(['id', ...fields].map((k) => [k, r[k]])) : r
  }
  if (paged) {
    if (a.bounds?.min.some((v: number, i: number) => v > a.bounds.max[i])) fail('INVALID_ARGUMENT')
    const center = nearby ? (refs.has(a.id) ? rows.find((r) => r.id === a.id) : resolve(a.id))?.position : null
    if (nearby && !center) fail('STALE_SCENE')
    const signature = JSON.stringify([
      rev,
      a.id,
      a.radius,
      a.kind,
      a.parent,
      a.visible,
      a.where,
      a.query,
      a.bounds,
    ])
    const filtered = nearby || !!(a.kind || a.parent || a.visible !== undefined || a.where || a.query || a.bounds)
    const at = (i: number) => {
      if (i < rows.length) return rows[i]
      i -= rows.length
      let lo = 0,
        hi = ranges.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        const g = ranges[mid]
        if (g.start + g.length <= i) lo = mid + 1
        else hi = mid
      }
      return ranges[lo].at(i - ranges[lo].start)
    }
    if (a.groupBy) {
      // Bounded cardinality, with an exact remainder for omitted groups.
      const counts = new Map<string | boolean | null, number>()
      const started = performance.now()
      let total = 0
      for (let i = 0; i < info.count; i++) {
        const row = at(i)
        if (matches(row) && (!nearby || (row.id !== a.id && m.distance(center, row.position) <= a.radius))) {
          total++
          const key = row[a.groupBy] ?? null
          if (counts.has(key) || counts.size < 2048) counts.set(key, (counts.get(key) ?? 0) + 1)
        }
        if (i % 16384 === 16383) {
          if (performance.now() - started > 5500) fail('BUDGET_EXCEEDED')
          await new Promise((done) => setTimeout(done, 0))
        }
      }
      if (
        !canvas.isConnected ||
        (indexed && String(port.version()) !== version) ||
        (three && size && revision() !== rev)
      )
        fail('STALE_SCENE')
      const groups = [...counts]
        .sort((x, y) => y[1] - x[1])
        .slice(0, a.limit)
        .map(([key, count]) => ({ key, count }))
      return { revision: rev, total, groups, other: total - groups.reduce((sum, g) => sum + g.count, 0) }
    }
    if (!nearby && info.delegatedQuery && filtered) {
      // Adapters can send the filter into their own Worker or spatial index.
      const { query, kind, parent, visible, where, bounds, offset, limit, countOnly } = a
      const result = await port.queryPage({
        query,
        kind,
        parent,
        visible,
        where,
        bounds,
        offset,
        limit,
        countOnly,
        version,
      })
      if (!canvas.isConnected || String(port.version()) !== version) fail('STALE_SCENE')
      const total = result?.total,
        ids = result?.indices
      if (
        !Number.isSafeInteger(total) ||
        total < 0 ||
        total > info.count ||
        !Array.isArray(ids) ||
        ids.length !== (countOnly ? 0 : Math.max(0, Math.min(limit, total - offset))) ||
        new Set(ids).size !== ids.length
      )
        fail('INVALID_ARGUMENT')
      const items = ids.map((i: number) => {
        if (!Number.isSafeInteger(i) || i < 0 || i >= info.count) fail('INVALID_ARGUMENT')
        const row = at(i)
        if (!matches(row)) fail('STALE_SCENE')
        return compact(row)
      })
      return {
        revision: rev,
        total,
        items,
        next: !countOnly && offset + items.length < total ? offset + items.length : null,
      }
    }
    let indices: Uint32Array | undefined
    if (filtered) {
      if (state.cache?.signature === signature) indices = state.cache.indices
      else {
        const buf = new Uint32Array(info.count)
        const distances = new Map<number, number>()
        let n = 0
        const started = performance.now()
        for (let i = 0; i < info.count; i++) {
          const row = at(i)
          if (matches(row) && (!nearby || row.id !== a.id)) {
            const d = nearby ? m.distance(center, row.position) : 0
            if (!nearby || d <= a.radius) {
              if (nearby && !a.countOnly) {
                if (n >= 100000) fail('BUDGET_EXCEEDED')
                distances.set(i, d)
              }
              buf[n++] = i
            }
          }
          if (i % 16384 === 16383) {
            if (performance.now() - started > 5500) fail('BUDGET_EXCEEDED')
            await new Promise((done) => setTimeout(done, 0))
            if (!canvas.isConnected || (indexed && String(port.version()) !== version)) fail('STALE_SCENE')
          }
        }
        if (three && size && revision() !== rev) fail('STALE_SCENE')
        indices = buf.subarray(0, n)
        if (nearby && !a.countOnly) indices.sort((x, y) => distances.get(x)! - distances.get(y)!)
        if (size && (!nearby || !a.countOnly)) state.cache = { signature, indices }
      }
    }
    const total = indices?.length ?? info.count
    const items = []
    if (!a.countOnly)
      for (let i = a.offset; i < Math.min(total, a.offset + a.limit); i++) {
        const row = at(indices?.[i] ?? i)
        items.push(compact(nearby ? { ...row, distance: m.distance(center, row.position) } : row))
      }
    return {
      revision: rev,
      total,
      items,
      next: !a.countOnly && a.offset + items.length < total ? a.offset + items.length : null,
    }
  }
  const byId = new Map(rows.map((r) => [r.id, r]))
  const get = (id: string) => byId.get(id) ?? resolve(id) ?? fail('STALE_SCENE')
  const chosen: any[] = (a.ids ?? []).map(get)
  const points = chosen.map((r) => r.position)
  const balls = rows.filter((r) => r.radius > 0)
  if (op === 'scene_geometry' && a.vertices) {
    if (chosen.length !== 1) fail('INVALID_ARGUMENT')
    const row = chosen[0],
      obj = refs.get(row.id)
    let total = 0,
      vertex: (i: number) => number[]
    if (three && obj?.isMesh && !obj.isSkinnedMesh && !obj.morphTargetInfluences) {
      const T = three.THREE ?? w.THREE,
        attr = obj.geometry.attributes.position
      const matrix = obj.matrixWorld.clone()
      if (row.instance !== undefined) {
        const instance = new T.Matrix4()
        obj.getMatrixAt(row.instance, instance)
        matrix.multiply(instance)
      }
      total = attr.count
      const point = obj.position.clone()
      vertex = (i) => point.fromBufferAttribute(attr, i).applyMatrix4(matrix).toArray()
    } else if (babylon && B?.Vector3 && obj?.getVerticesData && !obj.skeleton && !obj.morphTargetManager) {
      const data = obj.getVerticesData('position')
      if (!data) fail('UNSUPPORTED')
      total = data.length / 3
      vertex = (i) =>
        B.Vector3.TransformCoordinates(B.Vector3.FromArray(data, i * 3), obj.getWorldMatrix()).asArray()
    } else return fail('UNSUPPORTED')
    const vertices = []
    for (let i = a.offset; i < Math.min(total, a.offset + a.limit); i++) {
      const point = vertex(i)
      if (!point.every(Number.isFinite)) fail('INVALID_ARGUMENT')
      vertices.push(point.map((x) => Number(x.toFixed(a.precision))))
    }
    return {
      revision: rev,
      unit,
      total,
      vertices,
      next: a.offset + vertices.length < total ? a.offset + vertices.length : null,
    }
  }
  if (op === 'scene_get' || op === 'scene_geometry') return { ...info, items: chosen }
  if (op === 'scene_compute') {
    if (a.operation === 'inputs') return { points, items: chosen, unit }
    const center = m.scale(points.reduce(m.add, [0, 0, 0]), 1 / points.length)
    if (a.operation === 'normal' && points.length !== 3) fail('INVALID_ARGUMENT')
    const axis = (fn: (...xs: number[]) => number) => [0, 1, 2].map((i) => fn(...points.map((p) => p[i])))
    return {
      unit,
      value:
        a.operation === 'normal'
          ? m.norm(m.cross(m.sub(points[1], points[0]), m.sub(points[2], points[0])))
          : a.operation === 'bounds'
            ? { min: axis(Math.min), max: axis(Math.max) }
            : a.operation === 'distances'
              ? points.map((p) => m.distance(points[0], p))
              : center,
    }
  }
  if (op === 'scene_measure') {
    const [x, y, z] = points
    const value = z
      ? (Math.acos(Math.max(-1, Math.min(1, m.dot(m.norm(m.sub(x, y)), m.norm(m.sub(z, y)))))) * 180) / Math.PI
      : m.distance(x, y)
    if (a.source === 'local')
      return { value, unit: z ? 'deg' : unit, source: 'local', anchors: chosen.map((r) => r.anchor) }
    if (!port?.measure) fail('UNSUPPORTED')
    const native = await port.measure(chosen.map((r) => refs.get(r.id)))
    return {
      source: 'viewer',
      verified: Number.isFinite(native?.value),
      value: native?.value ?? null,
      unit: native?.unit ?? unit,
      localValue: value,
      measurementId: native?.id,
      viewerLabel: native?.label,
      restoreId:
        typeof native?.undo === 'function' ? save({ after: revision(), restore: native.undo }) : undefined,
    }
  }
  if (op === 'scene_select') {
    if (!chosen.length && a.operation !== 'clear') fail('INVALID_ARGUMENT')
    if (!caps.directSelect) {
      if (a.mode !== 'auto' || a.operation !== 'replace') fail('DIRECT_UNAVAILABLE')
      const cam = camera()
      if (!cam) fail('DIRECT_UNAVAILABLE')
      return {
        path: 'projection_only',
        applied: false,
        verified: false,
        reason: 'DIRECT_UNAVAILABLE',
        unit: 'percent',
        candidates: chosen.map((r) => ({ id: r.id, ...m.project(cam, r.position, aspect) })),
      }
    }
    const before = camera()
    if (chosen.some((r) => r.instance !== undefined)) fail('UNSUPPORTED')
    const revert = await driver.select(
      chosen.map((r) => refs.get(r.id)),
      a.operation,
    )
    const selected: string[] = driver
      .getSelection()
      .map((o: any) => (indexed ? rowPrefix + port.indexOf(o) : ref(o.key ?? o)))
    const verified =
      a.operation === 'clear'
        ? selected.length === 0
        : chosen.every((r) => selected.includes(r.id) === (a.operation !== 'remove')) &&
          (a.operation !== 'replace' || selected.length === chosen.length)
    return {
      restoreId: typeof revert === 'function' ? save({ after: revision(), restore: revert }) : undefined,
      path: 'direct',
      selected: selected.slice(0, 500),
      count: selected.length,
      verified,
      cameraChanged: JSON.stringify(camera()) !== JSON.stringify(before),
      revision: revision(),
    }
  }
  const c = camera()
  if (!c) throw Error('UNSUPPORTED')
  if (op === 'camera_get') return { ...info, camera: c }
  if (op === 'scene_project')
    return {
      unit: 'percent',
      items: chosen.map((r) => ({ id: r.id, ...m.project(c, r.position, aspect), verified: false })),
    }
  // Report mesh intersections separately from estimated visible area. A hit is
  // geometry evidence only: it says nothing about fragment discard or HTML overlays.
  const cast = (origin: number[], direction: number[]) => {
    if (babylon && B?.Ray) {
      const ray = new B.Ray(B.Vector3.FromArray(origin), B.Vector3.FromArray(direction))
      const hits = babylon.multiPickWithRay(ray) ?? []
      return {
        method: 'geometry',
        hits: hits
          .map((h: any) => ({ id: ref(h.pickedMesh), distance: h.distance, position: h.pickedPoint.asArray() }))
          .sort((x: any, y: any) => x.distance - y.distance)
          .slice(0, 64),
      }
    }
    if (three?.THREE?.Raycaster) {
      const t = three.THREE,
        ray = new t.Raycaster(new t.Vector3(...origin), new t.Vector3(...direction))
      const hits = ray.intersectObjects(three.scene.children, true).map((h: any) => ({
        id: ref(h.object) + (h.instanceId == null ? '' : '.' + h.instanceId),
        distance: h.distance,
        position: h.point.toArray(),
      }))
      return { method: 'geometry', hits: hits.filter((h: any) => byId.get(h.id)?.visible).slice(0, 64) }
    }
    return {
      method: 'bounding-spheres',
      verified: false,
      hits: balls
        .map((r) => ({ id: r.id, distance: m.intersection(origin, direction, r) }))
        .filter((r) => Number.isFinite(r.distance))
        .sort((x, y) => x.distance - y.distance)
        .slice(0, 64),
    }
  }
  const visibility = (pose: any, items: any[]) => {
    const estimated = m.visibility(pose, items, balls, aspect)
    if (caps.picking !== 'mesh' || items.length > 16 || rows.length > 5000) return estimated
    return estimated.map((item) => {
      if (!item.inFrustum || item.x === null || item.y === null) return item
      const { origin, direction } = m.ray(pose, item.x, item.y, aspect)
      const first = cast(origin, direction).hits[0]
      return { ...item, centerHit: first?.id ?? null, centerOccluded: first ? first.id !== item.id : null }
    })
  }
  const checkView = (pose?: any) => {
    if (a.method !== 'rays') return pixels(three, refs, chosen, pose)
    if (caps.picking !== 'mesh' || !chosen.length || chosen.length > 6 || rows.length > 500) return null
    const eye = pose ?? camera()!
    const { right, up } = m.axes(eye)
    const start = performance.now()
    let triangles = 0
    for (const row of rows) {
      if (row.kind !== 'mesh' || !row.visible) continue
      const o = refs.get(row.id)
      if (babylon) {
        if (
          o.hasThinInstances ||
          o.skeleton ||
          o.morphTargetManager ||
          !o.isPickable ||
          o.visibility !== 1 ||
          o.material?.needAlphaBlendingForMesh?.(o) ||
          o.material?.needAlphaTesting?.()
        )
          return null
        triangles += o.getTotalIndices() / 3
      } else {
        const mat = o.material
        if (
          !mat?.visible ||
          mat.transparent ||
          mat.wireframe ||
          mat.alphaTest ||
          mat.isShaderMaterial ||
          o.isSkinnedMesh ||
          o.morphTargetInfluences
        )
          return null
        triangles += (o.geometry.index ?? o.geometry.attributes.position).count / 3
      }
    }
    if (triangles * chosen.length > 150000) fail('BUDGET_EXCEEDED')
    return chosen.map((row) => {
      const blocked = new Map<string, number>()
      let samples = 0,
        visible = 0,
        clipped = 0
      const projection = m.project(eye, row.position, aspect)
      if (row.visible && row.radius > 0 && projection.inFrustum) {
        for (let y = -5; y <= 5; y++)
          for (let x = -5; x <= 5; x++) {
            if (performance.now() - start > 1200) fail('BUDGET_EXCEEDED')
            const offset = m.add(m.scale(right, (x * row.radius) / 5), m.scale(up, (y * row.radius) / 5))
            const p = m.project(eye, m.add(row.position, offset), aspect)
            if (p.x === null || p.y === null) continue
            const { origin, direction } = m.ray(eye, p.x, p.y, aspect)
            const hits = cast(origin, direction).hits
            const index = hits.findIndex((h: any) => h.id === row.id)
            if (index < 0) continue
            samples++
            if (!p.inFrustum) {
              clipped++
              continue
            }
            if (index === 0) visible++
            else blocked.set(hits[0].id, (blocked.get(hits[0].id) ?? 0) + 1)
          }
      }
      return {
        id: row.id,
        method: 'mesh_rays',
        coverage: 'geometry_only',
        samples,
        visible,
        clipped,
        visibleRatio: samples ? visible / samples : 0,
        verified: samples >= 9 && !clipped,
        blockers: [...blocked]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([id, hits]) => ({ id, hits })),
      }
    })
  }
  if (op === 'scene_visibility' && (a.method === 'pixels' || a.method === 'rays')) {
    const items = checkView()
    if (!items) fail('UNSUPPORTED')
    return { items }
  }
  if (op === 'scene_visibility') return { items: visibility(c, chosen) }
  if (op === 'scene_pick' || op === 'scene_raycast') {
    const x = a.unit === 'percent' ? a.x : (100 * a.x) / (a.unit === 'px' ? canvas.width : rect.width)
    const y = a.unit === 'percent' ? a.y : (100 * a.y) / (a.unit === 'px' ? canvas.height : rect.height)
    if (op === 'scene_pick' && (x < 0 || x > 100 || y < 0 || y > 100)) fail('INVALID_ARGUMENT')
    const { origin, direction } =
      op === 'scene_pick' ? m.ray(c, x, y, aspect) : { origin: a.origin, direction: m.norm(a.direction) }
    return cast(origin, direction)
  }
  function save(record: any) {
    if (state.undo.size >= 16) state.undo.delete(state.undo.keys().next().value)
    const id = uuid()
    state.undo.set(id, record)
    return id
  }
  const render = () => {
    if (babylon) babylon.render()
    if (three) {
      three.controls?.update()
      three.renderer.render(three.scene, three.camera)
    }
  }
  const undo = state.undo.get(a.restoreId)
  if (op === 'scene_restore' && (!undo || undo.after !== rev)) fail('CONFLICT')
  if (op === 'scene_restore' && undo?.restore) {
    await undo.restore()
    state.undo.delete(a.restoreId)
    return { restored: true, revision: revision() }
  }
  if (op === 'scene_display' || undo?.changes) {
    if (!(three || babylon) || chosen.some((r) => r.instance !== undefined || r.kind !== 'mesh'))
      fail('UNSUPPORTED')
    const visibleKey = babylon ? 'isVisible' : 'visible'
    if (undo) {
      if (undo.changes.some((x: any) => x.o.material !== x.applied || x.o[visibleKey] !== x.shown))
        fail('CONFLICT')
      for (const x of undo.changes) {
        if (x.applied !== x.material) x.applied.dispose()
        x.o[visibleKey] = x.visible
        x.o.material = x.material
      }
      state.undo.delete(a.restoreId)
      render()
      return { restored: true }
    }
    const affected = rows.filter(
      (r) => r.kind === 'mesh' && (a.action === 'isolate' ? !chosen.includes(r) : chosen.includes(r)),
    )
    if (
      affected.length > 3000 ||
      affected.some(
        (r) => r.instance !== undefined || Array.isArray(refs.get(r.id).material) || !refs.get(r.id).material,
      )
    )
      fail('UNSUPPORTED')
    const changes = affected.map((r) => {
      const o = refs.get(r.id),
        visible = o[visibleKey],
        material = o.material
      if (a.action === 'hide' || a.action === 'isolate') o[visibleKey] = false
      else {
        o.material = material.clone('cnm-highlight')
        if (a.action === 'opacity') {
          if (babylon) o.material.alpha = a.opacity
          else {
            o.material.transparent = true
            o.material.opacity = a.opacity
          }
        } else if (babylon) o.material.diffuseColor?.set(0.44, 0.36, 1)
        else o.material.color?.set(0x715cff)
      }
      r.visible = o[visibleKey]
      return { o, visible, material, applied: o.material, shown: o[visibleKey] }
    })
    render()
    const after = revision()
    return { restoreId: save({ changes, after }), revision: after, changed: changes.length }
  }
  const plan = ['camera_plan', 'camera_focus', 'camera_fit'].includes(op)
    ? m.plan(c, chosen, balls, aspect, a)
    : undefined
  let preview: any
  if (plan && (a.method === 'pixels' || a.method === 'rays')) {
    for (const pose of [plan.camera, ...plan.alternatives]) {
      const checks = checkView(pose)
      if (!checks) fail('UNSUPPORTED')
      preview = checks
      if (checks!.every((v) => v.verified && v.visibleRatio >= a.minVisible)) {
        plan.camera = pose
        plan.estimates = m.visibility(pose, chosen, balls, aspect)
        plan.meetsEstimate = plan.estimates.every((v) => v.visibleRatio >= a.minVisible)
        break
      }
    }
    if (!preview.every((v: any) => v.verified && v.visibleRatio >= a.minVisible))
      return {
        applied: false,
        reason: 'OCCLUDED',
        preview,
        suggestedCamera: plan.camera,
        estimates: plan.estimates,
        revision: rev,
      }
  }
  if (op === 'camera_plan' && plan) {
    const { alternatives, ...summary } = plan
    return { ...summary, preview, revision: rev }
  }
  const targets = a.verifyIds?.map(get) ?? chosen
  if (targets.length * balls.length * 9 > 12000000) fail('BUDGET_EXCEEDED')
  const next =
    undo?.camera ??
    plan?.camera ??
    (op === 'camera_orbit' ? m.orbit(c, a.yaw, a.pitch) : op === 'camera_set' ? a : null)
  if (!next) fail('UNSUPPORTED')
  if (a.verifyIds?.length) a.verifyIds.forEach(get)
  m.axes(next)
  if (port) {
    if (!port.setCamera) fail('UNSUPPORTED')
    await port.setCamera(next)
  } else if (babylon) {
    const cam = babylon.activeCamera
    if (cam.parent || !cam.setTarget || !B?.Vector3) fail('UNSUPPORTED')
    cam.upVector = B.Vector3.FromArray(next.up)
    cam.setTarget(B.Vector3.FromArray(next.target))
    if (cam.setPosition) cam.setPosition(B.Vector3.FromArray(next.position))
    else {
      cam.position.copyFromFloats(...next.position)
      cam.setTarget(B.Vector3.FromArray(next.target))
    }
    if (next.verticalFovDeg) cam.fov = (next.verticalFovDeg * Math.PI) / 180
    if (cam.mode === 1 && next.viewHeight) {
      cam.orthoTop = next.viewHeight / 2
      cam.orthoBottom = -cam.orthoTop
      cam.orthoRight = aspect * cam.orthoTop
      cam.orthoLeft = -cam.orthoRight
    }
    babylon.render()
  } else {
    const cam = three.camera
    if (cam.parent && cam.parent !== three.scene) fail('UNSUPPORTED')
    cam.position.fromArray(next.position)
    cam.up.fromArray(next.up)
    if (next.zoom) cam.zoom = next.zoom
    if (cam.isPerspectiveCamera && next.verticalFovDeg) cam.fov = next.verticalFovDeg
    cam.lookAt(...next.target)
    three.controls?.target?.fromArray(next.target)
    cam.updateProjectionMatrix()
    render()
  }
  await new Promise((r) => setTimeout(r, 80))
  if (!canvas.isConnected || registry.get(canvas) !== state) fail('STALE_SCENE')
  const actual = camera()!,
    after = revision()
  let observed: ReturnType<typeof checkView> | undefined
  if (preview) {
    try {
      observed = checkView()
    } catch {
      observed = null
    }
  }
  if (undo) state.undo.delete(a.restoreId)
  return {
    camera: actual,
    revision: after,
    restoreId: undo ? undefined : save({ camera: c, after }),
    restored: !!undo,
    poseMatched:
      m.distance(actual.position, next.position) < 0.01 && m.distance(actual.target, next.target) < 0.01,
    estimates: targets.length ? visibility(actual, targets) : undefined,
    observed,
    verified: !!observed?.every((v) => v.verified && v.visibleRatio >= a.minVisible),
  }
}
