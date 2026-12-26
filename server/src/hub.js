import { WebSocket, WebSocketServer } from 'ws'

export function attachHub(server, store, origin, heartbeatMs = 30000, available = () => true) {
  const allowed = new Set([origin].flat())
  const hub = new WebSocketServer({ noServer: true, maxPayload: 1024 })
  const clients = new Map()

  function send(client, ball, frame = JSON.stringify({ ...ball, type: 'ball' })) {
    const { socket } = client
    if (ball.seq <= client.seq) return
    if (ball.seq !== client.seq + 1 || socket.bufferedAmount > 512 * 1024) {
      socket.terminate()
      return
    }
    socket.send(frame)
    client.seq = ball.seq
  }

  function publish(ball) {
    const frame = JSON.stringify({ ...ball, type: 'ball' })
    for (const client of clients.values()) {
      if (client.matchId !== ball.matchId || client.socket.readyState !== WebSocket.OPEN) continue
      if (client.replaying) {
        if (client.queue.length >= 128) client.socket.terminate()
        else client.queue.push(ball)
      } else send(client, ball, frame)
    }
  }

  async function subscribe(socket, matchId, seq) {
    const client = { socket, matchId, seq, replaying: true, queue: [], alive: true }
    clients.set(socket, client)
    socket.on('close', () => clients.delete(socket))
    socket.on('error', () => socket.terminate())
    socket.on('pong', () => { client.alive = true })

    // Freeze the end of history after registration. The queue may overlap it.
    const end = await store.watermark(matchId)
    if (end === null || seq > end) return socket.close(1008, 'Invalid match or cursor')
    while (client.seq < end && socket.readyState === WebSocket.OPEN) {
      const batch = await store.replayBatch(matchId, client.seq, end)
      if (!batch.length) throw new Error('Missing history')
      for (const ball of batch) {
        if (socket.readyState !== WebSocket.OPEN) return
        send(client, ball)
      }
      // Give the transport a chance to flush before fetching another page.
      await new Promise(resolve => setImmediate(resolve))
    }
    // No await here, so a publish cannot interrupt the switch to live.
    for (const ball of client.queue) {
      if (socket.readyState !== WebSocket.OPEN) return
      send(client, ball)
    }
    client.queue.length = 0
    client.replaying = false
  }

  function upgrade(req, socket, head) {
    if (!available()) return socket.end('HTTP/1.1 503 Unavailable\r\nConnection: close\r\n\r\n')
    const reject = () => socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    if (req.headers.origin !== undefined && !allowed.has(req.headers.origin)) {
      const url = URL.parse(req.headers.origin)
      const received = url && ['http:', 'https:'].includes(url.protocol) && url.origin.length <= 255
        ? url.origin : '[invalid or opaque]'
      console.warn('WebSocket origin mismatch', { expected: [...allowed], received })
      return reject()
    }
    if (!req.url.startsWith('/ws?')) return reject()
    const params = new URLSearchParams(req.url.slice(4))
    const id = params.get('matchId')
    const since = params.get('since')
    if (params.size !== 2 || !id || !/^[\w-]{1,64}$/.test(id) ||
        !/^\d+$/.test(since) || !Number.isSafeInteger(Number(since))) return reject()
    hub.handleUpgrade(req, socket, head, ws => {
      subscribe(ws, id, Number(since)).catch(() => ws.close(1011, 'Replay failed'))
    })
  }
  server.on('upgrade', upgrade)
  const heartbeat = setInterval(() => {
    for (const client of clients.values()) {
      if (!client.alive) client.socket.terminate()
      else {
        client.alive = false
        client.socket.ping()
      }
    }
  }, heartbeatMs)
  return {
    publish,
    leaderboardChanged(matchId) { this.notify({ type: "leaderboard", matchId }) },
    notify(event) {
      const { matchId } = event
      const message = JSON.stringify(event)
      for (const client of clients.values()) {
        const { socket } = client
        if (client.matchId !== matchId || socket.readyState !== WebSocket.OPEN) continue
        if (socket.bufferedAmount > 512 * 1024) socket.terminate()
        else socket.send(message)
      }
    },
    disconnect() {
      for (const socket of clients.keys()) socket.terminate()
    },
    close() {
      clearInterval(heartbeat)
      server.off('upgrade', upgrade)
      for (const socket of clients.keys()) socket.terminate()
      hub.close()
    }
  }
}
