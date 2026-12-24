// Loaded only in the benchmark child process via --import.
import { setTimeout as wait } from 'node:timers/promises'

globalThis.fetch = async (url, options) => {
  if (url !== 'https://api.groq.com/openai/v1/chat/completions') throw new Error('Unexpected request')
  const { messages } = JSON.parse(options.body)
  const { text } = JSON.parse(messages[1].content)
  await wait(text ? 150 : 3200)
  const content = JSON.stringify(text ? { verdict: 'allow' } : { opening: 'start0', ending: 'end0' })
  return Response.json({ choices: [{ message: { content } }] })
}
