import useChainId from '@/hooks/useChainId'
import useSafeInfo from '@/hooks/useSafeInfo'
import type { FeatureHandle } from '@/features/__core__'
import { getConfidentialConfig, isConfidentialConfigured } from './config'
import type { ConfidentialContract } from './contract'

export type { ConfidentialContract } from './contract'

export { getConfidentialConfig, isConfidentialConfigured, isPendingTxServiceConfigured } from './config'

function useIsConfidentialEnabled(): boolean {
  const chainId = useChainId()
  const { safe } = useSafeInfo()
  if (!isConfidentialConfigured()) return false
  const config = getConfidentialConfig()
  return chainId === config.chainId && safe.deployed
}

export const ConfidentialFeature: FeatureHandle<ConfidentialContract> = {
  name: 'confidential',
  useIsEnabled: useIsConfidentialEnabled,
  load: () => import(/* webpackMode: "lazy" */ './feature') as Promise<{ default: ConfidentialContract }>,
}
