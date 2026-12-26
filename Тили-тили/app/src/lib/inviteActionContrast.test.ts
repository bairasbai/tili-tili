import { describe, expect, it } from 'vitest'
import { inviteActionStyle, inviteOpeningBackground, inviteOpeningButtonStyle, inviteThemes } from './inviteThemes'

type RGB = [number, number, number]

const rgb = (hex: string): RGB => [
  parseInt(hex.slice(1, 3), 16) / 255,
  parseInt(hex.slice(3, 5), 16) / 255,
  parseInt(hex.slice(5, 7), 16) / 255,
]
const linear = (x: number) => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
const luminance = ([r, g, b]: RGB) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
const contrast = (a: RGB, b: RGB) => {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

describe('guest invitation accent controls', () => {
  it.each(inviteThemes)('palette $id: contrast at gradient stops and sampled sRGB interpolation', theme => {
    const style = inviteActionStyle(theme)
    const stops = theme.accentGrad.match(/#[0-9a-f]{6}/gi) ?? []
    expect(stops.length).toBeGreaterThanOrEqual(2)
    const foreground = rgb(style.color)
    const alpha = theme.actionScrim ?? 0
    expect(alpha).toBeGreaterThanOrEqual(0)
    expect(alpha).toBeLessThan(1)
    if (alpha === 0) expect(style.background).toBe(theme.accentGrad)
    else expect(style.background).toBe(`linear-gradient(rgba(0,0,0,${alpha}),rgba(0,0,0,${alpha})),${theme.accentGrad}`)
    for (let i = 0; i < stops.length - 1; i++) {
      const from = rgb(stops[i]!), to = rgb(stops[i + 1]!)
      for (let j = 0; j <= 100; j++) {
        const k = j / 100
        const mixed = from.map((value, channel) => (value + (to[channel]! - value) * k) * (1 - alpha)) as RGB
        expect(contrast(foreground, mixed)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})

describe('guest invitation opening', () => {
  it.each(inviteThemes)('palette $id: opening text and opening button contrast', theme => {
    const stops = theme.overlay.match(/#[0-9a-f]{6}/gi) ?? []
    expect(stops.length).toBeGreaterThanOrEqual(2)
    const alpha = theme.openingScrim ?? 0
    expect(alpha).toBeGreaterThanOrEqual(0)
    expect(alpha).toBeLessThan(1)
    const background = inviteOpeningBackground(theme)
    if (alpha === 0) expect(background).toBe(theme.overlay)
    else expect(background).toBe(`linear-gradient(rgba(0,0,0,${alpha}),rgba(0,0,0,${alpha})),${theme.overlay}`)
    for (let i = 0; i < stops.length - 1; i++) {
      const from = rgb(stops[i]!), to = rgb(stops[i + 1]!)
      for (let j = 0; j <= 100; j++) {
        const k = j / 100
        const mixed = from.map((value, channel) => (value + (to[channel]! - value) * k) * (1 - alpha)) as RGB
        expect(contrast(rgb(theme.overlayInk), mixed)).toBeGreaterThanOrEqual(4.5)
      }
    }
    const button = inviteOpeningButtonStyle(theme)
    expect(button.background).toBe(theme.overlayInk)
    expect(contrast(rgb(button.background), rgb(button.color))).toBeGreaterThanOrEqual(4.5)
  })
})

describe('guest invitation secondary story text', () => {
  it.each(inviteThemes)('palette $id: secondary text on story and card solids', theme => {
    expect(contrast(rgb(theme.softInk), rgb(theme.bg))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(rgb(theme.softInk), rgb(theme.card))).toBeGreaterThanOrEqual(4.5)
  })
})

describe('guest invitation accent story text', () => {
  it.each(inviteThemes)('palette $id: accent text on story and card solids', theme => {
    expect(contrast(rgb(theme.accentInk), rgb(theme.bg))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(rgb(theme.accentInk), rgb(theme.card))).toBeGreaterThanOrEqual(4.5)
  })
})
