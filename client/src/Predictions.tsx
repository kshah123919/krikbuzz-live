import { apiFetch } from './transport'
import { useEffect, useState } from 'react'
import { Card } from '@/components/ui/card'
import { fanHeaders, type User } from './Account'
import type { Ball } from './useMatch'

type Target = { cycle: number; innings: number; over: number }
type Pick = Target & {
  _id: string; bucket: string; status: 'pending' | 'settled' | 'void'; runs?: number; points?: number
}
type Row = { rank: number; name: string; userId: string; points: number; correct: number; settled: number }
type Props = {
  matchId: string; cycle: number; innings: number; complete: boolean
  last?: Ball; revision: number; user?: User
}
const identity = (target: Target) => [target.cycle, target.innings, target.over].join('-')

async function request(url: string, options: RequestInit) {
  const res = await apiFetch(url, { cache: 'no-store', ...options })
  const body = await res.json()
  if (!res.ok) throw new Error(body.error || 'Request failed')
  return body
}

function PredictionForm({ url, target, onSaved }: {
  url: string; target: Target; onSaved: (pick: Pick) => void
}) {
  const [bucket, choose] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function submit() {
    setPending(true)
    setError('')
    try {
      const data = await request(url, {
        method: 'POST', headers: { ...fanHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...target, bucket }), signal: AbortSignal.timeout(8000)
      })
      onSaved(data.prediction)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save prediction.')
    } finally {
      setPending(false)
    }
  }
  return <>
    <fieldset disabled={pending} className="grid grid-cols-3 gap-2">
      <legend className="sr-only">Total runs in the next over</legend>
      {['0-5', '6-10', '11+'].map(value => <button key={value} aria-pressed={bucket === value}
        onClick={() => choose(value)}
        className="min-h-11 rounded-lg border font-bold aria-pressed:border-primary hover:bg-emerald-50 aria-pressed:bg-primary aria-pressed:text-white">
        {value}
      </button>)}
    </fieldset>
    <button disabled={!bucket || pending} onClick={submit}
      className="min-h-11 rounded-lg bg-primary font-semibold text-white disabled:opacity-50">
      {pending ? 'Submitting…' : 'Submit Prediction'}
    </button>
    {error && <p role="alert" className="text-rose-700">{error}</p>}
  </>
}

export function Predictions({ matchId, cycle, innings, complete, last, revision, user }: Props) {
  const [rows, setRows] = useState<Row[]>()
  const [picks, setPicks] = useState<Pick[]>()
  const [failure, setFailure] = useState(false)
  const [retry, setRetry] = useState(0)
  const fanId = user?.role === 'fan' ? user.id : undefined
  const base = '/api/matches/' + matchId
  const target = complete ? { cycle: cycle + 1, innings: 1, over: 1 }
    : { cycle, innings, over: last?.innings === innings ? last.over + 1 : 1 }
  const current = picks?.find(p => identity(p) === identity(target))
  const locked = picks?.find(p => p.status === 'pending' && p !== current)
  const result = picks?.find(p => p.status !== 'pending')

  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    setFailure(false)
    request(base + '/leaderboard', { signal })
      .then(data => setRows(data.leaderboard))
      .catch(() => { if (!signal.aborted) setFailure(true) })
    if (fanId) {
      request(base + '/predictions', { signal, headers: fanHeaders() })
        .then(data => setPicks(data.predictions))
        .catch(() => { if (!signal.aborted) setFailure(true) })
    } else setPicks(undefined)
    return () => controller.abort()
  }, [base, fanId, revision, retry])

  return <section id="picks" aria-label="Fan predictions" className="mt-5 grid gap-5 md:grid-cols-[1.15fr_1fr]">
    {failure && <p role="alert" className="md:col-span-2">Could not refresh predictions.{' '}
      <button className="underline" onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
    <Card className="gap-3 p-5">
      <h2>Predict the next over</h2>
      {target.over <= 20 ? <>
        <p className="text-sm">Match {target.cycle} · Innings {target.innings} · Over {target.over}
          <strong className="ml-2 rounded-full bg-emerald-50 px-2 py-1 text-primary">{current ? 'Locked' : 'Open'}</strong>
        </p>
        {!user ? <><p className="text-sm">Choose 0–5, 6–10 or 11+ runs before the first ball.</p><a className="font-semibold text-primary underline" href="/login">Log in to predict</a></>
          : !fanId ? <p>Predictions are for fans only.</p>
          : !picks ? <p>Loading predictions…</p>
          : current ? <p role="status">Prediction saved · {current.bucket} runs</p>
          : <PredictionForm key={identity(target)} target={target} url={base + '/predictions'}
              onSaved={pick => {
                setPicks(old => [pick, ...(old ?? [])].slice(0, 5))
                setRetry(n => n + 1)
              }} />}
      </> : <p>Locked · Final over in progress</p>}
      {locked && <p className="text-sm">Locked · Over {locked.over} · Your pick {locked.bucket}</p>}
      {result && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm">
        Inn {result.innings} · Over {result.over} · Pick {result.bucket}<br/>
        {result.status === 'void' ? 'Over not played · No points' :
          <strong>Settled · {result.runs} runs · +{result.points} points</strong>}
      </p>}
    </Card>
    <Card className="gap-3 p-5">
      <h2>Live leaderboard</h2>
      {!rows ? <p>Loading rankings…</p> : !rows.length ? <p className="empty">No settled predictions yet.</p> :
        <div className="max-h-72 overflow-auto" tabIndex={0} aria-label="Fan rankings">
          <table>
            <thead><tr><th scope="col">Fan</th><th scope="col">Correct</th><th scope="col">Settled</th><th scope="col">Pts</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.userId} className={row.userId === fanId ? 'bg-emerald-50' : ''}>
              <th scope="row" className="break-all">
                <span className={'mr-1 inline-block w-6 rounded-full text-center ' +
                  (['bg-amber-200', 'bg-slate-200', 'bg-orange-200'][row.rank - 1] ?? '')}>{row.rank}</span>
                {row.name}{row.userId === fanId && ' (you)'}
              </th>
              <td>{row.correct}</td><td>{row.settled}</td><td className="font-bold">{row.points}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      <p className="text-xs text-slate-600">All match cycles · 10 points for an exact pick, 3 for an adjacent bucket.</p>
    </Card>
  </section>
}
