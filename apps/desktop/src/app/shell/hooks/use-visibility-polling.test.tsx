import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useVisibilityPolling, type UseVisibilityPollingOptions } from './use-visibility-polling'

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state
  })
}

function Harness({
  enabled = true,
  intervalMs,
  options,
  task
}: {
  enabled?: boolean
  intervalMs: number
  options?: UseVisibilityPollingOptions
  task: () => void | Promise<unknown>
}) {
  useVisibilityPolling(task, intervalMs, enabled, options)

  return null
}

describe('useVisibilityPolling (desktop)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setDocumentVisibility('visible')
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    setDocumentVisibility('visible')
  })

  it('emits zero ticks while the window is hidden', () => {
    setDocumentVisibility('hidden')
    const task = vi.fn()

    render(<Harness enabled={true} intervalMs={15_000} task={task} />)

    expect(task).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(60_000)
    })

    expect(task).not.toHaveBeenCalled()
  })

  it('blocks overlapping ticks while a slow promise is in flight', async () => {
    let resolveFirst: (() => void) | undefined

    const task = vi.fn(
      () =>
        new Promise<void>(resolve => {
          resolveFirst = resolve
        })
    )

    render(<Harness enabled={true} intervalMs={15_000} task={task} />)

    expect(task).toHaveBeenCalledTimes(1)

    act(() => {
      vi.advanceTimersByTime(45_000)
    })

    expect(task).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFirst?.()
      await Promise.resolve()
    })

    act(() => {
      vi.advanceTimersByTime(15_000)
    })

    expect(task).toHaveBeenCalledTimes(2)
  })

  it('triggers one immediate refresh when returning to visible while enabled', async () => {
    setDocumentVisibility('hidden')
    const task = vi.fn().mockResolvedValue(undefined)

    render(<Harness enabled={true} intervalMs={15_000} task={task} />)

    expect(task).not.toHaveBeenCalled()

    await act(async () => {
      setDocumentVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })

    expect(task).toHaveBeenCalledTimes(1)
  })

  it('does not run ticks or visibility refreshes when disabled', () => {
    const task = vi.fn()

    render(<Harness enabled={false} intervalMs={15_000} task={task} />)

    act(() => {
      vi.advanceTimersByTime(45_000)
      setDocumentVisibility('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      setDocumentVisibility('visible')
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(task).not.toHaveBeenCalled()
  })
})
