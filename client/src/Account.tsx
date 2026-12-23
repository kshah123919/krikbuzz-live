import { useEffect, useRef, useState, type FormEvent } from 'react'

type User = { id: string; name: string; email: string; role: 'admin' | 'fan' }
const key = 'krikbuzz.session'
const action = 'rounded-lg bg-primary px-4 py-2 text-white font-semibold hover:brightness-90 disabled:opacity-60'

export function Account() {
  const dialog = useRef<HTMLDialogElement>(null)
  const [signup, setSignup] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [user, setUser] = useState<User>()
  const [notice, setNotice] = useState('')

  function logout(message = '') {
    sessionStorage.removeItem(key)
    setUser(undefined)
    setNotice(message)
  }

  useEffect(() => {
    const token = sessionStorage.getItem(key)
    if (!token) return
    const controller = new AbortController()
    async function restore() {
      try {
        const response = await fetch('/api/auth/me', {
          headers: { Authorization: 'Bearer ' + token }, signal: controller.signal
        })
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (!controller.signal.aborted && sessionStorage.getItem(key) === token) setUser(data.user)
      } catch {
        if (!controller.signal.aborted && sessionStorage.getItem(key) === token) logout('Please log in again.')
      }
    }
    restore()
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!user) return
    // The browser uses exp only to clear the display. The API verifies the token.
    const payload = sessionStorage.getItem(key)!.split('.')[1]
    const { exp } = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
    const timer = window.setTimeout(() => logout('Session expired.'), exp * 1000 - Date.now())
    return () => clearTimeout(timer)
  }, [user])

  function open(create: boolean) {
    setSignup(create)
    setError('')
    setNotice('')
    dialog.current?.showModal()
  }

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
      const response = await fetch(signup ? '/api/auth/signup' : '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields), signal: AbortSignal.timeout(12000)
      })
      const data = await response.json()
      if (!response.ok) return setError(data.error || 'Please try again.')
      sessionStorage.setItem(key, data.token)
      setUser(data.user)
      dialog.current?.close()
    } catch {
      setError('Could not sign in. Check your connection and try again.')
    } finally {
      setPending(false)
    }
  }

  return <nav aria-label="Account" className="flex flex-wrap items-center gap-3 text-sm">
    {notice && <span role="status">{notice}</span>}
    {user ? <>
      <span className="break-all font-semibold">{user.name} · <span className="capitalize text-primary">{user.role}</span></span>
      <button onClick={() => logout()} className="underline">Log out</button>
    </> : <>
      <button onClick={() => open(false)} className="font-semibold hover:underline">Log in</button>
      <button onClick={() => open(true)} className={action}>Sign up</button>
    </>}
    <dialog ref={dialog} aria-labelledby="account-title" onClose={() => dialog.current?.querySelector('form')?.reset()}
      onCancel={event => { if (pending) event.preventDefault() }}
      className="m-auto w-[min(26rem,92vw)] rounded-2xl bg-card p-6 text-foreground shadow-xl backdrop:bg-teal-950/55 sm:p-8">
      <div className="flex items-center justify-between">
        <span className="font-bold text-primary">Krikbuzz Live</span>
        <button disabled={pending} aria-label="Close" className="size-9 text-2xl" onClick={() => dialog.current?.close()}>×</button>
      </div>
      <h2 id="account-title" className="my-4 text-2xl">{signup ? 'Create a fan account' : 'Welcome back'}</h2>
      <form key={String(signup)} onSubmit={submit} className="grid gap-4 [&_input]:mt-1 [&_input]:block [&_input]:w-full [&_input]:rounded-lg [&_input]:border [&_input]:p-3 [&_input]:text-base">
        {signup && <label>Name<input required name="name" autoComplete="name" maxLength={60} /></label>}
        <label>Email<input type="email" required name="email" autoComplete="email" maxLength={254} /></label>
        <label>Password<input type="password" name="password" required minLength={8}
          autoComplete={signup ? 'new-password' : 'current-password'} />
          {signup && <span className="text-xs text-slate-600">At least 8 characters, up to 72 bytes.</span>}
        </label>
        {error && <p role="alert" className="text-rose-700">{error}</p>}
        <button disabled={pending} className={action}>{pending ? 'Please wait…' : signup ? 'Sign up' : 'Log in'}</button>
      </form>
      <button disabled={pending} className="mt-5 text-primary underline" onClick={() => open(!signup)}>
        {signup ? 'Already registered? Log in' : 'New here? Sign up'}
      </button>
    </dialog>
  </nav>
}
