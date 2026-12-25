import { apiFetch } from './transport'
import { useEffect, useState, type FormEvent } from 'react'

export type User = { id: string; name: string; email: string; role: 'admin' | 'fan' }
const key = 'krikbuzz.session'
const action = 'rounded-lg bg-primary px-4 py-2 text-white font-semibold hover:brightness-90 disabled:opacity-60'

async function profile(token: string, signal: AbortSignal): Promise<User> {
  const response = await apiFetch('/api/auth/me', {
    headers: { Authorization: 'Bearer ' + token }, signal
  })
  if (!response.ok) throw new Error()
  return (await response.json()).user
}

export function fanHeaders() {
  return { Authorization: 'Bearer ' + sessionStorage.getItem(key) }
}

export function Account({ onUser }: { onUser: (user: User | undefined) => void }) {
  const [user, setUser] = useState<User>()
  useEffect(() => onUser(user), [user, onUser])
  const [notice, setNotice] = useState('')

  function clearSession(message: string) {
    sessionStorage.removeItem(key)
    setUser(undefined)
    setNotice(message)
  }

  useEffect(() => {
    const token = sessionStorage.getItem(key)
    if (!token) return
    const controller = new AbortController()
    async function restore(token: string) {
      try {
        const restored = await profile(token, controller.signal)
        if (!controller.signal.aborted && sessionStorage.getItem(key) === token) setUser(restored)
      } catch {
        if (!controller.signal.aborted && sessionStorage.getItem(key) === token) clearSession('Please log in again.')
      }
    }
    restore(token)
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!user) return
    // The browser uses exp only to clear the display. The API verifies the token.
    const payload = sessionStorage.getItem(key)!.split('.')[1]
    const { exp } = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
    const timer = window.setTimeout(() => clearSession('Session expired.'), exp * 1000 - Date.now())
    return () => clearTimeout(timer)
  }, [user])

  return <nav aria-label="Account" className="flex flex-wrap items-center gap-3 text-sm">
    {notice && <span role="status">{notice}</span>}
    {user ? <>
      <span className="break-all font-semibold">{user.name} · <span className="capitalize text-primary">{user.role}</span></span>
      <button onClick={() => { clearSession(''); window.location.replace('/login') }} className="underline">Log out</button>
    </> : <>
      <a href="/login" className="font-semibold hover:underline">Log in</a>
      <a href="/signup" className={action}>Sign up</a>
    </>}
  </nav>
}

export function AuthPage({ signup, checkSession = false }: { signup: boolean; checkSession?: boolean }) {
  useEffect(() => {
    if (!checkSession) return
    const token = sessionStorage.getItem(key)
    if (!token) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
    profile(token, signal).then(() => {
      if (!signal.aborted && sessionStorage.getItem(key) === token) window.location.replace('/dashboard')
    }).catch(() => {
      // Keep the login form available if the saved session cannot be verified.
    })
    return () => controller.abort()
  }, [checkSession])


  const [pending, setPending] = useState(false)
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState('')
  const title = signup ? 'Create your account' : 'Welcome back'
  useEffect(() => { document.title = title + ' · Krikbuzz Live' }, [title])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = Object.fromEntries(new FormData(form))
    const password = String(fields.password)
    if (signup && !String(fields.name).trim()) return setError('Enter your name.')
    if (!password.trim() || new TextEncoder().encode(password).length > 72) {
      return setError('Use a nonblank password of at most 72 bytes.')
    }
    setPending(true)
    setError('')
    try {
      const response = await apiFetch(signup ? '/api/auth/signup' : '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields), signal: AbortSignal.timeout(12000)
      })
      const data = await response.json()
      if (!response.ok) return setError(data.error || 'Please try again.')
      sessionStorage.setItem(key, data.token)
      window.location.replace('/dashboard')
    } catch {
      setError('Could not sign in. Check your connection and try again.')
    } finally {
      setPending(false)
    }
  }

  return <main className="grid min-h-dvh grid-rows-[auto_1fr] bg-white lg:grid-cols-2 lg:grid-rows-1">
    <section className="relative flex flex-col overflow-hidden bg-[#083e38] px-6 py-5 text-white lg:p-14">
      <a href="/" className="flex w-fit items-center gap-3 text-xl font-black tracking-tight">
        <svg viewBox="0 0 32 32" width="32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#bcf87c"/>
          <path d="M4 6Q19 12 26 28M6 4Q21 10 28 26" fill="none" stroke="#083e38" strokeDasharray="3 1"/>
        </svg>Krikbuzz Live
      </a>
      <div className="hidden grow flex-col justify-center lg:flex">
        <p className="mt-10 text-5xl font-black leading-tight tracking-tight xl:text-6xl">
          Every ball.<br/><span className="text-[#bcf87c]">Every over.</span>
        </p>
        <img src="/crease.svg" alt="" className="mx-auto w-full max-w-lg"/>
      </div>
    </section>
    <section className="flex items-center justify-center px-6 py-10">
      <div className="w-full max-w-sm">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
        <p className="mt-3 text-slate-600">{signup ? 'Join Krikbuzz Live as a cricket fan.' : 'Log in to your Krikbuzz Live account.'}</p>
        <form onSubmit={submit} className="mt-8 grid gap-5 text-sm font-semibold [&_input]:mt-2 [&_input]:block [&_input]:w-full [&_input]:rounded-lg [&_input]:border [&_input]:border-slate-300 [&_input]:p-3 [&_input]:text-base [&_input]:font-normal">
          {signup && <label>Name<input required name="name" autoComplete="name" maxLength={60}/></label>}
          <label>Email<input type="email" required name="email" autoComplete="email" maxLength={254}/></label>
          <div>
            <label htmlFor="password">Password</label>
            <div className="relative">
              <input id="password" type={visible ? 'text' : 'password'} name="password" required minLength={8}
                style={{ paddingRight: '4.5rem' }} aria-describedby={signup ? 'hint' : undefined}
                autoComplete={signup ? 'new-password' : 'current-password'}/>
              <button type="button" className="absolute inset-y-0 right-0 px-4 text-primary"
                aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>
                {visible ? 'Hide' : 'Show'}
              </button>
            </div>
            {signup && <p id="hint" className="mt-2 text-xs font-normal text-slate-600">At least 8 characters, up to 72 bytes.</p>}
          </div>
          {error && <p role="alert" className="text-rose-700">{error}</p>}
          <button disabled={pending} aria-busy={pending} className={action + ' min-h-12 text-base'}>
            {pending ? 'Please wait…' : signup ? 'Sign up' : 'Log in'}
          </button>
        </form>
        <p className="mt-6 text-center text-sm">{signup ? 'Already registered?' : 'New to Krikbuzz Live?'}{' '}
          <a className="font-bold text-primary underline" href={signup ? '/login' : '/signup'}>{signup ? 'Log in' : 'Sign up'}</a>
        </p>
        <a className="mt-8 block border-t pt-6 text-center text-sm font-semibold text-slate-600 hover:underline" href="/dashboard">Continue as guest <span aria-hidden="true">→</span></a>
      </div>
    </section>
  </main>
}
