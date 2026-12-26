import WebSocket from 'ws'
import { localMongo } from './mongo.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, lstatSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { createConnection } from 'node:net'
import { readConfig } from '../server/src/config.js'

const children = []
let stopping = false

function stop(code = 0) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const child of children) child.kill('SIGTERM')
  setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    }
  }, 5000).unref()
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop())

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
}

async function waitForMongo(port) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (stopping) return
    const connected = await new Promise(resolve => {
      const socket = createConnection({ host: '127.0.0.1', port, timeout: 1000 })
      socket.once('connect', () => { socket.destroy(); resolve(true) })
      socket.once('timeout', () => socket.destroy())
      socket.once('error', () => resolve(false))
      socket.once('close', () => resolve(false))
    })
    if (connected) return
    await delay(500)
  }
  throw new Error('MongoDB did not open its local port. Check docker logs.')
}

async function configuration() {
  const exists = existsSync('.env')
  if (exists && !lstatSync('.env').isFile()) throw new Error('Expected a regular .env file.')
  const file = exists ? parseEnv(readFileSync('.env', 'utf8')) : {}
  const env = { ...file, ...process.env, NODE_ENV: 'development', PORT: '3000' }
  if (env.CODESPACES === 'true') {
    if (!env.CODESPACE_NAME || !env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN) {
      throw new Error('Missing Codespaces forwarding metadata.')
    }
    env.CLIENT_ORIGIN = 'https://' + env.CODESPACE_NAME + '-5173.' + env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
  } else env.CLIENT_ORIGIN = 'http://localhost:5173'

  env.JWT_SECRET ||= file.JWT_SECRET
  if (!env.JWT_SECRET) {
    execFileSync('git', ['check-ignore', '-q', '.env'])
    env.JWT_SECRET = randomBytes(32).toString('hex')
    if (exists) chmodSync('.env', 0o600)
    appendFileSync('.env', '\nJWT_SECRET=' + env.JWT_SECRET + '\n', { mode: 0o600 })
  }
  env.MONGODB_URI ||= file.MONGODB_URI
  if (!env.MONGODB_URI || /^mongodb:\/\/(127\.0\.0\.1|localhost):27017(\/|$)/.test(env.MONGODB_URI)) {
    const local = localMongo(docker)
    if (env.MONGODB_URI && new URL(local).port !== '27017') {
      throw new Error('The existing MongoDB container port differs from MONGODB_URI. Check the mapping.')
    }
    await waitForMongo(new URL(local).port)
    env.MONGODB_URI ||= local
  }
  return readConfig(env)
}

function launch(args, env) {
  if (stopping) return
  const child = spawn(process.execPath, args, { env, stdio: 'inherit' })
  children.push(child)
  child.on('error', () => stop(1))
  child.on('exit', () => stop(1))
}

async function ready(url, verify) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (stopping) return
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) })
      if (response.ok && await verify(response)) return
    } catch { /* Server still starting. */ }
    await delay(500)
  }
  throw new Error('Timed out waiting for ' + url)
}

async function checkStream(origin) {
  const { matches } = await (await fetch('http://127.0.0.1:5173/api/matches', {
    signal: AbortSignal.timeout(5000)
  })).json()
  const { seq } = matches.find(match => match.id === 'demo')
  await new Promise((resolve, reject) => {
    const socket = new WebSocket('ws://127.0.0.1:5173/ws?matchId=demo&since=' + seq, {
      origin, headers: { Host: new URL(origin).host }, handshakeTimeout: 5000
    })
    const timeout = setTimeout(() => socket.terminate(), 12000)
    socket.on('error', reject)
    socket.once('close', code => {
      clearTimeout(timeout)
      reject(new Error('WebSocket closed before a live delivery (code ' + code + ')'))
    })
    socket.on('message', data => {
      try {
        const event = JSON.parse(data)
        if (['leaderboard', 'chat', 'commentary'].includes(event.type)) return
        if (event.type !== 'ball' || event.matchId !== 'demo' || event.seq !== seq + 1) {
          throw new Error('Unexpected WebSocket delivery')
        }
        console.log('Vite → API WebSocket verified at sequence', event.seq)
        resolve()
      } catch (error) {
        reject(error)
      }
      socket.close()
    })
  })
}

async function start() {
  const config = await configuration()
  const host = new URL(config.CLIENT_ORIGIN).hostname
  const watcher = setInterval(() => {
    if (existsSync(process.argv[2])) stop()
  }, 300)
  watcher.unref()
  launch(['--env-file-if-exists=.env', 'server/src/index.js'], { ...process.env, ...config })
  const hasDemo = async res => (await res.json()).matches.some(match => match.id === 'demo')
  await ready('http://127.0.0.1:3000/api/matches', hasDemo)
  launch(['node_modules/vite/bin/vite.js', 'client', '--host', '0.0.0.0', '--port', '5173', '--strictPort'],
    { ...process.env, __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: host })
  await ready('http://127.0.0.1:5173/', async res => (await res.text()).includes('Krikbuzz Live'))
  await ready('http://127.0.0.1:5173/api/matches', hasDemo)
  if (stopping) return
  console.log('Checking internal WebSocket with configured origin', config.CLIENT_ORIGIN)
  await checkStream(config.CLIENT_ORIGIN)
  if (!stopping) console.log('\nKrikbuzz Live → ' + config.CLIENT_ORIGIN + '/\nCtrl+C stops both servers. MongoDB stays running.')
}

start().catch(error => {
  console.error(error.message)
  stop(1)
})
