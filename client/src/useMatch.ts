import { useEffect, useState } from 'react'

type Batter = { name: string; runs: number; balls: number; fours: number; sixes: number; out: boolean }
type Bowler = { name: string; legalBalls: number; runs: number; wickets: number }
type Innings = {
  team: string; runs: number; wickets: number; overs: string; runRate: number
  striker: string | null; nonStriker: string; bowler: string; batting: Batter[]; bowling: Bowler[]
}
type State = { cycle: number; target: number | null; result: string | null; innings: Innings[] }
type Match = State & { id: string; seq: number; teams: { name: string }[] }
export type Ball = {
  seq: number; cycle: number; innings: number; overs: string; outcome: string
  bowler: string; striker: string; runs: number; total: number; wickets: number
}
export function sequence(last: number, next: number) {
  if (!Number.isSafeInteger(next) || next < 1) return 'gap'
  if (next <= last) return 'duplicate'
  return next === last + 1 ? 'apply' : 'gap'
}

export function useMatch(id: string) {
  const [match, setMatch] = useState<Match>()
  const [balls, setBalls] = useState<Ball[]>([])
  const [status, setStatus] = useState('Connecting')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const abort = new AbortController()
    let socket: WebSocket | undefined
    let timer: number
    let cursor = 0
    let attempts = 0
    let initialized = false
    setMatch(undefined)
    setBalls([])
    setStatus('Connecting')
    setError('')

    function reconnect() {
      if (abort.signal.aborted) return
      setStatus(navigator.onLine && attempts < 5 ? 'Reconnecting' : 'Disconnected')
      const delay = Math.min(30000, 500 * 2 ** attempts++) * (0.5 + Math.random() / 2)
      timer = window.setTimeout(connect, delay)
    }

    async function json(path: string) {
      const response = await fetch(path, { signal: abort.signal, cache: 'no-store' })
      if (!response.ok) throw new Error('Match service unavailable')
      return response.json()
    }

    async function connect() {
      try {
        if (!initialized) {
          const { matches } = await json('/api/matches')
          const snapshot: Match | undefined = matches.find((m: Match) => m.id === id)
          if (!snapshot) throw new Error('No match available')
          cursor = snapshot.seq
          const recent = await json('/api/matches/' + id + '/balls?since=' + Math.max(0, cursor - 24))
          if (abort.signal.aborted) return
          setMatch(snapshot)
          setBalls(recent.balls.filter((b: Ball) => b.seq <= cursor).reverse())
          initialized = true
          setError('')
        }
        const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
        const ws = new WebSocket(protocol + '//' + location.host + '/ws?matchId=' + id + '&since=' + cursor)
        socket = ws
        ws.onclose = reconnect
        ws.onopen = () => setStatus('Live')
        ws.onmessage = event => {
          if (abort.signal.aborted || ws.readyState !== WebSocket.OPEN) return
          try {
            const { state, type, matchId, ...ball } = JSON.parse(event.data)
            if (type !== 'ball' || matchId !== id) return
            const action = sequence(cursor, ball.seq)
            if (action === 'duplicate') return
            if (action === 'gap' || !state?.innings?.length) return ws.close()
            cursor = ball.seq
            attempts = 0
            setStatus('Live')
            setMatch(old => ({ ...old!, ...state, seq: ball.seq }))
            setBalls(old => [ball, ...old].slice(0, 24))
          } catch {
            ws.close()
          }
        }
      } catch (e) {
        if (abort.signal.aborted) return
        setError(e instanceof Error ? e.message : 'Unable to load match')
        reconnect()
      }
    }

    connect()
    return () => {
      abort.abort()
      clearTimeout(timer)
      socket?.close()
    }
  }, [id, retry])

  return { match, balls, status, error, reload: () => setRetry(n => n + 1) }
}
