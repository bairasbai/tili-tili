import { Link, useLocation } from 'react-router'
import type { ComponentProps } from 'react'
import { privateReturnState } from '@/lib/privateReturn'

export function PrivateReturnLink({ supportMessageId, ...props }: Omit<ComponentProps<typeof Link>, 'to' | 'state' | 'replace'> & { supportMessageId?: string }) {
  const { pathname } = useLocation()
  const state = privateReturnState(pathname, supportMessageId)
  return <Link {...props} to="/auth" state={state} replace={!!state} />
}
