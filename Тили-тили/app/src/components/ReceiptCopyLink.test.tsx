// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { t } from '@/lib/i18n'
import { ReceiptCopyLink } from './ReceiptCopyLink'

afterEach(cleanup)
it('renders the original valid stored receipt link with the existing attributes', () => {
  const href = 'https://lknpd.nalog.ru/api/v1/receipt/000000000000/example/print'
  const className = 'inline-flex min-h-11 min-w-11 items-center font-semibold underline'
  render(<ReceiptCopyLink value={href} className={className} />)
  const link = screen.getByRole('link', { name: t('Открыть чек') })
  expect(link.getAttribute('href')).toBe(href)
  expect(link.getAttribute('target')).toBe('_blank')
  expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  expect(link.getAttribute('class')).toBe(className)
})
it('does not render a link for an unexpected historical stored value', () => {
  render(<ReceiptCopyLink value="https://example.invalid/receipt" />)
  expect(screen.queryByRole('link')).toBeNull()
})
