import { createServer } from 'node:net'
import { once } from 'node:events'

for (const port of [3000, 5173]) {
  const probe = createServer()
  try {
    probe.listen(port)
    await once(probe, 'listening')
  } catch (error) {
    console.error(`Cannot use port ${port} (${error.code}). Stop the existing server first. No processes were killed.`)
    process.exit(1)
  }
  probe.close()
}
