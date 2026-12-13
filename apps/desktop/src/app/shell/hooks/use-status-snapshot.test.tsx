import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getLogs, getStatus } from '@/hermes'
import { evaluateRuntimeReadiness } from '@/lib/runtime-readiness'
import type { StatusResponse } from '@/types/hermes'

import { useStatusSnapshot } from './use-status-snapshot'

vi.mock('@/hermes', () => ({
  getLogs: vi.fn(),
  getStatus: vi.fn()
}))

vi.mock('@/lib/runtime-readiness', () => ({
  evaluateRuntimeReadiness: vi.fn()
}))

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state
  })
}

const requestGateway = vi.fn(async () => ({})) as <T = unknown>(
  method: string,
  params?: Record<string, unknown>
) => Promise<T>

function Harness({ gatewayState }: { gatewayState: string | undefined }) {
  const { inferenceStatus, statusSnapshot } = useStatusSnapshot(gatewayState, requestGateway)

  return (
    <div>
      <span data-testid="version">{statusSnapshot?.version ?? 'none'}</span>
      <span data-testid="ready">{String(inferenceStatus?.ready ?? 'none')}</span>
    </div>
  )
}

describe('useStatusSnapshot', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setDocumentVisibility('visible')
    vi.mocked(getStatus).mockResolvedValue({ version: '1.2.3' } as StatusResponse)
    vi.mocked(evaluateRuntimeReadiness).mockResolvedValue({
      checksDisagree: false,
      ready: true,
      reason: null,
      source: 'setup_status'
    })
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    vi.useRealTimers()
    setDocumentVisibility('visible')
  })

  it('sends zero status, readiness, or log calls while hidden', () => {
    setDocumentVisibility('hidden')

    render(<Harness gatewayState="open" />)

    act(() => {
      vi.advanceTimersByTime(60_000)
    })

    expect(getStatus).not.toHaveBeenCalled()
    expect(evaluateRuntimeReadiness).not.toHaveBeenCalled()
    expect(getLogs).not.toHaveBeenCalled()
  })

  it('polls getStatus and evaluateRuntimeReadiness when visible without calling getLogs', async () => {
    render(<Harness gatewayState="open" />)

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(getStatus).toHaveBeenCalledTimes(1)
    expect(evaluateRuntimeReadiness).toHaveBeenCalledTimes(1)
    expect(getLogs).not.toHaveBeenCalled()
    expect(screen.getByTestId('version').textContent).toBe('1.2.3')
    expect(screen.getByTestId('ready').textContent).toBe('true')

    await act(async () => {
      vi.advanceTimersByTime(15_000)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(getStatus).toHaveBeenCalledTimes(2)
    expect(evaluateRuntimeReadiness).toHaveBeenCalledTimes(2)
    expect(getLogs).not.toHaveBeenCalled()
  })

  it('prevents overlapping status refreshes when backend responses are slow', async () => {
    let resolveStatus: ((value: StatusResponse) => void) | undefined
    vi.mocked(getStatus).mockImplementation(
      () =>
        new Promise<StatusResponse>(resolve => {
          resolveStatus = resolve
        })
    )

    render(<Harness gatewayState="open" />)

    expect(getStatus).toHaveBeenCalledTimes(1)

    act(() => {
      vi.advanceTimersByTime(45_000)
    })

    expect(getStatus).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveStatus?.({ version: '1.2.4' } as StatusResponse)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByTestId('version').textContent).toBe('1.2.4')
  })
})
