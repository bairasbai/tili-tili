const id = '([A-Za-z0-9_-]{1,128})'

const destinations = [
  { section: 'programs', list: '/vendor-app/programs', details: new RegExp('^/vendor-app/programs/' + id + '$') },
  { section: 'support', list: '/support', details: new RegExp('^/support/cases/' + id + '$') },
  { section: 'complaints', list: '/support/complaints', details: null },
  { section: 'appeals', list: '/support/moderation', details: new RegExp('^/support/complaints/' + id + '/appeal$') },
  { section: 'staffSupport', list: '/admin/support', details: new RegExp('^/admin/support/' + id + '$') },
  { section: 'staffAppeals', list: '/admin/appeals', details: new RegExp('^/admin/appeals/' + id + '$') },
] as const

type Section = (typeof destinations)[number]
export type PrivateDestination = Pick<Section, 'section' | 'list'> & { path: string; id?: string }

function privateDestination(value: unknown): PrivateDestination | null {
  if (typeof value !== 'string') return null
  const path = value.endsWith('/') ? value.slice(0, -1) : value
  for (const { section, list, details } of destinations) {
    if (path === list) return { section, list, path }
    const match = details?.exec(path)
    if (match?.[0] === path) return { section, list, path, id: match[1] }
  }
  return null
}

/** Only a canonical pathname is carried to sign-in, without data or an access claim. */
export function privateReturnState(pathname: string) {
  const target = privateDestination(pathname)
  return target ? { privateReturnPath: target.path } : undefined
}

export function readPrivateReturn(state: unknown) {
  if (!state || typeof state !== 'object' || !('privateReturnPath' in state)) return null
  return privateDestination(state.privateReturnPath)
}

export const PRIVATE_RETURN_UNAVAILABLE = { privateReturnUnavailable: true } as const
