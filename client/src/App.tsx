import { Community } from './Community'
import { useState } from 'react'
import { Predictions } from './Predictions'
import { Account, AuthPage, type User } from './Account'
import { Card } from '@/components/ui/card'
import { useMatch, type Ball } from './useMatch'

function Chip({ outcome }: { outcome: string }) {
  const labels: Record<string, string> = { wicket: 'W', wide: 'Wd', 'no-ball': 'Nb' }
  const color = outcome === 'wicket' ? 'bg-rose-600 text-white'
    : outcome === '6' ? 'bg-violet-600 text-white'
    : outcome === '4' ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-800'
  return <span aria-label={outcome} className={'grid size-8 shrink-0 place-items-center rounded-full font-bold text-sm ' + color}>{labels[outcome] ?? outcome}</span>
}

function Feed({ balls }: { balls: Ball[] }) {
  return <Card className="gap-0 p-5">
    <h2>Ball by ball</h2>
    {!balls.length && <p>Waiting for the first ball…</p>}
    <ol className="max-h-[30rem] overflow-auto" tabIndex={0} aria-label="Latest deliveries first">
      {balls.map(b => <li key={b.seq} className="flex items-center gap-3 border-b py-3 text-sm">
        <Chip outcome={b.outcome} />
        <div className="grow">
          <p className="text-xs text-slate-500">Match {b.cycle} · Inn {b.innings} · {b.overs} ov</p>
          {b.bowler} to {b.striker}
          <p className="mt-1 text-xs text-teal-800">{b.commentary ? 'AI · ' + b.commentary :
            ['pending', 'running'].includes(b.commentaryStatus ?? '') ? 'AI commentary pending…' : 'AI commentary unavailable'}</p>
        </div>
        <strong>{b.total}/{b.wickets}</strong>
      </li>)}
    </ol>
  </Card>
}

export function App({ path = globalThis.location?.pathname } = {}) {
  if (path === '/dashboard' || path === '/dashboard/') return <Dashboard />
  if (path === '/signup') return <AuthPage signup />
  return <AuthPage signup={false} checkSession={path === '/'} />
}

function Dashboard() {
  const [user, setUser] = useState<User>()
  const { status, match, balls, messages, chatState, addMessage, error, revision, reload } = useMatch('demo')
  const score = match?.innings.at(-1)
  const recent = balls.filter(b => b.cycle === match?.cycle && b.innings === match.innings.length).slice(0, 6).reverse()
  return <main className="mx-auto max-w-5xl px-4 pb-12 sm:px-8">
    <header className="flex flex-wrap items-center gap-3 py-5">
      <h1 className="text-2xl font-black tracking-tight">Krikbuzz Live</h1>
      <span role="status" className={'mr-auto rounded-full px-3 py-1 text-sm font-bold ' + (status === 'Live' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900')}>● {status}</span>
      <Account onUser={setUser} />
    </header>
    {(error || status === 'Disconnected') && <p role="alert" className="mb-4">
      {error || 'Showing last known score.'} <button className="cursor-pointer underline" onClick={reload}>Retry now</button>
    </p>}
    {match && score ? <>
      <Card className="gap-4 border-0 bg-linear-to-br from-teal-950 to-emerald-800 p-6 text-white sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-widest text-emerald-200">T20 · Match {match.cycle} · Innings {match.innings.length}</p>
        <h2>{score.team} <span className="font-normal text-emerald-100">vs {match.teams.find(t => t.name !== score.team)?.name}</span></h2>
        <div aria-live="polite" aria-atomic="true" className="flex flex-wrap items-end gap-5">
          <strong className="text-5xl tracking-tight sm:text-6xl">{score.runs}/{score.wickets}</strong>
          <span>{score.overs} overs</span><span>CRR {score.runRate.toFixed(2)}</span>
        </div>
        {match.target !== null && <p>Target {match.target} · {match.result ? match.result === 'tie' ? 'Match tied' : match.result + ' won' : (match.target - score.runs) + ' runs needed'}</p>}
        <div className="flex flex-wrap items-center gap-2 border-t border-white/20 pt-4">
          <span className="mr-2 text-sm">Recent</span>
          {recent.length ? recent.map(b => <Chip key={b.seq} outcome={b.outcome} />) : 'Awaiting first ball'}
        </div>
      </Card>
      <Predictions matchId={match.id} cycle={match.cycle} innings={match.innings.length}
        complete={!!match.result} last={balls[0]} revision={revision} user={user} />
      <Community id={match.id} status={status} messages={messages} chatState={chatState} addMessage={addMessage} user={user} />
      <div className="mt-5 grid items-start gap-5 md:grid-cols-[1.15fr_1fr]">
        <Card className="p-5">
          <table>
            <caption>Batting</caption>
            <thead><tr>{['Batter', 'R', 'B', '4s', '6s'].map(h => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{score.batting.filter(p => p.out || p.name === score.striker || p.name === score.nonStriker).map(p =>
              <tr key={p.name}><th scope="row">{p.name}{p.out ? ' · out' : p.name === score.striker ? <span aria-label="on strike"> *</span> : ''}</th>
                <td>{p.runs}</td><td>{p.balls}</td><td>{p.fours}</td><td>{p.sixes}</td></tr>)}</tbody>
          </table>
          <table>
            <caption>Bowling</caption>
            <thead><tr>{['Bowler', 'O', 'R', 'W'].map(h => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{score.bowling.filter(p => p.name === score.bowler || p.legalBalls || p.runs).map(p =>
              <tr key={p.name}><th scope="row">{p.name}{p.name === score.bowler && ' *'}</th>
                <td>{Math.floor(p.legalBalls / 6)}.{p.legalBalls % 6}</td><td>{p.runs}</td><td>{p.wickets}</td></tr>)}</tbody>
          </table>
          <p className="text-xs text-slate-600">* On strike or currently bowling</p>
        </Card>
        <Feed balls={balls} />
      </div>
    </> : <Card className="p-6" role="status">{error ? 'Retrying automatically…' : 'Loading match centre…'}</Card>}
  </main>
}
