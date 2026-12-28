import { Link, useLocation } from 'react-router'
import type { ComponentProps } from 'react'
import { privateReturnState } from '@/lib/privateReturn'

export function PrivateReturnLink(props: Omit<ComponentProps<typeof Link>, 'to' | 'state' | 'replace'>) {
  const { pathname } = useLocation()
  const state = privateReturnState(pathname)
  return <Link {...props} to="/auth" state={state} replace={!!state} />
}
