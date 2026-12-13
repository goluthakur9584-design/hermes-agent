import { useCallback, useEffect, useRef, useState } from 'react'

import { getStatus } from '@/hermes'
import { evaluateRuntimeReadiness, type RuntimeReadinessResult } from '@/lib/runtime-readiness'
import type { StatusResponse } from '@/types/hermes'

import { useVisibilityPolling } from './use-visibility-polling'

const REFRESH_MS = 15_000

type GatewayRequester = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>

export function useStatusSnapshot(gatewayState: string | undefined, requestGateway: GatewayRequester) {
  const [statusSnapshot, setStatusSnapshot] = useState<StatusResponse | null>(null)
  const [inferenceStatus, setInferenceStatus] = useState<RuntimeReadinessResult | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true

    return () => {
      mountedRef.current = false
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const [next, inference] = await Promise.all([
        getStatus(),
        gatewayState === 'open'
          ? evaluateRuntimeReadiness(requestGateway).catch(error => ({
              checksDisagree: false,
              ready: false,
              reason: error instanceof Error ? error.message : String(error),
              source: 'fallback' as const
            }))
          : Promise.resolve(null)
      ])

      if (!mountedRef.current) {
        return
      }

      setStatusSnapshot(next)
      setInferenceStatus(inference)
    } catch {
      // Keep last snapshot through transient gateway flaps.
    }
  }, [gatewayState, requestGateway])

  useVisibilityPolling(refresh, REFRESH_MS, true, { resetKey: gatewayState })

  return { inferenceStatus, statusSnapshot }
}
