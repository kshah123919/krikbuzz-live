import { useEffect, useRef, useState } from 'react'

// Web Speech recognition is still prefixed in several browsers.
type Recognition = {
  lang: string
  start(): void
  abort(): void
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void
  onerror: (event: { error: string }) => void
  onend: () => void
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition
  webkitSpeechRecognition?: new () => Recognition
}

export function voiceError(code: string) {
  if (['not-allowed', 'service-not-allowed'].includes(code)) return 'Microphone blocked. Allow access in site settings or type your question.'
  if (code === 'audio-capture') return 'No microphone available. Type your question instead.'
  if (code === 'no-speech') return 'No speech detected. Try again or type your question.'
  return 'Voice input failed. Try again or type your question.'
}

export function Dictate({ onText, disabled, value }: { value?: string; onText: (text: string) => void; disabled: boolean }) {
  const browser = globalThis.window as SpeechWindow | undefined
  const Recognizer = browser?.SpeechRecognition ?? browser?.webkitSpeechRecognition
  const current = useRef<Recognition | null>(null)
  const [listening, setListening] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => () => {
    const mic = current.current
    current.current = null
    mic?.abort()
  }, [])

  // Editing or submitting while the recognizer is active wins over a late result.
  useEffect(() => {
    const mic = current.current
    if (mic) {
      current.current = null
      mic.abort()
      setListening(false)
    }
    if (disabled) setNotice('')
  }, [disabled, value])

  if (!Recognizer) return <p className="text-xs text-slate-600">Voice input unavailable in this browser. Type a question instead.</p>
  function toggle() {
    if (!Recognizer) return
    if (current.current) {
      const mic = current.current
      current.current = null
      setListening(false)
      setNotice('')
      mic.abort()
      return
    }
    try {
      const mic = new Recognizer()
      current.current = mic
      mic.lang = 'en-IN'
      function finish(message: string) {
        if (current.current !== mic) return
        current.current = null
        setListening(false)
        setNotice(message)
      }
      mic.onerror = e => finish(voiceError(e.error))
      mic.onend = () => finish(voiceError('no-speech'))
      mic.onresult = e => {
        if (current.current !== mic) return
        const text = e.results[0]?.[0]?.transcript.trim()
        if (!text) return finish(voiceError('no-speech'))
        if (text.length > 300) return finish('Please ask a shorter question.')
        onText(text)
        finish('Review your question, then select Ask the match.')
      }
      setListening(true)
      setNotice('Listening…')
      mic.start()
    } catch {
      current.current = null
      setListening(false)
      setNotice(voiceError('start'))
    }
  }
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" disabled={disabled} aria-pressed={listening} onClick={toggle}
      className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-teal-300 px-3 font-semibold text-teal-900 aria-pressed:bg-teal-100">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8"/>
      </svg>{listening ? 'Cancel recording' : 'Use microphone'}
    </button>
    <span role="status" className="text-xs text-slate-600">{notice || 'Your browser may process speech online.'}</span>
  </div>
}

export function Playback({ answer }: { answer: string }) {
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  const utterance = useRef<SpeechSynthesisUtterance | null>(null)
  function stop() {
    if (!utterance.current) return
    utterance.current = null
    speechSynthesis.cancel()
  }
  useEffect(() => stop, [answer])
  if (!globalThis.speechSynthesis || !globalThis.SpeechSynthesisUtterance) return null
  function toggle() {
    if (playing) {
      stop()
      setPlaying(false)
      return
    }
    try {
      setFailed(false)
      const voice = new SpeechSynthesisUtterance(answer)
      utterance.current = voice
      voice.lang = 'en-IN'
      voice.onend = voice.onerror = (event: Event) => {
        if (utterance.current !== voice) return
        utterance.current = null
        setFailed(event.type === 'error')
        setPlaying(false)
      }
      setPlaying(true)
      speechSynthesis.speak(voice)
    } catch {
      setPlaying(false)
      setFailed(true)
    }
  }
  return <div>
    <button type="button" onClick={toggle} className="min-h-11 font-semibold text-teal-800 underline">
      {playing ? 'Stop playback' : 'Read answer aloud'}
    </button>
    {failed && <p role="status">Audio playback unavailable.</p>}
  </div>
}
