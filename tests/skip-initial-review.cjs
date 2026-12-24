// Keep unrelated fixtures independent of startup review. Dedicated tests exercise the defaults.
module.exports = async ui => {
  for (const key of ['extensions.memoryPolicy','extensions.skillPolicy']) {
    const policy = await ui(key)
    if (policy.first) await ui(key, {...policy, first:false})
  }
}
