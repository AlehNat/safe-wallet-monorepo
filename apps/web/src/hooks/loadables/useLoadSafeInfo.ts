import { removeUndeployedSafe, selectUndeployedSafe } from '@/features/counterfactual/store'
import { CounterfactualFeature } from '@/features/counterfactual'
import { useLoadFeature } from '@/features/__core__'
import { useAppDispatch, useAppSelector } from '@/store'
import { useEffect, useMemo, useRef, useState } from 'react'
import isEqual from 'lodash/isEqual'
import { useSafesGetSafeV1Query } from '@safe-global/store/gateway/AUTO_GENERATED/safes'
import type { ExtendedSafeInfo } from '@safe-global/store/slices/SafeInfo/types'
import useAsync, { type AsyncResult } from '@safe-global/utils/hooks/useAsync'
import { sameAddress } from '@safe-global/utils/utils/addresses'
import useChainId from '../useChainId'
import useSafeInfo from '../useSafeInfo'
import { Errors } from '@/services/exceptions'
import useLogError from '../useLogError'
import { POLLING_INTERVAL } from '@/config/constants'
import { useCurrentChain } from '../useChains'
import { useSafeAddressFromUrl } from '../useSafeAddressFromUrl'
import { isAuthenticated, selectCfSafeSynced, selectIsStoreHydrated } from '@/store/authSlice'
import { isLocalOnlyChain } from '@/config/localChains'
import { fetchSafeInfoOnChain } from '@/services/onchain/safeInfo'

const useLoadSafeInfo = (): AsyncResult<ExtendedSafeInfo> => {
  const dispatch = useAppDispatch()
  const address = useSafeAddressFromUrl()
  const chainId = useChainId()
  const chain = useCurrentChain()
  const { safe } = useSafeInfo()
  const isStoredSafeValid = safe.chainId === chainId && safe.address.value === address
  const cache = isStoredSafeValid ? safe : undefined
  const undeployedSafe = useAppSelector((state) => selectUndeployedSafe(state, chainId, address))
  const isUserAuthenticated = useAppSelector(isAuthenticated)
  const isHydrated = useAppSelector(selectIsStoreHydrated)
  const cfSynced = useAppSelector(selectCfSafeSynced)
  const { getUndeployedSafeInfo, $isReady } = useLoadFeature(CounterfactualFeature)

  // Wait for CF sync before reporting errors for safes not found on-chain.
  // Also wait while store is hydrating — we don't yet know if user is authenticated.
  const awaitingCfSync = !isHydrated || (isUserAuthenticated && !cfSynced)

  const [undeployedData, undeployedError] = useAsync<ExtendedSafeInfo | undefined>(async () => {
    if (!undeployedSafe || !chain || !$isReady) return
    /**
     * This is the one place where we can't check for `safe.deployed` as we want to update that value
     * when the local storage is cleared, so we have to check undeployedSafe
     */
    return getUndeployedSafeInfo(undeployedSafe, address, chain)
  }, [undeployedSafe, address, chain, $isReady, getUndeployedSafeInfo])

  const {
    currentData: cgwData,
    error: cgwError,
    isLoading: cgwLoading,
  } = useSafesGetSafeV1Query(
    { chainId: chainId || '', safeAddress: address || '' },
    {
      skip: !chainId || !address,
      pollingInterval: POLLING_INTERVAL,
      // A backgrounded tab left open on a failing Safe otherwise keeps polling —
      // and reporting — indefinitely. Paired with refetchOnFocus so pausing the
      // poll costs no freshness: without it, coming back to the tab could show a
      // stale nonce, owner set or threshold for up to a full polling interval.
      skipPollingIfUnfocused: true,
      refetchOnFocus: true,
    },
  )

  // Memoize so the reference stays stable across renders when cgwData hasn't
  // changed. Without this, every render produced a new object, which feeds
  // into `safeData` → `useMemo` deps → `useUpdateStore` effect → re-dispatch
  // → re-render — a per-render loop that fires ~50 `safeInfo/set` actions
  // and ~1300 total store actions during a single navigation.
  const cgwDataWithDeployed = useMemo(() => (cgwData ? { ...cgwData, deployed: true } : undefined), [cgwData])

  // Only 404s are suppressed during CF sync — real errors (500, network) must still surface.
  const isCgw404 = !!cgwError && 'status' in cgwError && cgwError.status === 404
  const shouldLoadOnChain = Boolean(
    chain && address && isLocalOnlyChain(chain.chainId) && !cgwData && !cgwLoading && !!cgwError,
  )
  const [onChainPollCount, setOnChainPollCount] = useState(0)
  useEffect(() => {
    if (!shouldLoadOnChain) return
    const id = window.setInterval(() => setOnChainPollCount((count) => count + 1), POLLING_INTERVAL)
    return () => window.clearInterval(id)
  }, [shouldLoadOnChain])

  const lastOnChainInfo = useRef<ExtendedSafeInfo>(undefined)
  const [loadedOnChainData, onChainError, onChainFetching] = useAsync<ExtendedSafeInfo | undefined>(
    async () => {
      if (!shouldLoadOnChain || !chain || !address) return
      const info = await fetchSafeInfoOnChain(chain, address)
      // An unchanged poll keeps its reference so that it does not update the store
      if (!isEqual(lastOnChainInfo.current, info)) lastOnChainInfo.current = info
      return lastOnChainInfo.current
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shouldLoadOnChain, chain, address, onChainPollCount],
    false,
  )
  const isCurrentOnChainData =
    loadedOnChainData?.chainId === chainId && sameAddress(loadedOnChainData?.address.value, address)
  const onChainData = isCurrentOnChainData ? loadedOnChainData : undefined
  const onChainLoading = onChainFetching && !onChainData

  const suppressCgwError = (awaitingCfSync && isCgw404) || Boolean(onChainData)

  // Report only when not suppressing (CF sync + 404) and no CF fallback
  const reportedCgwError =
    cgwError && !suppressCgwError && !undeployedSafe
      ? 'message' in cgwError
        ? String(cgwError.message)
        : 'Failed to load safe info'
      : undefined

  useLogError(Errors._600, reportedCgwError)

  // Self-heal: if the safe is deployed on-chain (backend returned SafeInfo) but a
  // counterfactual entry still exists locally, remove it. The listener propagates
  // the DELETE to the backend best-effort. Covers: tab closed mid-activation,
  // prior DELETE failed, stale entry synced from another member of a space.
  useEffect(() => {
    if (cgwData && undeployedSafe && chainId && address) {
      dispatch(removeUndeployedSafe({ chainId, address }))
    }
  }, [cgwData, undeployedSafe, chainId, address, dispatch])

  // Return stored SafeInfo between polls
  const safeData = cgwDataWithDeployed ?? onChainData ?? undeployedData ?? cache
  // Convert RTK Query error to standard Error for AsyncResult compatibility
  const error = useMemo(() => {
    // Suppress only CGW 404 while waiting for CF sync, or when CF data exists in Redux
    if (cgwError && !suppressCgwError && !undeployedSafe) {
      const errorMessage =
        'message' in cgwError
          ? String(cgwError.message)
          : 'status' in cgwError
            ? `Error ${cgwError.status}`
            : 'Failed to load safe info'
      return new Error(errorMessage)
    }
    if (onChainError && !onChainData) return onChainError
    return undeployedSafe ? undeployedError : undefined
  }, [cgwError, undeployedSafe, undeployedError, suppressCgwError, onChainError, onChainData])

  // Only block on CF sync while we don't yet have on-chain data — a deployed
  // safe (cgwData truthy) shouldn't wait for the CF sync round-trip. Combined
  // with useCounterfactualSafeSync's bounded retry + always-settle behavior,
  // this also bounds the loading window when the CF endpoint 500s.
  const loading = cgwLoading || onChainLoading || (!cgwData && !onChainData && awaitingCfSync)

  return useMemo(() => [safeData, error, loading], [safeData, error, loading])
}

export default useLoadSafeInfo
