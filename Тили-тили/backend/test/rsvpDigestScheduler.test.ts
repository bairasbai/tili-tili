import type { FastifyInstance } from 'fastify'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerJobs } from '../src/jobs/index.js'

const queue = vi.hoisted(() => ({
  getJobScheduler: vi.fn(),
  getJobState: vi.fn(),
  removeJobScheduler: vi.fn(),
  upsertJobScheduler: vi.fn(),
}))

vi.mock('bullmq', async importOriginal => ({
  ...await importOriginal<typeof import('bullmq')>(),
  Queue: class {
    getJobScheduler = queue.getJobScheduler
    getJobState = queue.getJobState
    removeJobScheduler = queue.removeJobScheduler
    upsertJobScheduler = queue.upsertJobScheduler
  },
  Worker: class { on = vi.fn() },
}))

const rsvpSchedulerId = 'repeat:rsvp-digest'
const overdue = Date.parse('2026-11-16T10:00:00Z')
const cron = '0 10 * * *'

describe('RSVP scheduler on worker restart', () => {
  const app = {
    appConfig: { env: 'production', redisUrl: 'redis://example.invalid', telegramGuest: null, accountRecovery: null },
    decorate: vi.fn(),
    addHook: vi.fn(),
  } as unknown as FastifyInstance

  beforeEach(() => {
    vi.resetAllMocks()
    queue.getJobScheduler.mockResolvedValue({ name: 'rsvp-digest', pattern: cron, next: overdue })
  })

  it.each(['delayed', 'waiting', 'active'])('preserves the %s occurrence needed for catch-up', async state => {
    queue.getJobState.mockResolvedValue(state)

    await registerJobs(app)

    expect(queue.getJobScheduler).toHaveBeenCalledExactlyOnceWith(rsvpSchedulerId)
    expect(queue.getJobState).toHaveBeenCalledExactlyOnceWith(`repeat:${rsvpSchedulerId}:${overdue}`)
    expect(queue.upsertJobScheduler.mock.calls.map(([id]) => id)).not.toContain(rsvpSchedulerId)
    expect(queue.upsertJobScheduler.mock.calls.map(([id]) => id)).toContain('repeat:digest')
  })

  it.each(['unknown', 'failed'])('repairs a scheduler whose previous job is %s', async state => {
    queue.getJobState.mockResolvedValue(state)

    await registerJobs(app)

    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(rsvpSchedulerId, { pattern: cron }, expect.anything())
  })

  it('applies a changed cron instead of preserving its pending job', async () => {
    queue.getJobScheduler.mockResolvedValue({ name: 'rsvp-digest', pattern: '0 9 * * *', next: overdue })

    await registerJobs(app)

    expect(queue.getJobState).not.toHaveBeenCalled()
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(rsvpSchedulerId, { pattern: cron }, expect.anything())
  })
})
