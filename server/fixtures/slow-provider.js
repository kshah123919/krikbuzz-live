// Only for test child processes. Forward loopback calls to the actual API.
import { setTimeout as wait } from 'node:timers/promises'

let throttle = process.env.TEST_THROTTLE === "true"
let rejectBatch = process.env.TEST_REJECT_BATCH === 'true'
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
  if (deliveries && rejectBatch) {
    rejectBatch = false
    return Response.json({ error: { code: 'json_validate_failed' } }, { status: 400 })
  }
  const format = JSON.parse(options.body).response_format
  const keys = deliveries && format.type === 'json_object' && messages[0].content.includes('ball_')
    ? deliveries.map(d => 'ball_' + d.context.seq) : format.json_schema?.schema.required
  if (keys?.includes('batting')) return Response.json({ choices: [{ message: { content: JSON.stringify({ batting: 'batting0', bowling: 'bowling0', match: 'match0' }) } }] })
  if (deliveries && keys?.every(key => key.startsWith('ball_'))) {
    const content = JSON.stringify(Object.fromEntries(keys.map(key => [key, 'start0_end0'])))
    return Response.json({ usage: { total_tokens: 300 }, choices: [{ message: { content } }] })
  }
  await wait(text ? 150 : 3200)
  const content = JSON.stringify(text ? { verdict: text.includes('idiot') ? 'block' : 'allow' }
    : question ? { choice: 'answer0' } : { lines: deliveries.map(d => ({ seq: String(d.context.seq), opening: 'start0', ending: 'end0' })) })
  return Response.json({ usage: { total_tokens: 300 }, choices: [{ message: { content } }] })
}
