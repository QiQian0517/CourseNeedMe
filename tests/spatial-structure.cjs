const assert = require('node:assert/strict')
module.exports = async ({ call, write, inspect, pose, wc, images, shot }) => {
  const before = await pose()
  const atom = async (where) => {
    const match = await call('scene_query', { where, fields: ['label', 'position', 'properties'] })
    assert.equal(match.total, 1, JSON.stringify(match))
    return match.items[0]
  }
  const iron = await atom({ chain: 'A', residue: 'HEM', sequence: 142, atom: 'FE' })
  const nitrogen = await atom({ chain: 'A', residue: 'HIS', sequence: 87, atom: 'NE2' })
  console.log('identity', iron.properties, nitrogen.properties)
  const connection = await wc.executeJavaScript(`(async()=>{
 const model=(await viewerPromise).plugin.managers.structure.hierarchy.current.structures[0].cell.obj.data.models[0]
 const c=model.sourceData.data.db.struct_conn
 const found=[]
 for(let i=0;i<c._rowCount;i++){
 const endpoints=[1,2].map(n=>['auth_asym_id','label_comp_id','auth_seq_id','label_atom_id'].map(k=>c['ptnr'+n+'_'+k].value(i)).join(' '))
 if(endpoints.includes('A HEM 142 FE')&&endpoints.includes('A HIS 87 NE2'))found.push(c.conn_type_id.value(i))
 }
 return found
 })()`)
  console.log('struct_conn', connection)
  assert(connection.includes('metalc'))
  const ids = [iron.id, nitrogen.id]
  const local = await call('scene_measure', { ids })
  console.log('local', iron.label, nitrogen.label, local)
  assert.equal(local.unit, 'Å')
  assert(Math.abs(local.value - 2.14331449) < 0.0001)
  const selected = await write('scene_select', { ids })
  console.log('selection', selected)
  assert(selected.verified && !selected.cameraChanged)
  assert.deepEqual(await pose(), before)
  assert.equal(images(), 0)
  const native = await write('scene_measure', { ids, source: 'viewer' })
  console.log('viewer measurement', native)
  assert(native.verified && native.measurementId)
  assert(Math.abs(native.value - local.value) < 0.01)
  assert.deepEqual((await pose()).position, before.position)
  assert.equal(images(), 0)
  const focus = await write('camera_focus', { ids })
  console.log('focus', focus.camera, focus.poseMatched)
  await new Promise((resolve) => setTimeout(resolve, 900))
  const image = await shot()
  assert(focus.poseMatched)
  const projection = await call('scene_project', { ids })
  console.log('after', focus.revision, (await inspect()).revision, (await call('camera_get')).camera)
  assert(projection.items.every((p) => p.x > 0 && p.x < 100 && p.y > 0 && p.y < 100))
  const { width, height } = image.getSize()
  const pixels = image.toBitmap()
  for (const point of projection.items) {
    let green = 0
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        if (Math.hypot(x - (width * point.x) / 100, y - (height * point.y) / 100) > width * 0.1) continue
        const offset = (y * width + x) * 4
        if (pixels[offset + 1] > 180 && pixels[offset] < 100 && pixels[offset + 2] < 100) green++
      }
    assert(green > 30, 'missing selection outline ' + point.id)
  }
  const restore = async (item) => assert((await write('scene_restore', { restoreId: item.restoreId })).restored)
  await restore(focus)
  console.log('back', before, await pose(), selected.revision, (await inspect()).revision)
  await restore(native)
  await restore(selected)
  assert.deepEqual((await pose()).position, before.position)
}
