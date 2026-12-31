import { useEffect, useMemo, useState } from 'react'
import { useBalancesGetBalancesV1Query } from '@safe-global/store/gateway/AUTO_GENERATED/balances'
import { useAppSelector } from '@/store'
import { selectCurrency } from '@/store/settingsSlice'
import useSafeInfo from '../useSafeInfo'
import { POLLING_INTERVAL } from '@/config/constants'
import { useCounterfactualBalances } from '@/features/counterfactual'
import useAsync, { type AsyncResult } from '@safe-global/utils/hooks/useAsync'
import { type PortfolioBalances, createPortfolioBalances, useTokenListSetting } from './useLoadBalances'
import { getLocalChain, isLocalOnlyChain } from '@/config/localChains'
import { fetchLocalChainBalances } from '@/services/onchain/balances'

const EMPTY_LOCAL_BALANCES = createPortfolioBalances({ items: [], fiatTotal: '0' })

/**
 * Hook to load balances using the Transaction Service endpoint with trusted tokenlist.
 * Always uses the Transaction Service endpoint regardless of portfolio endpoint status or user settings.
 * Used specifically for the send flow to ensure consistent token availability.
 *
 * Local-only chains (Arb Sepolia) are not indexed by CGW — fall back to the same RPC
 * balances as the dashboard so Send tokens can select clear USDC.
 */
export const useTrustedTokenBalances = (): AsyncResult<PortfolioBalances> => {
  const currency = useAppSelector(selectCurrency)
  const isTrustedTokenList = useTokenListSetting()
  const { safe, safeAddress } = useSafeInfo()
  const isReady = safeAddress && safe.deployed && isTrustedTokenList !== undefined
  const isCounterfactual = !safe.deployed

  const skipCgwBalances = isLocalOnlyChain(safe.chainId)
  const localChain = skipCgwBalances ? getLocalChain(safe.chainId) : undefined
  const [localTick, setLocalTick] = useState(0)

  useEffect(() => {
    if (!skipCgwBalances || !safeAddress) return
    const id = window.setInterval(() => setLocalTick((n) => n + 1), POLLING_INTERVAL)
    return () => window.clearInterval(id)
  }, [skipCgwBalances, safeAddress])

  const [localBalances, localError, localLoading] = useAsync(
    async () => {
      if (!skipCgwBalances || !localChain || !safeAddress) return
      return fetchLocalChainBalances(localChain, safeAddress)
    },
    // localTick intentionally refreshes RPC balances on an interval
    // eslint-disable-next-line react-hooks/exhaustive-deps -- poll via localTick
    [skipCgwBalances, localChain, safeAddress, localTick],
    false,
  )

  const {
    currentData: txServiceBalances,
    isLoading: txServiceLoading,
    error: txServiceError,
  } = useBalancesGetBalancesV1Query(
    {
      chainId: safe.chainId,
      safeAddress,
      fiatCode: currency,
      trusted: isTrustedTokenList,
    },
    {
      skip: !isReady || skipCgwBalances,
      pollingInterval: POLLING_INTERVAL,
      skipPollingIfUnfocused: true,
      refetchOnFocus: true,
    },
  )

  const [cfData, cfError, cfLoading] = useCounterfactualBalances(safe)

  return useMemo<AsyncResult<PortfolioBalances>>(() => {
    if (skipCgwBalances) {
      return [localBalances ?? EMPTY_LOCAL_BALANCES, localError, Boolean(localLoading && !localBalances)]
    }

    if (isCounterfactual && cfData) {
      return [createPortfolioBalances(cfData), cfError, cfLoading]
    }

    if (txServiceBalances) {
      const error = txServiceError ? new Error(String(txServiceError)) : undefined
      return [createPortfolioBalances(txServiceBalances), error, txServiceLoading]
    }

    const error = txServiceError ? new Error(String(txServiceError)) : undefined
    return [undefined, error, true]
  }, [
    skipCgwBalances,
    localBalances,
    localError,
    localLoading,
    isCounterfactual,
    cfData,
    cfError,
    cfLoading,
    txServiceBalances,
    txServiceError,
    txServiceLoading,
  ])
}
