// Only for test child processes. Forward loopback calls to the actual API.
import { setTimeout as wait } from 'node:timers/promises'

let throttle = process.env.TEST_THROTTLE === "true"
const realFetch = globalThis.fetch
globalThis.fetch = async (url, options) => {
  if (url.startsWith('http://127.0.0.1:')) return realFetch(url, options)
  if (url !== 'https://api.groq.com/openai/v1/chat/completions') throw new Error('Unexpected request')
  const { messages } = JSON.parse(options.body)
  const { text, question, deliveries } = JSON.parse(messages[1].content)
  if (!text && !question && throttle) {
    throttle = false
    return new Response(null, { status: 429, headers: { 'retry-after': '6' } })
  }
  await wait(text ? 150 : 3200)
  const content = JSON.stringify(text ? { verdict: text.includes('idiot') ? 'block' : 'allow' }
    : question ? { choice: 'answer0' } : Object.fromEntries(deliveries.map(d => ["seq" + d.context.seq, { opening: "start0", ending: "end0" }])))
  return Response.json({ choices: [{ message: { content } }] })
}
