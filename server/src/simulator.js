export function createSimulator(append) {
  let pending
  let timer

  async function tick() {
    if (pending) return
    try {
      pending = append()
      return await pending
    } finally {
      pending = undefined
    }
  }

  function start() {
    timer ??= setInterval(() => {
      tick().catch(() => console.error('Delivery failed. Retrying on next tick.'))
    }, 2500)
  }

  async function stop() {
    clearInterval(timer)
    timer = undefined
    await Promise.allSettled([pending])
  }

  return { tick, start, stop }
}
