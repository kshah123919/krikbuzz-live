// Optional Playwright check. Only provider responses are simulated.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { setTimeout: wait } = require('node:timers/promises')
const mongoose = require('mongoose')
const db = 'browser_' + randomUUID().replaceAll('-', '')
const url = 'mongodb://127.0.0.1:27017/' + db
const root = 'http://localhost:5173'
const path = root + '/api/matches/demo'
const env = {
  PATH: process.env.PATH, PORT: '3000', MONGODB_URI: url, JWT_SECRET: randomUUID(),
  AI_PROVIDER: 'groq', AI_FALLBACK_PROVIDER: '', GROQ_API_KEY: 'fixture',
  TEST_REJECT_BATCH: 'true', COMMENTARY_BATCH_SIZE: '3'
}
const children = []
function launch(...args) {
  const child = spawn(process.execPath, args, { env, stdio: 'inherit' })
  children.push(child)
  return child
}
async function ready(child, endpoint) {
  for (let i = 0; i < 60 && child.exitCode === null; i++) {
    await wait(200)
    if (await fetch(endpoint).then(r => r.ok, () => false)) {
      await wait(200)
      if (child.exitCode === null) return
    }
  }
  throw Error('Check MongoDB and free ports 3000 and 5173')
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode) return
  const done = new Promise(resolve => child.once('exit', resolve))
  child.kill()
  await done
}
async function backend() {
  const api = launch('--import', './server/fixtures/slow-provider.js', 'server/src/index.js')
  await ready(api, 'http://127.0.0.1:3000/api/health')
  return api
}
const button = (page, name) => page.getByRole('button', { name, exact: true }).click()
const visible = (page, text) => page.getByText(text, { exact: true }).first().waitFor()
async function enter(page, name, email, password) {
  if (name) {
    await page.goto(root + '/signup')
    await page.locator('[name=name]').fill(name)
  }
  await page.locator('[name=email]').fill(email)
  await page.locator('#password').fill(password)
  await page.keyboard.press('Enter')
  await page.waitForURL(root + '/dashboard')
  await visible(page, '● Live')
  await visible(page, 'Log out')
}
async function send(page, text) {
  await page.getByLabel('Your message').fill(text)
  await button(page, 'Send message')
}
async function layout(page, width) {
  await page.setViewportSize({ width, height: 880 })
  await page.evaluate(() => window.scrollTo(0, 0))
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (process.env.SCREENSHOTS) await page.screenshot({
    path: process.env.SCREENSHOTS + '/p7-' + width + '.png', fullPage: true
  })
}
async function run(browser) {
  let api = await backend()
  await ready(launch('node_modules/vite/bin/vite.js', 'client', '--port', '5173', '--strictPort'), root)
  const a = await browser.newPage()
  const b = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const frames = []
  const errors = []
  for (const page of [a, b]) page.on('pageerror', e => errors.push(e.message))
  await a.goto(root)
  await visible(a, 'Welcome back')
  assert.equal(await a.getByText('Ball by ball').count(), 0)
  await a.getByText('Continue as guest').press('Enter')
  await visible(a, 'Log in to predict')
  assert.equal((await a.request.post(path + '/chat')).status(), 401)
  const email = randomUUID() + '@example.org'
  const password = randomUUID()
  await enter(a, 'Asha', email, password)
  await button(a, 'Log out')
  await a.waitForURL(root + '/login')
  a.on('websocket', ws => {
    if (ws.url().includes('/ws?matchId=')) ws.on('framereceived', ({ payload }) => frames.push(JSON.parse(payload)))
  })
  await Promise.all([enter(a, null, email, password), enter(b, 'Ravi', randomUUID() + '@example.org', randomUUID())])
  const token = page => page.evaluate(() => sessionStorage.getItem('krikbuzz.session'))
  const post = async (page, route, data) => page.request.post(path + route, {
    headers: { Authorization: 'Bearer ' + await token(page) }, data
  })
  assert.equal((await post(a, '/simulate', {})).status(), 403)
  await a.locator('ol[aria-label="Latest deliveries first"] li').first().waitFor()
  await button(a, '6-10')
  const submitted = a.waitForResponse(r => r.url().endsWith('/predictions') && r.request().method() === 'POST')
  await button(a, 'Submit Prediction')
  const { prediction } = await (await submitted).json()
  assert.equal(prediction.bucket, '6-10')
  await send(a, 'Great innings!')
  await visible(b, 'Great innings!')
  await send(b, 'What a match!')
  await visible(a, 'What a match!')
  await send(a, 'You idiot')
  await visible(a, /Message blocked/)
  for (let n = 0; n < 3; n++) assert.equal((await post(a, '/chat', { text: '' })).status(), 400)
  assert.equal((await post(a, '/chat', { text: 'Too fast' })).status(), 429)
  assert.equal(await b.getByText('You idiot').count(), 0)
  await a.getByLabel('Your message').fill('')
  await button(a, 'How many boundaries have been scored?')
  await button(a, 'Ask the match')
  const answer = await a.getByText(/Ball #/).first().innerText()
  const seq = Number(answer.match(/Ball #(\d+)/)[1])
  const history = async () => (await (await a.request.get(path + '/balls?since=0')).json()).balls
  const count = (await history()).filter(x => x.seq <= seq && ['4','6'].includes(x.outcome)).length
  assert.ok(answer.includes('— ' + count + '.'))
  await visible(a, /^AI ·/)
  assert.ok((await history()).slice(0,3).every(x => x.commentaryStatus === 'ready'))
  await visible(a, /Locked · Over/)
  const { cycle, innings, over, bucket } = prediction
  assert.equal((await post(b, '/predictions', { cycle, innings, over, bucket })).status(), 409)
  await a.getByText(/Settled ·/).waitFor({ timeout: 60000 })
  await b.getByRole('rowheader', { name: /Asha/ }).waitFor()
  const runs = (await history()).filter(x => x.over === over).reduce((sum, x) => sum + x.runs, 0)
  await visible(a, 'Settled · ' + runs + ' runs · +' + (runs >= 6 && runs <= 10 ? 10 : 3) + ' points')
  for (const width of [1280, 768]) await layout(a, width)
  for (const width of [390, 320]) await layout(b, width)
  const last = () => frames.filter(e => e.type === 'ball').at(-1).seq
  const before = last()
  await stop(api)
  api = await backend()
  await visible(a, '● Live')
  await wait(5000)
  assert.ok(last() > before)
  const balls = frames.filter(e => e.type === 'ball')
  balls.forEach((ball, i) => assert.equal(ball.seq, balls[0].seq + i))
  for (const type of ['leaderboard', 'chat', 'commentary']) assert.ok(frames.some(e => e.type === type))
  await b.reload()
  await visible(b, 'Great innings!')
  assert.equal(await b.getByText('Great innings!').count(), 1)
  assert.deepEqual(errors, [])
  console.log('Chromium passed, ordered ball frames', balls.length)
}
;(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  try {
    if (process.argv.includes('--codespaces')) {
      Object.assign(env, {
        CODESPACES: 'true', CODESPACE_NAME: 'krik-check',
        GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: 'example.invalid'
      })
      await backend()
      await ready(launch('node_modules/vite/bin/vite.js', 'client', '--port', '5173', '--strictPort'), root)
      const page = await browser.newPage()
      const balls = []
      page.on('websocket', ws => {
        if (!ws.url().includes('/ws?matchId=')) return
        ws.on('framereceived', ({ payload }) => {
          const event = JSON.parse(payload)
          if (event.type === 'ball') balls.push(event.seq)
        })
      })
      await page.goto(root + '/dashboard')
      assert.equal(await page.locator('link[rel=manifest]').count(), 0)
      await page.getByText('● Live', { exact: true }).waitFor({ timeout: 10000 })
      await wait(3000)
      assert.ok(balls.length >= 2)
      balls.forEach((seq, i) => assert.equal(seq, balls[0] + i))
      console.log('Chromium loopback with Codespaces metadata, ordered WS deliveries', balls)
    } else if (process.argv.includes('--bonus')) {
      const { ensureDemo, appendDelivery } = await import('../server/src/store.js')
      await mongoose.connect(url)
      const match = await ensureDemo()
      await appendDelivery(match, 6)
      for (let i = 0; i < 10; i++) await appendDelivery(match, 'wicket')
      await mongoose.disconnect()
      await backend()
      await ready(launch('node_modules/vite/bin/vite.js', 'preview', 'client', '--port', '5173', '--strictPort'), root)
      await require('./bonus-check.cjs')(browser, root)
    } else await run(browser)
  } finally {
    await browser.close()
    await Promise.all(children.map(stop))
    await mongoose.connect(url, { serverSelectionTimeoutMS: 3000 })
    if (mongoose.connection.name === db) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  }
})().catch(error => { console.error(error); process.exitCode = 1 })
