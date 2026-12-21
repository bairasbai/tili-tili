import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import loadConfig from 'tailwindcss/loadConfig'
import { describe, expect, it } from 'vitest'

describe('DES-02 global theme CSS', () => {
  it('generates dark input and invalid field styles for the app theme and ARIA state', async () => {
    const config = loadConfig(resolve('tailwind.config.js'))
    const button = readFileSync(resolve('src/components/ui/button.tsx'), 'utf8')
    const input = readFileSync(resolve('src/components/ui/input.tsx'), 'utf8')
    const result = await postcss([tailwindcss({
      ...config,
      content: [{ raw: [button, input].join('\n'), extension: 'tsx' }],
    })])
      .process('@tailwind utilities;', { from: undefined })
    const selectors: string[] = []
    let invalidBorder = ''
    let transitionProperties: string[] = []
    result.root.walkRules(rule => {
      if (rule.selector === '.transition') {
        rule.walkDecls('transition-property', declaration => { transitionProperties = declaration.value.split(/\s*,\s*/) })
      }
      if (rule.selector.includes(String.raw`.dark\:border-input`)) {
        selectors.push(rule.selector)
      }
      if (rule.selector === '.aria-invalid\\:border-destructive[aria-invalid="true"]') {
        rule.walkDecls('border-color', declaration => { invalidBorder = declaration.value })
      }
    })
    expect(selectors.length).toBeGreaterThan(0)
    expect(selectors.every(selector => selector.includes('html[data-theme="dark"]'))).toBe(true)
    expect(invalidBorder).toContain('color-mix(in srgb, var(--destructive)')
    expect(result.css).toContain('var(--input) calc(0.3 * 100%)')
    expect(result.css).toContain('color: var(--destructive-foreground)')
    expect(button).not.toContain('transition-all')
    expect(transitionProperties).toEqual(expect.arrayContaining(['background-color', 'opacity', 'box-shadow', 'transform']))
    expect(transitionProperties.some(property => property === 'all' || property.startsWith('outline'))).toBe(false)
  })
})
