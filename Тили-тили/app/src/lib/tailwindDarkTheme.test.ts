import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import loadConfig from 'tailwindcss/loadConfig'
import { describe, expect, it } from 'vitest'

describe('DES-02 global theme CSS', () => {
  it('activates an existing dark utility from the root attribute used by App', async () => {
    const config = loadConfig(resolve('tailwind.config.js'))
    const button = readFileSync(resolve('src/components/ui/button.tsx'), 'utf8')
    const result = await postcss([tailwindcss({
      ...config,
      content: [{ raw: button, extension: 'tsx' }],
    })])
      .process('@tailwind utilities;', { from: undefined })
    const selectors: string[] = []
    result.root.walkRules(rule => {
      if (rule.selector.includes(String.raw`.dark\:border-input`)) {
        selectors.push(rule.selector)
      }
    })
    expect(selectors.length).toBeGreaterThan(0)
    expect(selectors.every(selector => selector.includes('html[data-theme="dark"]'))).toBe(true)
  })
})
