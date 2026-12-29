const id = '([A-Za-z0-9_-]{1,128})'
const messageId = new RegExp('^' + id + '$')

const destinations = [
  { section: 'programs', list: '/vendor-app/programs', details: new RegExp('^/vendor-app/programs/' + id + '$') },
  { section: 'support', list: '/support', details: new RegExp('^/support/cases/' + id + '$') },
  { section: 'complaints', list: '/support/complaints', details: null },
  { section: 'appeals', list: '/support/moderation', details: new RegExp('^/support/complaints/' + id + '/appeal$') },
  { section: 'staffSupport', list: '/admin/support', details: new RegExp('^/admin/support/' + id + '$') },
  { section: 'staffAppeals', list: '/admin/appeals', details: new RegExp('^/admin/appeals/' + id + '$') },
] as const

type Section = (typeof destinations)[number]
export type PrivateDestination = Pick<Section, 'section' | 'list'> & { path: string; id?: string; supportMessageId?: string }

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

function supportMessage(target: PrivateDestination, message: unknown) {
  return target.section === 'support' && target.id && typeof message === 'string' && messageId.exec(message)?.[0] === message
    ? { supportMessageId: message } : undefined
}

/** A canonical pathname and an optional opaque message position carry no access claim. */
export function privateReturnState(pathname: string, supportMessageId?: string) {
  const target = privateDestination(pathname)
  return target ? { privateReturnPath: target.path, ...supportMessage(target, supportMessageId) } : undefined
}

export function readPrivateReturn(state: unknown) {
  if (!state || typeof state !== 'object' || !('privateReturnPath' in state)) return null
  const target = privateDestination(state.privateReturnPath)
  if (!target) return null
  return { ...target, ...supportMessage(target, 'supportMessageId' in state ? state.supportMessageId : undefined) }
}

export const PRIVATE_RETURN_UNAVAILABLE = { privateReturnUnavailable: true } as const
