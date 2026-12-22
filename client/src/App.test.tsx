import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { App } from './App'

test('renders a labelled match centre with the shared card', () => {
  const html = renderToStaticMarkup(<App />)
  expect(html).toMatch(/<h1[^>]*>Krikbuzz Live<\/h1>/)
  expect(html).toContain('data-slot="card"')
})
