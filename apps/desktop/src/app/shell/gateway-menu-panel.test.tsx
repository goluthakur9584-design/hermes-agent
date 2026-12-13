import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { getLogs } from '@/hermes'
import { I18nProvider } from '@/i18n'
import type { StatusResponse } from '@/types/hermes'

import { GatewayMenuPanel } from './gateway-menu-panel'
import { StatusbarControls } from './statusbar-controls'

vi.mock('@/hermes', () => ({
  getLogs: vi.fn()
}))

describe('GatewayMenuPanel on-demand GUI logs', () => {
  beforeEach(() => {
    vi.mocked(getLogs).mockResolvedValue({
      file: 'gui',
      lines: [
        '2026-12-13 12:00:00,000 [rt-1] Gateway started',
        '2026-12-13 12:00:01,000 [rt-1] Ready for requests'
      ]
    })
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('does not call getLogs while the gateway menu popover is closed', () => {
    render(
      <MemoryRouter>
        <I18nProvider>
          <TooltipProvider>
            <StatusbarControls
              leftItems={[
                {
                  id: 'gateway-health',
                  label: 'Gateway',
                  menuContent: (
                    <GatewayMenuPanel
                      gatewayState="open"
                      inferenceStatus={{ checksDisagree: false, ready: true, reason: null, source: 'setup_status' }}
                      onOpenSystem={vi.fn()}
                      statusSnapshot={{ version: '1.0.0' } as StatusResponse}
                    />
                  ),
                  variant: 'menu'
                }
              ]}
            />
          </TooltipProvider>
        </I18nProvider>
      </MemoryRouter>
    )

    expect(getLogs).not.toHaveBeenCalled()
  })

  it('fetches and displays the latest GUI log lines when mounted', async () => {
    await act(async () => {
      render(
        <I18nProvider>
          <TooltipProvider>
            <GatewayMenuPanel
              gatewayState="open"
              inferenceStatus={{ checksDisagree: false, ready: true, reason: null, source: 'setup_status' }}
              onOpenSystem={vi.fn()}
              statusSnapshot={{ version: '1.0.0' } as StatusResponse}
            />
          </TooltipProvider>
        </I18nProvider>
      )
    })

    expect(getLogs).toHaveBeenCalledTimes(1)
    expect(getLogs).toHaveBeenCalledWith({ file: 'gui', lines: 12 })

    await waitFor(() => {
      expect(screen.getByText('Gateway started')).toBeTruthy()
      expect(screen.getByText('Ready for requests')).toBeTruthy()
    })
  })
})
