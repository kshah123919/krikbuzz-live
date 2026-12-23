import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { App } from './App'

test('renders a labelled match centre with the shared card', () => {
  const html = renderToStaticMarkup(<App path="/dashboard" />)
  expect(html).toMatch(/<h1[^>]*>Krikbuzz Live<\/h1>/)
  expect(html).toContain('data-slot="card"')
})

test.each(['/login', '/signup'])('%s renders a standalone form without the match', path => {
  const html = renderToStaticMarkup(<App path={path} />)
  expect(html).toContain('href="/dashboard">Continue as guest')
  expect(html).toContain('Show password')
  expect(html).toContain(path === '/login' ? 'href="/signup"' : 'href="/login"')
  expect(html.includes('name="name"')).toBe(path === '/signup')
  expect(html).not.toMatch(/<dialog|Loading match centre|Ball by ball|Connecting/)
})

test.each(['/', '/index.html', '/unknown'])('%s checks the session before mounting any scoreboard', path => {
  const html = renderToStaticMarkup(<App path={path} />)
  expect(html).toContain('Opening Krikbuzz Live')
  expect(html).not.toContain('Loading match centre')
})
