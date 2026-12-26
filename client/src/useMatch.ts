import { apiFetch, streamUrl } from './transport'
import { saveScore, savedScore } from './scoreCache'
import { useEffect, useRef, useState } from 'react'

type Batter = { name: string; runs: number; balls: number; fours: number; sixes: number; out: boolean }
type Bowler = { name: string; legalBalls: number; runs: number; wickets: number }
type Innings = {
  team: string; runs: number; wickets: number; overs: string; runRate: number
  striker: string | null; nonStriker: string; bowler: string; batting: Batter[]; bowling: Bowler[]
}
type State = { cycle: number; target: number | null; result: string | null; innings: Innings[] }
export type Match = State & { id: string; seq: number; teams: { name: string }[] }
export type Message = { id: string; name: string; createdAt: string; text: string }
export function mergeMessages(old: Message[], incoming: Message[]) {
  return [...new Map([...old, ...incoming].map(m => [m.id, m])).values()]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).slice(-50)
}
export type Ball = {
  commentary?: string; commentaryStatus?: string
  seq: number; cycle: number; innings: number; over: number; overs: string; outcome: string
  bowler: string; striker: string; runs: number; total: number; wickets: number
}
export function sequence(last: number, next: number) {
  if (!Number.isSafeInteger(next) || next < 1) return 'gap'
  if (next <= last) return 'duplicate'
  return next === last + 1 ? 'apply' : 'gap'
}

type Update = Pick<Ball, 'seq' | 'commentary' | 'commentaryStatus'>
export function annotate(balls: Ball[], update: Update) {
  return balls.map(ball => ball.seq === update.seq ? { ...ball, ...update } : ball)
}

export function useMatch(id: string) {
  const [messages, setMessages] = useState<Message[]>([])
  const [chatState, setChatState] = useState('Loading messages…')
  function addMessage(message: Message) { setMessages(old => mergeMessages(old, [message])) }
  const [revision, setRevision] = useState(0)
  const [online, setOnline] = useState(() => globalThis.navigator?.onLine !== false)
  const [cached] = useState(() => savedScore(id))
  const [match, setMatch] = useState<Match | undefined>(cached?.match)
  const [updated, setUpdated] = useState(cached?.updated)
  const received = useRef<Match | undefined>(online ? undefined : cached?.match)
  useEffect(() => {
    const change = () => setOnline(navigator.onLine)
    window.addEventListener('offline', change)
    window.addEventListener('online', change)
    return () => {
      window.removeEventListener('offline', change)
      window.removeEventListener('online', change)
    }
  }, [])
  const [balls, setBalls] = useState<Ball[]>([])
  const [status, setStatus] = useState('Connecting')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!online) {
      setStatus('Offline')
      setError('')
      return
    }
    const abort = new AbortController()
    function accept(snapshot: Match, time = Date.now()) {
      received.current = snapshot
      setMatch(snapshot)
      setUpdated(time)
      saveScore(snapshot, time)
    }
    let socket: WebSocket | undefined
    let timer: number
    let watchdog: number
    let polling = false
    // Resume an offline scorecard or the last sequence applied in this tab.
    const resume = received.current?.id === id ? received.current : undefined
    let cursor = resume?.seq ?? 0
    let attempts = 0
    let initialized = !!resume
    const updates = new Map<number, Update>()
    function applyUpdate(update: Update) {
      updates.set(update.seq, update)
      if (updates.size > 24) updates.delete(updates.keys().next().value!)
      setBalls(old => annotate(old, update))
    }
    let historyRetry: number
    let loadingExtras = false
    let refreshAgain = false
    async function syncExtras() {
      if (abort.signal.aborted) return
      if (loadingExtras) {
        refreshAgain = true
        return
      }
      loadingExtras = true
      try {
        do {
          refreshAgain = false
          await loadExtras()
        } while (refreshAgain && !abort.signal.aborted)
      } finally {
        loadingExtras = false
      }
    }
    async function loadExtras() {
      clearTimeout(historyRetry)
      const path = '/api/matches/' + id
      try {
        const { messages } = await json(path + '/chat')
        if (abort.signal.aborted) return
        setMessages(old => mergeMessages(old, messages))
        setChatState('')
      } catch {
        if (abort.signal.aborted) return
        setChatState('Chat history unavailable. Retrying…')
        historyRetry = window.setTimeout(syncExtras, 10000)
      }
      try {
        const { balls } = await json(path + '/balls?since=' + Math.max(0, cursor - 24))
        if (abort.signal.aborted) return
        for (const { seq, commentaryStatus, commentary } of balls) {
          if (commentaryStatus === 'ready' || commentaryStatus === 'unavailable' || commentaryStatus === 'quota_exhausted') {
            applyUpdate({ seq, commentaryStatus, commentary })
          }
        }
      } catch { /* Next reconnect restores missed commentary. */ }
    }
    setMessages([])
    if (!resume) setBalls([])
    setStatus(resume || cached ? 'Reconnecting' : 'Connecting')
    setError('')

    function reconnect() {
      if (abort.signal.aborted) return
      clearTimeout(watchdog)
      if (!polling || !navigator.onLine) setStatus(navigator.onLine && attempts < 5 ? 'Reconnecting' : 'Disconnected')
      if (initialized) refresh()
      const delay = Math.min(30000, 500 * 2 ** attempts++) * (0.5 + Math.random() / 2)
      timer = window.setTimeout(connect, delay)
    }

    async function json(path: string) {
      const response = await apiFetch(path, { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]), cache: 'no-store' })
      if (!response.ok) throw new Error('Match service unavailable')
      return response.json()
    }

    // Keep the scoreboard current if a forwarding service blocks the upgrade.
    // A returning WebSocket owns the cursor as soon as it delivers a new ball.
    let refreshing = false
    async function refresh() {
      if (refreshing || abort.signal.aborted) return
      refreshing = true
      const since = cursor
      try {
        const { matches } = await json('/api/matches')
        const snapshot: Match = matches.find((m: Match) => m.id === id)
        if (!snapshot || snapshot.seq < since) throw new Error('Invalid snapshot')
        const { balls }: { balls: Ball[] } = await json('/api/matches/' + id + '/balls?since=' + since)
        if (abort.signal.aborted || cursor !== since) return
        const missed = balls.filter(b => b.seq <= snapshot.seq)
        if (missed.length !== snapshot.seq - since || missed.some((b, i) => b.seq !== since + i + 1)) {
          throw new Error('Incomplete history')
        }
        cursor = snapshot.seq
        accept(snapshot)
        setBalls(old => [...missed.reverse(), ...old].slice(0, 24))
        setRevision(n => n + 1)
        syncExtras()
        setStatus('Updating via HTTP')
        polling = true
      } catch {
        if (!abort.signal.aborted && cursor === since) setStatus('Disconnected')
      } finally {
        refreshing = false
      }
    }

    const fallback = window.setInterval(() => {
      if (polling) refresh()
    }, 2500)

    async function connect() {
      try {
        if (!initialized) {
          const { matches } = await json('/api/matches')
          const snapshot: Match | undefined = matches.find((m: Match) => m.id === id)
          if (!snapshot) throw new Error('No match available')
          cursor = snapshot.seq
          const recent = await json('/api/matches/' + id + '/balls?since=' + Math.max(0, cursor - 24))
          if (abort.signal.aborted) return
          accept(snapshot)
          setBalls(recent.balls.filter((b: Ball) => b.seq <= cursor).reverse())
          initialized = true
          setError('')
        }
        const ws = new WebSocket(streamUrl(id, cursor))
        socket = ws
        function watchDelivery() {
          clearTimeout(watchdog)
          watchdog = window.setTimeout(() => ws.close(), 12000)
        }
        watchDelivery()
        ws.onopen = () => {
          if (abort.signal.aborted) return
          setRevision(n => n + 1)
          syncExtras()
        }
        ws.onclose = event => {
          if (abort.signal.aborted) return
          if (attempts === 0) console.warn('Match WebSocket closed', event.code, location.origin)
          reconnect()
        }
        ws.onmessage = event => {
          if (abort.signal.aborted || ws.readyState !== WebSocket.OPEN) return
          try {
            const { state, type, matchId, ...ball } = JSON.parse(event.data)
            if (matchId !== id) return
            if (type === 'chat') return addMessage(ball.message)
            if (type === 'commentary') return applyUpdate(ball)
            if (type === 'leaderboard' || type === 'summary') return setRevision(n => n + 1)
            if (type !== 'ball') return
            const action = sequence(cursor, ball.seq)
            if (action === 'duplicate') return
            if (action === 'gap' || !state?.innings?.length) return ws.close()
            cursor = ball.seq
            watchDelivery()
            polling = false
            attempts = 0
            const time = Date.parse(ball.createdAt)
            const fresh = Number.isFinite(time) && Math.abs(Date.now() - time) < 2500
            setStatus(fresh ? 'Live' : 'Catching up')
            accept({ ...received.current!, ...state, seq: ball.seq }, Number.isFinite(time) ? time : Date.now())
            setBalls(old => [{ ...ball, ...updates.get(ball.seq) }, ...old].slice(0, 24))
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
      clearTimeout(historyRetry)
      clearTimeout(timer)
      clearTimeout(watchdog)
      clearInterval(fallback)
      socket?.close()
    }
  }, [id, retry, online, cached])

  return { messages, chatState, addMessage, match, balls, updated, status: online ? status : 'Offline', error, revision, reload: () => setRetry(n => n + 1) }
}
