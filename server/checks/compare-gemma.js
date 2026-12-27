// Explicit free-tier smoke test. No application database or running writer.
import { setTimeout as wait } from 'node:timers/promises'
import { createAI } from '../src/ai.js'
import { describe } from '../src/commentary.js'
import { gemmaModels, readConfig } from '../src/config.js'
import { deliver, initialState, teams } from '../src/cricket.js'
import { highlights } from '../src/summaries.js'

const env = { ...process.env, NODE_ENV: 'test', GEMMA_FALLBACK_MODEL: '' }
if (env.AI_BACKGROUND_PROVIDER !== 'gemma') throw new Error('Set AI_BACKGROUND_PROVIDER=gemma')
const configs = gemmaModels.map(GEMMA_MODEL => readConfig({ ...env, GEMMA_MODEL }))

// Both models see exactly the same two five-ball batches and final facts.
let state = initialState(teams)
const balls = Array.from({ length: 120 }, (_, index) => {
  const step = deliver(teams, state, [0, 1, 2, 4, 6, 1][index % 6])
  state = step.state
  return { ...step.ball, state, seq: index + 1 }
})

async function compare(config) {
  const model = config.GEMMA_MODEL
  const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/' + model
  const statuses = []
  const ai = createAI(config, async (url, options) => {
    if (url !== endpoint + ':generateContent') throw new Error('Unexpected comparison target')
    const response = await fetch(url, options)
    statuses.push(response.status)
    return response
  })
  let ready = 0
  let recap = 0
  const elapsedMs = []
  try {
    const metadata = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'x-goog-api-key': config.GEMINI_API_KEY } })
    console.log(model, 'discovery HTTP', metadata.status)
    if (!metadata.ok || !(await metadata.json()).supportedGenerationMethods?.includes('generateContent')) {
      process.exitCode = 1
      return { stop: metadata.status === 429 }
    }
    for (const batch of [balls.slice(0, 5), balls.slice(-5), null]) {
      const start = Date.now()
      try {
        if (batch) ready += (await describe(ai, batch, false)).size
        else recap = (await highlights(ai, balls.at(-1))).length
      } catch (error) {
        console.warn(model, batch ? 'commentary' : 'summary', error.reason ?? 'invalid_output')
      }
      elapsedMs.push(Date.now() - start)
      if (ai.usage.rateLimits) break
    }
    if (ready !== 10 || recap !== 3 || ai.usage.rateLimits) process.exitCode = 1
    return { stop: ai.usage.rateLimits > 0, used: true }
  } catch (error) {
    console.error(model, 'discovery failed', error.cause?.code ?? error.name)
    process.exitCode = 1
    return { stop: false, used: statuses.length > 0 }
  } finally {
    ai.close()
    console.log(JSON.stringify({ model, ready, expected: 10, recap, statuses, elapsedMs, usage: ai.usage }))
  }
}

for (const config of configs) {
  // The two models may share a project window. Never switch on a 429.
  const result = await compare(config)
  if (result.stop) break
  if (config === configs[0] && result.used) await wait(60000)
}
