// Serialized with sceneBridge. Only public viewer capabilities tied to this exact canvas.
// Some viewers publish the handle as a global lexical binding, not a Window property.
declare const viewerPromise: unknown
declare const viewer: unknown
declare const plugin: unknown
export async function structurePort(canvas: HTMLCanvasElement, owner: any) {
  const w = globalThis as any
  const candidates: any[] = [owner, w.viewer, w.plugin, w.stage, w.viewerPromise, w.molstar?.viewer]
  try {
    if (typeof viewer !== 'undefined') candidates.push(viewer)
  } catch {}
  try {
    if (typeof plugin !== 'undefined') candidates.push(plugin)
  } catch {}
  try {
    if (typeof viewerPromise !== 'undefined') candidates.push(viewerPromise)
  } catch {}
  const node = (
    key: string,
    position: number[],
    chain: string,
    residue: string,
    sequence: number,
    atom: string,
    element: string,
    extra: any,
  ) => ({
    key,
    position,
    kind: 'atom',
    anchor: 'atomic_center',
    radius: 0.25,
    label: [chain, residue, sequence, atom].join(' '),
    properties: { chain, residue, sequence, atom, element, ...extra },
  })
  for (let candidate of new Set(candidates)) {
    if (!candidate) continue
    if (candidate instanceof Promise) {
      candidate = await Promise.race([
        candidate.catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve(null), 120)),
      ])
    }
    if (!candidate) continue
    // Flat atom-list viewers can share the same object and query protocol.
    if (typeof candidate.selectedAtoms === 'function' && candidate.getCanvas?.() === canvas) {
      const items = candidate.selectedAtoms({})
      if (!Array.isArray(items) || !items.length) continue
      return {
        nativeRoot: candidate,
        engine: 'atom-list',
        canvas,
        unit: 'Å',
        objects: () =>
          items.map((v: any, i: number) =>
            node([v.model, v.index ?? i].join('/'), [v.x, v.y, v.z], v.chain, v.resn, v.resi, v.atom, v.elem, {
              model: v.model,
              index: v.index ?? i,
            }),
          ),
      }
    }
    const context = candidate.plugin ?? candidate
    const stage = context.canvas3d
    if (stage?.webgl?.gl?.canvas !== canvas) continue
    const managers = context.managers?.structure
    const entries = managers?.hierarchy?.current?.structures
    if (!Array.isArray(entries)) continue
    const structures = entries.map((e: any) => e.cell?.obj?.data).filter((s: any) => Array.isArray(s?.units))
    if (!structures.length) continue
    const blocks: any[] = []
    let count = 0
    for (const [si, s] of structures.entries()) {
      for (const u of s.units) {
        if (u.kind !== 0 || !u.model?.atomicHierarchy || !u.conformation?.position || !u.elements?.length) continue
        blocks.push({ u, s, si, start: count })
        count += u.elements.length
      }
    }
    if (!count) continue
    const objectAt = (index: number) => {
      let l = 0,
        r = blocks.length
      while (l + 1 < r) {
        const mid = (l + r) >> 1
        if (blocks[mid].start <= index) l = mid
        else r = mid
      }
      const { u, s, si, start } = blocks[l]
      const i = index - start,
        e = u.elements[i],
        h = u.model.atomicHierarchy
      const ri = u.residueIndex[e],
        ci = u.chainIndex[e]
      const item = node(
        [si, u.id, e].join('/'),
        Array.from(u.conformation.position(e, [0, 0, 0])),
        h.chains.auth_asym_id.value(ci),
        h.atoms.label_comp_id.value(e),
        h.residues.auth_seq_id.value(ri),
        h.atoms.label_atom_id.value(e),
        h.atoms.type_symbol.value(e),
        {
          structure: si,
          model: u.model.modelNum,
          unit: u.id,
          operator: u.conformation.operator?.name,
          alt: h.atoms.label_alt_id?.value(e),
          insertion: h.residues.pdbx_PDB_ins_code?.value(ri),
        },
      )
      return { ...item, u, s, i, index }
    }
    function loci(items: any[]) {
      const structure = items[0].s
      const groups = new Map<any, Set<number>>()
      for (const item of items) {
        if (item.s !== structure) throw Error('AMBIGUOUS_TARGET')
        if (!groups.has(item.u)) groups.set(item.u, new Set())
        groups.get(item.u)!.add(item.i)
      }
      return {
        kind: 'element-loci',
        structure,
        elements: [...groups].map(([unit, set]) => ({
          unit,
          indices: Int32Array.from([...set].sort((a, b) => a - b)),
        })),
      }
    }
    const selection = managers.selection,
      measurements = managers.measurement
    const selected = () => {
      const result: any[] = []
      for (const s of structures) {
        for (const { unit, indices } of selection.getLoci(s)?.elements ?? []) {
          const b = blocks.find((t) => t.s === s && t.u.id === unit.id)
          if (!b) throw Error('UNSUPPORTED')
          const append = (i: number) => {
            if (result.length >= 4096) throw Error('BUDGET_EXCEEDED')
            result.push({ index: b.start + i })
          }
          if (typeof indices === 'number') {
            const [lo, hi] = new Int32Array(Float64Array.of(indices).buffer)
            for (let i = lo; i < hi; i++) append(i)
          } else for (const i of indices) append(i)
        }
      }
      return result
    }
    const port: any = {
      engine: 'structure-loci',
      nativeRoot: structures[0],
      structures,
      canvas,
      unit: 'Å',
      count,
      objectAt,
      indexOf: (o: any) => o.index,
      version: () =>
        blocks.map((b) => [b.si, b.u.id, b.u.elements.length, b.u.conformation.id, b.u.model.id]).join(';'),
    }
    if (count <= 20000) {
      delete port.objectAt
      port.objects = () => Array.from({ length: count }, (_, i) => objectAt(i))
    }
    if (selection?.fromLoci && selection.getLoci) {
      const apply = (items: any[], mode: string) => {
        if (mode === 'clear') {
          for (const s of structures)
            selection.fromLoci('set', { kind: 'element-loci', structure: s, elements: [] }, false)
          return
        }
        if (mode === 'replace' && structures.length > 1) throw Error('AMBIGUOUS_TARGET')
        selection.fromLoci(mode === 'replace' ? 'set' : mode, loci(items), false)
      }
      port.select = (items: any[], mode: string) => {
        const previous = selected()
        apply(items, mode)
        const after = JSON.stringify(selected())
        return () => {
          if (JSON.stringify(selected()) !== after) throw Error('CONFLICT')
          apply([], 'clear')
          const groups = new Map<any, any[]>()
          for (const o of previous) {
            const item = objectAt(o.index)
            if (!groups.has(item.s)) groups.set(item.s, [])
            groups.get(item.s)!.push(item)
          }
          for (const group of groups.values()) apply(group, 'add')
          if (JSON.stringify(selected()) !== JSON.stringify(previous)) throw Error('CONFLICT')
        }
      }
      port.getSelection = () => selected().map((t) => objectAt(t.index))
    }
    if (stage.camera?.getSnapshot) {
      port.camera = () => {
        const c = stage.camera.getSnapshot()
        const height =
          2 * Math.tan(c.fov / 2) * Math.hypot(...c.position.map((v: number, i: number) => v - c.target[i]))
        return {
          position: [...c.position],
          target: [...c.target],
          up: [...c.up],
          projection: c.mode,
          verticalFovDeg: (c.fov * 180) / Math.PI,
          viewHeight: c.mode === 'orthographic' ? height : undefined,
          radius: c.radius,
          radiusMax: c.radiusMax,
          minDistance: stage.props?.trackball?.minDistance,
        }
      }
      if (stage.requestCameraReset)
        port.setCamera = async (c: any) => {
          const prev = stage.camera.getSnapshot()
          const snapshot = {
            ...prev,
            position: [...c.position],
            target: [...c.target],
            up: [...c.up],
            radius: c.radius ?? prev.radius,
            fov: c.verticalFovDeg ? (c.verticalFovDeg * Math.PI) / 180 : prev.fov,
          }
          stage.requestCameraReset({ snapshot, durationMs: 0 })
          stage.requestDraw?.(true)
          await new Promise<void>((done) => {
            const timeout = setTimeout(done, 900)
            requestAnimationFrame(() =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                  clearTimeout(timeout)
                  done()
                }),
              ),
            )
          })
        }
    }
    if (measurements?.addDistance)
      port.measure = async (items: any[]) => {
        const angle = items.length === 3
        const fn = angle ? 'addAngle' : 'addDistance'
        if (!measurements[fn]) throw Error('UNSUPPORTED')
        const result = await measurements[fn](...items.map((o) => loci([o])))
        const id = result?.representation?.ref
        const record = measurements.state[angle ? 'angles' : 'distances']?.find(
          (e: any) => id && e.transform.ref === id,
        )
        const label = record?.obj?.data?.repr?.getAllLoci?.()[0]?.shape?.name
        const match = typeof label === 'string' && label.match(/([0-9]+(?:[.,][0-9]+)?)\s*(?:Å|Å|°)/u)
        const parent = result?.selection?.ref
        const cells = context.state?.data?.cells
        const undo =
          record && parent && record.transform.parent === parent && context.build
            ? async () => {
                if (
                  cells?.get(id) !== record ||
                  Array.from(cells.values()).some((v: any) => v.transform.parent === parent && v !== record)
                )
                  throw Error('CONFLICT')
                await context.build().delete(parent).commit()
                if (cells.has(id) || cells.has(parent)) throw Error('CONFLICT')
              }
            : undefined
        return {
          id,
          undo,
          label: typeof label === 'string' ? label.slice(0, 100) : undefined,
          value: match ? Number(match[1].replace(',', '.')) : null,
          unit: angle ? 'deg' : 'Å',
        }
      }
    return port
  }
  return null
}
