import { afterEach, describe, expect, it, vi } from 'vitest'
import { restoreBootstrapLocation } from './bootstrapLocation'
import { clearRecoveryLink, recoveryLink } from './recoveryLink'

const origin = 'https://app.example.test'
const location = { origin, pathname: '/wedding/', hash: '' }
const storage = (redirect: string | null) => ({
  getItem: vi.fn(() => redirect), removeItem: vi.fn(),
})

afterEach(clearRecoveryLink)

describe('restoreBootstrapLocation', () => {
  it.each([
    ['/', '/schedule?tab=food#today'],
    ['/wedding/', '/wedding/schedule?tab=food#today'],
    ['/wedding/', '/wedding/schedule?#'],
  ])('restores a deep link under %s including its query and fragment', (root, target) => {
    const store = storage(target)
    const replace = vi.fn()
    restoreBootstrapLocation(root, { ...location, pathname: root }, () => store, replace)
    expect(store.removeItem).toHaveBeenCalledWith('tt_redirect')
    expect(replace).toHaveBeenCalledExactlyOnceWith(target)
  })

  it('leaves the current deep link alone when storage is unavailable', () => {
    const replace = vi.fn()
    restoreBootstrapLocation('/wedding/', { ...location, pathname: '/wedding/schedule' }, () => {
      throw new DOMException('Storage denied', 'SecurityError')
    }, replace)
    expect(replace).not.toHaveBeenCalled()
  })

  it('preserves backslashes in the query and fragment', () => {
    const target = '/wedding/schedule?folder=photos\\summer#week\\one'
    const store = storage(target)
    const replace = vi.fn()
    restoreBootstrapLocation('/wedding/', location, () => store, replace)
    expect(store.removeItem).toHaveBeenCalledExactlyOnceWith('tt_redirect')
    expect(replace).toHaveBeenCalledExactlyOnceWith(target)
  })

  it('preserves the shared invitation precedence over recovery', () => {
    const store = storage('/wedding/i/shared#invitation')
    const replace = vi.fn()
    restoreBootstrapLocation('/wedding/', { ...location, hash: '#recovery' }, () => store, replace)
    expect(replace).toHaveBeenCalledExactlyOnceWith('/wedding/i/shared#invitation')
    expect(recoveryLink()).toBeUndefined()
  })

  it('captures recovery at the actual address before stored recovery', () => {
    const store = storage('/wedding/#recoverySetup')
    const replace = vi.fn()
    restoreBootstrapLocation('/wedding/', { ...location, hash: '#recovery' }, () => store, replace)
    expect(replace).toHaveBeenCalledExactlyOnceWith('/wedding/auth/recovery')
    expect(recoveryLink()).toBeNull()
  })

  it.each([
    ['/wedding/schedule', '/wedding/schedule'],
    ['/wedding/#recoverySetup', '/wedding/settings/recovery'],
  ])('continues bootstrap when History denies replacement of %s', (stored, target) => {
    const store = storage(stored)
    const replace = vi.fn(() => { throw new DOMException('History denied', 'SecurityError') })
    expect(() => restoreBootstrapLocation('/wedding/', location, () => store, replace)).not.toThrow()
    expect(replace).toHaveBeenCalledExactlyOnceWith(target)
  })
})
