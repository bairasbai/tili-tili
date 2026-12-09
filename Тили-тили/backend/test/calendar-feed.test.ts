import { expect, it, vi } from 'vitest'
import { exportVendorCalendarFeed } from '../src/catalog/calendar-export.js'
import type { Queryable } from '../src/plugins/db.js'
import { maskUrl } from '../src/redact.js'

const row = { kind: 'day', day_start: '2027-01-10', day_end: '2027-01-11', starts_at: null, ends_at: null }
const now = new Date('2026-12-31T23:57:00Z')
const uids = (ical: string) => ical.match(/^UID:.+$/gm)

it('uses stable, distinct UIDs and a year starting at the current UTC month', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [row] })
  const client = { query } as unknown as Queryable
  const first = await exportVendorCalendarFeed(client, 'synthetic-vendor', 'first-revision', now)
  expect(query).toHaveBeenCalledWith(expect.any(String), ['synthetic-vendor', '2026-12-01', '2027-12-01'])
  const later = await exportVendorCalendarFeed(client, 'synthetic-vendor', 'first-revision', new Date('2026-12-31T23:59:00Z'))
  const other = await exportVendorCalendarFeed(client, 'another-vendor', 'other-revision', now)
  expect(uids(first)).toHaveLength(1)
  expect(uids(first)).toEqual(uids(later))
  expect(uids(first)).not.toEqual(uids(other))
  expect(first).toContain('DTSTART;VALUE=DATE:20270110\r\nDTEND;VALUE=DATE:20270111')
  expect(first).not.toMatch(/synthetic-vendor|first-revision/)
})

it('rejects the entire calendar on overflow and exports an empty calendar without a busy event', async () => {
  const query = vi.fn().mockResolvedValueOnce({ rows: Array.from({ length: 501 }, () => row) }).mockResolvedValueOnce({ rows: [] })
  const client = { query } as unknown as Queryable
  await expect(exportVendorCalendarFeed(client, 'synthetic-vendor', 'revision', now)).rejects.toMatchObject({ statusCode: 422 })
  const empty = await exportVendorCalendarFeed(client, 'synthetic-vendor', 'revision', now)
  expect(empty).toContain('END:VCALENDAR\r\n')
  expect(empty).not.toContain('BEGIN:VEVENT')
})

it.each(['', '/api', '/v1', 'https://example.test/api', 'https://example.test/v1', 'https://example.test/proxy/v1'])('hides the subscription secret from %s URLs', prefix => {
  const token = 'x'.repeat(43)
  const before = `${prefix}/calendar-feed/${token}/availability.ics`
  expect(maskUrl(before)).toBe(`${prefix}/calendar-feed/***/availability.ics`)
})
