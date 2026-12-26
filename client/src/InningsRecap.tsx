import { useEffect, useState } from 'react'
import { Card } from '@/components/ui/card'
import { apiFetch } from './transport'

const labels = ['Batting', 'Bowling', 'Match']
const notices = {
  pending: 'Selecting highlights…',
  quota_exhausted: 'AI quota reached for this innings.',
  unavailable: 'AI highlights unavailable for this innings.'
}
type Summary = {
  cycle: number
  innings: number
  seq: number
  status: 'ready' | keyof typeof notices
  highlights: string[]
}

export function InningsRecap({ id, revision }: { id: string; revision: number }) {
  const [rows, setRows] = useState<Summary[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let retry: number
    async function load() {
      try {
        const res = await apiFetch('/api/matches/' + id + '/summaries', { signal })
        if (!res.ok) throw new Error()
        const { summaries } = await res.json()
        if (signal.aborted) return
        setRows(summaries)
        setFailed(false)
        if (summaries.some((item: Summary) => item.status === 'pending')) {
          retry = window.setTimeout(load, 10000)
        }
      } catch {
        if (!signal.aborted) {
          setFailed(true)
          retry = window.setTimeout(load, 30000)
        }
      }
    }
    void load()
    return () => { controller.abort(); clearTimeout(retry) }
  }, [id, revision])

  if (!rows.length && !failed) return null
  return <Card className="mt-5 p-5" aria-live="polite">
    <h2 className="text-xl font-bold">AI innings highlights</h2>
    {failed && <p>Couldn’t refresh highlights. Retrying…</p>}
    {rows.map(row => <section key={row.seq} className="mt-3">
      <h3 className="font-semibold">Match {row.cycle} · Innings {row.innings}</h3>
      {row.status === 'ready' ? <ul className="mt-2 grid gap-3 md:grid-cols-3">
        {row.highlights.map((line, i) => <li className="rounded-lg bg-slate-50 p-3 text-slate-800" key={labels[i]}>
          <strong className="block text-sm text-teal-800">{labels[i]}</strong>{line}
        </li>)}
      </ul> : <p className="text-sm text-slate-600">{notices[row.status]}</p>}
    </section>)}
  </Card>
}
