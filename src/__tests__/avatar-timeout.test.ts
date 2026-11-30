import { afterEach, expect, it, vi } from 'vitest'
import { bounded, withTimeout } from '../avatar/index.js'

afterEach(() => vi.useRealTimers())

it.each([null, 0, 'content', new Uint8Array([1, 2]), { value: 3 }])('preserves the task result: %s', async value => {
  expect(await withTimeout(Promise.resolve(value), 10)).toBe(value)
  expect(await bounded(Promise.resolve(value), 10)).toBe(value)
})

it('detaches each deadline while attaching only one handler to the shared task', async () => {
  vi.useFakeTimers()
  let finish!: (value: number) => void
  const task = new Promise<number>(resolve => { finish = resolve }), then = vi.spyOn(task, 'then')
  const first = withTimeout(task, 10).catch(error => error.message)
  await vi.advanceTimersByTimeAsync(10)
  expect(await first).toMatch(/timed out/)
  const second = withTimeout(task, 20), third = withTimeout(task, 30)
  expect(then).toHaveBeenCalledOnce()
  finish(42)
  expect(await second).toBe(42); expect(await third).toBe(42)
  expect(vi.getTimerCount()).toBe(0)
})

it('consumes a late rejection after every caller has left', async () => {
  vi.useFakeTimers()
  let fail!: (error: Error) => void
  const task = new Promise<void>((_, reject) => { fail = reject })
  const result = bounded(task, 10)
  await vi.advanceTimersByTimeAsync(10); expect(await result).toBeNull()
  fail(new Error('late')); await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('propagates the same error to every live waiter', async () => {
  const error = new Error('missing'), task = Promise.reject(error)
  expect(await Promise.all([withTimeout(task, 10).catch(value => value), withTimeout(task, 10).catch(value => value)])).toEqual([error, error])
  expect(await bounded(task, 10)).toBeNull()
})
