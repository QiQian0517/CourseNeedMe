// Runs inside the page. Rasterize detached meshes with a linear transmission mask, never change live materials.
export function spatialPixels(engine: any, refs: Map<string, any>, targets: any[], pose?: any) {
  const T = engine?.THREE,
    r = engine?.renderer
  if (
    !T?.WebGLRenderTarget ||
    !r?.isWebGLRenderer ||
    r.xr?.isPresenting ||
    r.getRenderTarget() ||
    r.clippingPlanes?.length ||
    !targets.length ||
    targets.length > 6 ||
    refs.size > 500
  )
    return null
  const canvas = r.domElement,
    box = canvas.getBoundingClientRect()
  if (!box.width || !box.height || r.getContext().isContextLost()) return null
  const cam = engine.camera.clone(false)
  if (pose) {
    cam.position.fromArray(pose.position)
    cam.up.fromArray(pose.up)
    cam.lookAt(...pose.target)
    if (pose.zoom) cam.zoom = pose.zoom
    if (cam.isPerspectiveCamera && pose.verticalFovDeg) cam.fov = pose.verticalFovDeg
    cam.updateProjectionMatrix()
  }
  const scene = new T.Scene()
  scene.background = new T.Color(0)
  const meshes = new Map<string, any>()
  let blended = false
  let triangles = 0,
    unsupported = false
  engine.scene.traverseVisible((o: any) => {
    if (o.isLine || o.isSprite || o.isPoints || o.isBatchedMesh) unsupported = true
  })
  if (unsupported || engine.scene.overrideMaterial) return null
  const height = 192,
    width = Math.round((height * box.width) / box.height)
  if (width < 16 || width > 512) return null
  const rt = new T.WebGLRenderTarget(width, height)
  const pixels = new Uint8Array(width * height * 4)
  const clear = r.autoClear
  try {
    for (const [id, o] of refs) {
      if (!o.isMesh) continue
      let shown = true
      for (let p = o; p; p = p.parent) if (!p.visible) shown = false
      const m = o.material
      if (!shown || !cam.layers.test(o.layers)) continue
      if (!m || Array.isArray(m)) return null
      if (!m.visible) continue
      const target = targets.some((t) => t.id === id)
      if (m.transparent) blended = true
      if (
        m.alphaHash ||
        m.alphaToCoverage ||
        m.transmission ||
        m.stencilWrite ||
        m.polygonOffset ||
        (m.transparent &&
          (target || m.blending !== T.NormalBlending || m.premultipliedAlpha || m.opacity < 0 || m.opacity > 1)) ||
        (target && m.alphaTest) ||
        (m.vertexColors && o.geometry.attributes.color?.itemSize === 4) ||
        m.wireframe ||
        m.isShaderMaterial ||
        m.clippingPlanes ||
        !m.depthTest ||
        (!m.transparent && !m.depthWrite) ||
        !m.colorWrite ||
        m.displacementMap ||
        o.isSkinnedMesh ||
        o.isInstancedMesh ||
        o.morphTargetInfluences
      )
        return null
      triangles += (o.geometry.index ?? o.geometry.attributes.position).count / 3
      if (triangles > 300000) return null
      const mesh = new T.Mesh(
        o.geometry,
        new T.MeshBasicMaterial({
          side: m.side,
          color: 0,
          toneMapped: false,
          transparent: m.transparent,
          opacity: m.opacity,
          depthWrite: m.depthWrite,
          depthFunc: m.depthFunc,
          alphaTest: m.alphaTest,
          map: m.transparent || m.alphaTest ? (m.map ?? null) : null,
          alphaMap: m.transparent || m.alphaTest ? (m.alphaMap ?? null) : null,
        }),
      )
      mesh.renderOrder = o.renderOrder
      mesh.layers.mask = o.layers.mask
      mesh.matrixAutoUpdate = false
      mesh.matrix.copy(o.matrixWorld)
      scene.add(mesh)
      meshes.set(id, mesh)
    }
    if (targets.some((t) => !meshes.has(t.id))) return null
    r.autoClear = true
    r.setRenderTarget(rt)
    const draw = (check: boolean) => {
      r.render(scene, cam)
      r.readRenderTargetPixels(rt, 0, 0, width, height, pixels)
      let count = 0,
        edge = false,
        masked = 0,
        transmission = 0,
        partial = 0
      for (let i = 0; i < width * height; i++)
        if (pixels[i * 4] > 0) {
          const x = i % width,
            y = Math.floor(i / width)
          if (!x || !y || x === width - 1 || y === height - 1) edge = true
          if (
            check &&
            canvas
              .getRootNode()
              .elementFromPoint(
                box.left + ((x + 0.5) * box.width) / width,
                box.bottom - ((y + 0.5) * box.height) / height,
              ) !== canvas
          )
            masked++
          else {
            transmission += pixels[i * 4] / 255
            if (pixels[i * 4] < 255) partial++
          }
          count++
        }
      return { count, edge, masked, transmission, partial }
    }
    return targets.map((t) => {
      const obj = meshes.get(t.id)
      for (const mesh of meshes.values()) mesh.visible = mesh === obj
      obj.material.color.setHex(0xffffff)
      const alone = draw(false)
      for (const mesh of meshes.values()) mesh.visible = true
      const full = draw(true)
      obj.material.color.setHex(0)
      const visible = full.count - full.masked
      return {
        id: t.id,
        method: blended ? 'alpha_depth_mask' : 'opaque_depth_mask',
        ...(blended ? { partialPixels: full.partial, coverage: 'linear_transmission' } : {}),
        width,
        height,
        projected: alone.count,
        visible,
        coveredByDOM: full.masked,
        visibleRatio: alone.count ? full.transmission / alone.count : 0,
        verified: alone.count >= 16 && !alone.edge && full.count <= alone.count,
      }
    })
  } finally {
    r.setRenderTarget(null)
    r.autoClear = clear
    for (const mesh of meshes.values()) mesh.material.dispose()
    rt.dispose()
  }
}
