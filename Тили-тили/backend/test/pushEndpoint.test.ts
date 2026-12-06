import { describe, expect, it } from 'vitest'
import { isSupportedPushEndpoint } from '../src/notify/push-endpoint.js'
import { maskUrl } from '../src/redact.js'

describe('browser push destination boundary', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/synthetic',
    'https://updates.push.services.mozilla.com/wpush/v2/synthetic',
    'https://web.push.apple.com/Qsynthetic',
    'https://another.push.apple.com:443/Qsynthetic',
    'https://wns2.example.notify.windows.com/w/?token=synthetic',
  ])('keeps an opaque supported endpoint %s', endpoint => {
    expect(isSupportedPushEndpoint(endpoint)).toBe(true)
  })

  it.each([
    'https://127.0.0.1/private', 'https://[::1]/private', 'https://169.254.169.254/latest',
    'https://private.internal/push', 'https://push.example.invalid/test',
    'http://fcm.googleapis.com/fcm/send/test', 'https://fcm.googleapis.com:8443/test',
    'https://fcm.googleapis.com.evil.invalid/test', 'https://evilpush.apple.com/test',
    'https://notify.windows.com.evil.invalid/test', 'https://fcm.googleapis.com@127.0.0.1/test',
    'https://user@fcm.googleapis.com/test', 'https://%66cm.googleapis.com/test',
    'https://fcm.googleapis.com./test', 'https://fcm.googleapis.com/test#secret',
    'https://fcm.googleapis.com\\@127.0.0.1/test', 'https://fcm.googleapis.com/\nprivate',
  ])('rejects ambiguous or arbitrary authority %s', endpoint => {
    expect(isSupportedPushEndpoint(endpoint)).toBe(false)
  })

  it('masks endpoint query values and public invitation entry paths', () => {
    expect(maskUrl('/users/me/push-subscriptions?endpoint=https%3A%2F%2Fprovider%2Fsecret&limit=5'))
      .toBe('/users/me/push-subscriptions?endpoint=***&limit=5')
    expect(maskUrl('/users/me/push-subscriptions?%65ndpoint=secret')).toBe('/users/me/push-subscriptions?%65ndpoint=***')
    expect(maskUrl('https://app.example/i/private-link')).toBe('https://app.example/i/***')
  })
})
