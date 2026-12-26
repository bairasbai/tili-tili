// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useRowCopyFeedback } from './useRowCopyFeedback'

const mockCopy = vi.hoisted(() => vi.fn())
vi.mock('./utils', () => ({ copyText: (...args: unknown[]) => mockCopy(...args) }))
afterEach(() => { cleanup(); mockCopy.mockReset() })

it('keeps feedback on the attempted row and does not report success until it completes', async () => {
  let resolve!: (value: boolean) => void
  mockCopy.mockImplementationOnce(() => new Promise<boolean>(done => { resolve = done }))
  const { result } = renderHook(() => useRowCopyFeedback())
  let task!: Promise<void>
  act(() => { task = result.current.copy('row-A', 'fixture-A') })
  expect(result.current.feedback).toEqual({ id: 'row-A', status: 'pending' })
  expect(result.current.busy).toBe(true)
  await act(async () => { await result.current.copy('row-B', 'fixture-B') })
  expect(mockCopy).toHaveBeenCalledTimes(1)
  await act(async () => { resolve(false); await task })
  expect(result.current.feedback).toEqual({ id: 'row-A', status: 'failed' })
  expect(result.current.busy).toBe(false)
  mockCopy.mockResolvedValueOnce(true)
  await act(async () => { await result.current.copy('row-B', 'fixture-B') })
  expect(result.current.feedback).toEqual({ id: 'row-B', status: 'copied' })
  expect(result.current.busy).toBe(false)
  expect(mockCopy.mock.calls[1]![0]).toBe('fixture-B')
})

it('handles rejection and retires the old result when the list unmounts', async () => {
  mockCopy.mockRejectedValueOnce(new Error('fixture'))
  const first = renderHook(() => useRowCopyFeedback())
  await act(async () => { await first.result.current.copy('row-A', 'fixture-A') })
  expect(first.result.current.feedback).toEqual({ id: 'row-A', status: 'failed' })
  let resolve!: (value: boolean) => void
  mockCopy.mockImplementationOnce(() => new Promise<boolean>(done => { resolve = done }))
  let task!: Promise<void>
  act(() => { task = first.result.current.copy('row-A', 'fixture-A') })
  const isCurrent = mockCopy.mock.calls[1]![1] as () => boolean
  first.unmount()
  const second = renderHook(() => useRowCopyFeedback())
  expect(isCurrent()).toBe(false)
  await act(async () => { resolve(true); await task })
  expect(second.result.current.feedback).toBeNull()
})
