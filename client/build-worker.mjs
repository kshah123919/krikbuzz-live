// Vite fingerprints JS and CSS. Bind each worker to the exact matching shell.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'

const shell = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/stadium.svg', '/crease.svg',
  ...readdirSync('dist/assets').filter(file => /\.(css|js)$/.test(file)).map(file => '/assets/' + file)]
const worker = readFileSync('worker.js', 'utf8')
const hash = createHash('sha256').update(worker)
for (const path of shell) hash.update(path).update(readFileSync(path === '/' ? 'dist/index.html' : 'dist' + path))
writeFileSync('dist/sw.js', 'const shell = ' + JSON.stringify(shell) +
  '\nconst version = "krikbuzz-shell-' + hash.digest('hex').slice(0, 16) + '"\n' + worker)
