import { useEffect, useMemo, useState } from 'react'
import { useAppSelector } from '@/store'
import { selectCurrency, selectSettings, TOKEN_LISTS } from '@/store/settingsSlice'
import { useCurrentChain, useHasFeature } from '../useChains'
import useSafeInfo from '../useSafeInfo'
import { POLLING_INTERVAL } from '@/config/constants'
import { useCounterfactualBalances } from '@/features/counterfactual'
import { FEATURES, hasFeature } from '@safe-global/utils/utils/chains'
import useAsync, { type AsyncResult } from '@safe-global/utils/hooks/useAsync'
import useTotalBalances from '@safe-global/utils/hooks/useTotalBalances'
import { createPortfolioBalances, type PortfolioBalances } from '@safe-global/utils/hooks/portfolioBalances'
import { getLocalChain, isLocalOnlyChain } from '@/config/localChains'
import { fetchLocalChainBalances, useLocalBalancesRefreshCount } from '@/services/onchain/balances'

const EMPTY_LOCAL_BALANCES = createPortfolioBalances({ items: [], fiatTotal: '0' })

// Re-export shared types and helpers for backward compatibility
export type { PortfolioBalances } from '@safe-global/utils/hooks/portfolioBalances'
export { initialBalancesState, createPortfolioBalances } from '@safe-global/utils/hooks/portfolioBalances'

export const useTokenListSetting = (): boolean | undefined => {
  const chain = useCurrentChain()
  const hasPortfolioFeature = useHasFeature(FEATURES.PORTFOLIO_ENDPOINT)
  const settings = useAppSelector(selectSettings)

  return useMemo(() => {
    if (hasPortfolioFeature === false) return false
    if (settings.tokenList === TOKEN_LISTS.ALL) return false
    return chain ? hasFeature(chain, FEATURES.DEFAULT_TOKENLIST) : undefined
  }, [chain, hasPortfolioFeature, settings.tokenList])
}

/**
 * Hook to load token balances and positions data.
 *
 * Thin wrapper around the shared useTotalBalances hook, providing
 * web-specific values (safe info, currency, token list settings, counterfactual handling).
 *
 * Behavior:
 * - fiatTotal: always from portfolio endpoint (Zerion) when available
 * - Token list: portfolio tokens for "Default tokens", Transaction Service tokens for "All tokens"
 * - tokensFiatTotal: calculated from the displayed token list
 * - positions: always from portfolio endpoint when available
 */
const useLoadBalances = (): AsyncResult<PortfolioBalances> => {
  const settings = useAppSelector(selectSettings)
  const hasPortfolioFeature = useHasFeature(FEATURES.PORTFOLIO_ENDPOINT) ?? false
  const isAllTokensSelected = settings.tokenList === TOKEN_LISTS.ALL
  const isTrustedTokenList = useTokenListSetting()
  const { safe, safeAddress } = useSafeInfo()
  const currency = useAppSelector(selectCurrency)
  const counterfactualResult = useCounterfactualBalances(safe)

  // Arbitrum Sepolia is not indexed by CGW. The shared balances hook treats a CGW 404 as
  // still-loading, which leaves the dashboard Total balance card on OverviewSkeleton forever.
  // Read the clear TestUSDC (and native ETH) from RPC instead.
  const skipCgwBalances = isLocalOnlyChain(safe.chainId)
  const localChain = skipCgwBalances ? getLocalChain(safe.chainId) : undefined
  const [localTick, setLocalTick] = useState(0)
  const refreshCount = useLocalBalancesRefreshCount()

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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the counters are refresh signals
    [skipCgwBalances, localChain, safeAddress, localTick, refreshCount],
    false,
  )

  const { data, error, loading } = useTotalBalances({
    safeAddress,
    chainId: safe.chainId,
    currency,
    trusted: isTrustedTokenList,
    hasPortfolioFeature,
    isAllTokensSelected,
    isDeployed: safe.deployed,
    counterfactualResult,
    txServicePollingInterval: POLLING_INTERVAL,
    skipPollingIfUnfocused: true,
    refetchOnFocus: true,
    skip: skipCgwBalances,
  })

  if (skipCgwBalances) {
    return [localBalances ?? EMPTY_LOCAL_BALANCES, localError, Boolean(localLoading && !localBalances)]
  }

  return [data, error, loading]
}

export default useLoadBalances
