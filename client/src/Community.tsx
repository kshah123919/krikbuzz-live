import { Dictate, Playback } from './Voice'
import { apiFetch } from './transport'
import { useState, type FormEvent } from 'react'
import { Card } from '@/components/ui/card'
import { fanHeaders, type User } from './Account'
import type { Message } from './useMatch'

const questions = ['Who is the top scorer?', 'Who has taken the most wickets?', 'What happened in the last over?',
  'What is the current run rate?', 'How many runs are needed to win?', 'How many boundaries have been scored?']
const field = 'w-full rounded-lg border border-slate-300 p-3 text-base'
const button = 'rounded-lg bg-primary px-4 py-2 font-semibold text-white disabled:opacity-60'

function Composer({ path, onMessage }: { path: string; onMessage?: (message: Message) => void }) {
  const [text, setText] = useState('')
  const Field = onMessage ? 'input' : 'textarea'
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [answer, setAnswer] = useState('')
  async function send(event: FormEvent) {
    event.preventDefault()
    if (!text.trim() || loading) return
    setError('')
    setAnswer('')
    setLoading(true)
    try {
      const res = await apiFetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(onMessage ? fanHeaders() : {}) },
        body: JSON.stringify(onMessage ? { text } : { question: text }), signal: AbortSignal.timeout(30000)
      })
      const data = await res.json()
      if (!res.ok) setError(data.error || 'Request failed. Please retry.')
      else if (onMessage) { onMessage(data.message); setText('') }
      else setAnswer(data.answer)
    } catch {
      setError('Connection interrupted. Check for updates before retrying.')
    } finally { setLoading(false) }
  }

  return <form className="grid gap-3 text-sm" onSubmit={send}>
    {!onMessage && <div className="flex flex-wrap gap-2">
      {questions.map(q => <button type="button" key={q} disabled={loading}
        className="rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-left text-teal-900 hover:bg-teal-100"
        onClick={() => { setText(q); setError(''); setAnswer('') }}>{q}</button>)}
    </div>}
    <label className="grid gap-1 font-medium">{onMessage ? 'Your message' : 'Your question'}
      <Field className={field} maxLength={300} disabled={loading} value={text}
        onChange={e => { setText(e.target.value); setAnswer(''); setError('') }}
        placeholder={onMessage ? 'Cheer on your team…' : 'Ask about this match…'} />
    </label>
    {!onMessage && <Dictate value={text} disabled={loading}
      onText={transcript => { setText(transcript); setAnswer(''); setError('') }} />}
    <button disabled={loading || !text.trim()} className={button}>
      {onMessage ? loading ? 'Checking message…' : 'Send message' : loading ? 'Checking match data…' : 'Ask the match'}
    </button>
    {error && <p role="alert" className="text-rose-800">{error}</p>}
    {answer && <div className="rounded-xl bg-emerald-50 px-3 pt-3">
      <p role="status">{answer}</p>
      <Playback answer={answer} />
    </div>}
  </form>
}

type Props = { user?: User; id: string; status: string; messages: Message[]; chatState: string;
  addMessage: (message: Message) => void }

export function Community({ user, id, status, messages, chatState, addMessage }: Props) {
  const path = '/api/matches/' + id
  return <section id="fans" aria-label="Fan zone" className="mt-5 grid gap-5 md:grid-cols-[1.15fr_1fr]">
    <Card className="min-w-0 gap-3 p-5">
      <h2>Fan chat</h2>
      {status !== 'Live' && <p role="status" className="text-sm">{status} · Chat may be delayed</p>}
      {chatState ? <p role="status">{chatState}</p> : !messages.length && <p className="empty">No messages yet. Start the conversation.</p>}
      <ol aria-label="Latest messages first" aria-live="polite" aria-relevant="additions"
        className="grow max-h-64 overflow-auto text-sm" tabIndex={0}>
        {messages.slice().reverse().map(m => <li key={m.id} className="mb-2 rounded-xl bg-slate-50 px-3 py-2 wrap-anywhere">
          <strong className="text-teal-800">{m.name}</strong> <time className="text-xs text-slate-600" dateTime={m.createdAt}>
            {new Date(m.createdAt).toLocaleTimeString()}</time>
          <p>{m.text}</p>
        </li>)}
      </ol>
      {user ? <Composer path={path + '/chat'} onMessage={addMessage} /> :
        <p><a className="font-bold underline" href="/login">Log in</a> to join the conversation.</p>}
      <p className="text-xs text-slate-600">AI checks messages before posting. Keep it respectful.</p>
    </Card>
    <Card className="min-w-0 gap-3 p-5">
      <h2>Ask the match</h2>
      <p className="text-sm text-slate-600">AI answers from the recorded scorecard. Choose a question or write your own.</p>
      <Composer path={path + '/ask'} />
    </Card>
  </section>
}
