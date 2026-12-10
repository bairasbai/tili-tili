import { describe, expect, it } from 'vitest'
import webpush from 'web-push'
import { pushProviderUrl } from '../src/notify/push-endpoint.js'

describe('browser Web Push provider addresses', () => {
  it.each([
    'https://fcm.googleapis.com/wp/synthetic',
    'https://fcm.googleapis.com/fcm/send/synthetic?version=1',
    'https://updates.push.services.mozilla.com/wpush/v2/synthetic',
    'https://web.push.apple.com/QT/synthetic',
    'https://wns2-notify.notify.windows.com/w/?token=synthetic',
  ])('accepts %s', endpoint => {
    expect(pushProviderUrl(endpoint)).toBe(endpoint)
  })

  it('normalizes only the HTTPS authority for VAPID', () => {
    const endpoint = pushProviderUrl('https://Web.Push.Apple.Com:443/QT/Synthetic?version=v%2B1')
    expect(endpoint).toBe('https://web.push.apple.com/QT/Synthetic?version=v%2B1')
    const request = webpush.generateRequestDetails({ endpoint: endpoint! }, undefined, {
      vapidDetails: { ...webpush.generateVAPIDKeys(), subject: 'mailto:push-test@example.invalid' },
    })
    const token = /^vapid t=([^,]+)/.exec(request.headers.Authorization ?? '')?.[1]
    expect(token).toBeTruthy()
    const claims = JSON.parse(Buffer.from(token!.split('.')[1]!, 'base64url').toString('utf8'))
    expect(claims.aud).toBe('https://web.push.apple.com')
  })

  it.each([
    'https://push.example.invalid/subscription',
    'http://fcm.googleapis.com/wp/synthetic',
    'https://fcm.googleapis.com:444/wp/synthetic',
    'https://fcm.googleapis.com./wp/synthetic',
    'https://fcm.googleapis.com.example.invalid/wp/synthetic',
    'https://push.apple.com/QT/synthetic',
    'https://region..push.apple.com/QT/synthetic',
    `https://${('a'.repeat(63) + '.').repeat(4)}push.apple.com/QT/synthetic`,
    'https://fcm.googleapis.com/wp/synthetic#',
    'https://fcm.googleapis.com/wp/synthetic suffix',
    `https://fcm.googleapis.com/wp/${'a'.repeat(2000)}`,
  ])('rejects %s', endpoint => {
    expect(pushProviderUrl(endpoint)).toBeNull()
  })
})
