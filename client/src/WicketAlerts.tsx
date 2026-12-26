import { useEffect, useState } from 'react'
import { fanHeaders } from './Account'
import { apiFetch } from './transport'

const path = '/api/matches/demo/wickets'

export function WicketAlerts() {
  const [key, setKey] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator) ||
      !('PushManager' in window) || !('Notification' in window)) return
    const controller = new AbortController()
    async function inspect() {
      const response = await apiFetch(path, { headers: fanHeaders(), signal: controller.signal, cache: 'no-store' })
      if (!response.ok) return
      const { publicKey } = await response.json()
      if (!publicKey) return
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.getSubscription()
      if (controller.signal.aborted) return
      setKey(publicKey)
      setEnabled(!!subscription)
    }
    inspect().catch(() => { /* Optional capability. */ })
    return () => controller.abort()
  }, [])
  if (!key) return null

  async function toggle() {
    setBusy(true)
    setNotice('')
    let created: PushSubscription | undefined
    try {
      if (!enabled && await Notification.requestPermission() !== 'granted') {
        setNotice('Notifications are off. Check your site permissions.')
        return
      }
      const { pushManager } = await navigator.serviceWorker.ready
      let subscription = await pushManager.getSubscription()
      if (!subscription && !enabled) {
        const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
        created = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes })
        subscription = created
      }
      if (subscription) {
        const response = await apiFetch(path, {
          method: enabled ? 'DELETE' : 'POST',
          headers: { ...fanHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify(subscription), signal: AbortSignal.timeout(10000)
        })
        if (!response.ok) throw new Error()
        if (enabled) await subscription.unsubscribe()
      }
      setEnabled(!enabled)
      setNotice(enabled ? 'Wicket alerts disabled.' : 'Enabled on this device, even after logout.')
    } catch {
      await created?.unsubscribe().catch(() => false)
      setNotice('Could not update alerts. Check browser permissions and retry.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
    <button className="min-h-11 rounded-xl border bg-white px-3 font-semibold text-teal-900"
      disabled={busy} onClick={toggle}>{busy ? 'Updating…' : enabled ? 'Disable wicket alerts' : 'Enable wicket alerts'}</button>
    <span role="status">{notice || 'Device notifications for new wickets'}</span>
  </div>
}
