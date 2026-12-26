// Called by browser-check.cjs --bonus against the actual production bundle.
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')

module.exports = async function checkBonus(browser, root) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const sequences = []
  page.on('websocket', socket => {
    if (!socket.url().includes('/ws?')) return
    socket.on('framereceived', ({ payload }) => {
      const event = JSON.parse(payload)
      if (event.type === 'ball') sequences.push(event.seq)
    })
  })
  await page.addInitScript(() => {
    window.SpeechRecognition = class {
      abort() {}
      start() {
        setTimeout(() => window.blockMic ? this.onerror({ error: 'not-allowed' }) :
          this.onresult({ results: [[{ transcript: 'How many boundaries have been scored?' }]] }), 100)
      }
    }
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
    Object.defineProperty(window, 'speechSynthesis', {
      value: { speak: voice => { window.spoken = voice.text }, cancel: () => { window.spoken = '' } }
    })
  })
  const click = name => page.getByRole('button', { name, exact: true }).click()
  const live = () => page.getByText('● Live', { exact: true }).waitFor()
  await page.goto(root + '/dashboard')
  await live()
  const recap = page.locator("section").filter({ hasText: "Match 1 · Innings 1" }).last()
  await recap.getByText(/Avi Sen scored 6/).waitFor()
  assert.equal(await recap.locator("li").count(), 3)
  assert.match(await recap.innerText(), /Target 7/)
  console.log("PASS mobile grounded three-highlight recap with fixture AI")
  await page.waitForFunction(() => navigator.serviceWorker.controller)
  await page.evaluate(() => { window.blockMic = true })
  await click('Use microphone')
  await page.getByText(/Microphone blocked/).waitFor()
  await page.evaluate(() => { window.blockMic = false })
  await click('Use microphone')
  await page.waitForFunction(() => document.querySelector('textarea[placeholder="Ask about this match…"]').value.startsWith('How many'))
  const request = page.waitForRequest(r => r.url().endsWith('/ask'))
  await click('Ask the match')
  assert.equal((await request).postDataJSON().question, 'How many boundaries have been scored?')
  await click('Read answer aloud')
  assert.match(await page.evaluate(() => window.spoken), /Ball #/)
  await click('Stop playback')
  assert.equal(await page.evaluate(() => window.spoken), '')
  if (process.env.SCREENSHOTS) {
    await page.locator('#fans [data-slot]').last().screenshot({ path: process.env.SCREENSHOTS + '/voice.png' })
  }
  const fallback = await browser.newPage()
  await fallback.addInitScript(() => { window.SpeechRecognition = window.webkitSpeechRecognition = undefined })
  await fallback.goto(root + '/dashboard')
  await fallback.getByText(/Voice input unavailable/).waitFor()
  await fallback.getByLabel('Your question').fill('Who is the top scorer?')
  await fallback.getByRole('button', { name: 'Ask the match', exact: true }).click()
  await fallback.getByText(/Ball #/).first().waitFor()
  await fallback.close()
  console.log('PASS recognition and playback fixtures, denied microphone, unsupported browser and typed Ask')

  const score = () => page.locator('.score-hero strong').first().innerText()
  await context.setOffline(true)
  await page.getByText('● Offline', { exact: true }).waitFor()
  const before = await score()
  const cursor = sequences.at(-1)
  await page.reload()
  await page.getByText('● Offline', { exact: true }).waitFor()
  await page.locator('time').waitFor()
  await page.evaluate(() => window.scrollTo(0, 0))
  assert.equal(await score(), before)
  assert.equal(await page.getByText('● Live', { exact: true }).count(), 0)
  if (process.env.SCREENSHOTS) await page.screenshot({ path: process.env.SCREENSHOTS + '/offline.png' })
  const entries = await page.evaluate(async () => {
    const results = []
    for (const key of await caches.keys()) {
      for (const req of await (await caches.open(key)).keys()) results.push(new URL(req.url).pathname)
    }
    return results
  })
  assert.ok(entries.includes('/manifest.webmanifest') && entries.includes('/icon-512.png'))
  assert.ok(entries.every(entry => !entry.includes('/api/') && !entry.includes('/auth')))
  await wait(5600)
  assert.equal(await score(), before)
  await context.setOffline(false)
  await live()
  await wait(3000)
  assert.ok(sequences.at(-1) >= cursor + 2)
  sequences.forEach((seq, i) => assert.equal(seq, sequences[0] + i))
  assert.deepEqual(errors, [])
  console.log('PASS production worker, offline reload, public assets only and ordered recovery', sequences)
  // Exercise the installed worker with a simulated delivery, without contacting a gateway.
  await context.grantPermissions(['notifications'], { origin: root })
  const worker = context.serviceWorkers()[0]
  await worker.evaluate(async () => {
    const data = JSON.stringify({ seq: 42, body: 'Test wicket' })
    for (let i = 0; i < 2; i++) {
      const event = new PushEvent('push', { data })
      let complete
      Object.defineProperty(event, 'waitUntil', { value: promise => { complete = promise } })
      self.dispatchEvent(event)
      await complete
    }
  })
  const tags = await page.evaluate(async () => {
    const messages = await (await navigator.serviceWorker.ready).getNotifications()
    messages.forEach(message => message.close())
    return messages.map(message => message.tag)
  })
  assert.deepEqual(tags, ['demo-wicket-42'])
  console.log('PASS simulated push handled by worker, matching notification tags coalesced')
  await context.close()

  // Isolate browser permission/subscription controls from any external push provider.
  const fan = await browser.newPage()
  const { randomUUID } = require('node:crypto')
  const { publicKey } = require('web-push').generateVAPIDKeys()
  const methods = []
  await fan.route('**/api/matches/demo/wickets', async route => {
    const request = route.request()
    assert.ok(request.headers().authorization?.startsWith('Bearer '))
    methods.push(request.method())
    if (request.method() === 'GET') return route.fulfill({ json: { publicKey } })
    return route.fulfill({ status: 204 })
  })
  await fan.addInitScript(() => {
    window.permissionRequests = 0
    Notification.requestPermission = async () => ++window.permissionRequests === 1 ? 'denied' : 'granted'
    let subscription = null
    PushManager.prototype.getSubscription = async () => subscription
    PushManager.prototype.subscribe = async options => {
      if (!options.userVisibleOnly || options.applicationServerKey.length !== 65) throw new Error('Bad push options')
      subscription = { endpoint: 'https://example.invalid', unsubscribe: async () => { subscription = null } }
      return subscription
    }
  })
  await fan.goto(root + '/signup')
  await fan.locator('[name=name]').fill('Test Fan')
  await fan.locator('[name=email]').fill(randomUUID() + '@example.org')
  await fan.locator('#password').fill(randomUUID())
  await fan.keyboard.press('Enter')
  const enable = fan.getByRole('button', { name: 'Enable wicket alerts' })
  await enable.waitFor()
  assert.equal(await fan.evaluate(() => window.permissionRequests), 0)
  await enable.click()
  await fan.getByText(/Notifications are off/).waitFor()
  await enable.click()
  await fan.getByRole('button', { name: 'Disable wicket alerts' }).click()
  await fan.getByText('Wicket alerts disabled.').waitFor()
  assert.deepEqual(methods, ['GET', 'POST', 'DELETE'])
  assert.ok(await fan.evaluate(async () => {
    const token = sessionStorage.getItem('krikbuzz.session')
    if (!token || JSON.stringify(localStorage).includes(token)) return false
    for (const name of await caches.keys()) {
      const requests = await (await caches.open(name)).keys()
      if (requests.some(req => req.headers.has('Authorization') || req.url.includes('/api/'))) return false
    }
    return true
  }))
  console.log('PASS simulated permission refusal, opt-in, opt-out and private cache exclusion')
  await fan.close()
}
