import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'

test('launcher fast-forwards clean main and preserves dirty or feature checkouts', t => {
  const root = mkdtempSync(join(tmpdir(), 'krik-launch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  const local = join(root, 'local')
  const git = (...args) => execFileSync('git', ['-C', source, ...args])
  const preview = () => execFileSync('bash', ['scripts/preview.sh'], { cwd: local })
  mkdirSync(source)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  for (const dir of ['scripts', 'server', 'client']) mkdirSync(join(source, dir))
  copyFileSync('scripts/preview.sh', join(source, 'scripts/preview.sh'))
  // Isolate Git behavior from real servers and port usage.
  for (const script of ['ports', 'preview']) writeFileSync(join(source, 'scripts', script + '.mjs'), '')
  for (const dir of ['', 'server', 'client']) writeFileSync(join(source, dir, 'package.json'), '{}')
  writeFileSync(join(source, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}')
  writeFileSync(join(source, '.gitignore'), 'node_modules/\n.env\n')
  const update = value => {
    writeFileSync(join(source, 'version'), value)
    git('add', '.')
    git('commit', '-qm', value)
  }
  update('first')
  git('clone', '-q', source, local)
  writeFileSync(join(local, 'FETCH_HEAD'), 'preserve me')
  update('second')
  preview()
  const version = () => readFileSync(join(local, 'version'), 'utf8')
  assert.equal(version(), 'second')
  assert.equal(readFileSync(join(local, 'FETCH_HEAD'), 'utf8'), 'preserve me')
  update('third')
  writeFileSync(join(local, 'draft.txt'), 'untracked')
  preview()
  assert.equal(version(), 'second')
  assert.equal(readFileSync(join(local, 'draft.txt'), 'utf8'), 'untracked')
  rmSync(join(local, 'draft.txt'))
  writeFileSync(join(local, 'version'), 'my draft')
  preview()
  assert.equal(version(), 'my draft')
  writeFileSync(join(local, 'version'), 'second')
  execFileSync('git', ['switch', '-qc', 'feature'], { cwd: local })
  preview()
  assert.equal(version(), 'second')
})

test('port preflight leaves an unrelated listener untouched', async t => {
  const listener = createServer().listen(3000)
  t.after(() => listener.close())
  await once(listener, 'listening')
  assert.throws(() => execFileSync(process.execPath, ['scripts/ports.mjs'], { stdio: 'pipe' }), /Cannot use port 3000/)
  assert.ok(listener.listening)
})

test('MongoDB commands preserve existing containers and use a named volume on fresh setup', async () => {
  const { localMongo } = await import('./mongo.mjs')
  for (const state of ['missing', 'stopped', 'running']) {
    const calls = []
    const uri = localMongo((command, ...args) => {
      calls.push([command, ...args])
      if (command === 'ps') return state === 'missing' ? '' : 'krikbuzz-mongo'
      if (command === 'inspect') return String(state === 'running')
      if (command === 'port') return '127.0.0.1:27017'
    })
    assert.equal(uri, 'mongodb://127.0.0.1:27017/krikbuzz')
    assert.equal(calls.some(([cmd]) => cmd === 'start'), state === 'stopped')
    assert.equal(calls.some(([cmd]) => cmd === 'run'), state === 'missing')
    if (state === 'missing') {
      assert.ok(calls[1].includes('krikbuzz-mongo-data:/data/db'))
      assert.ok(calls[1].includes('127.0.0.1:27017:27017'))
    }
  }
})
