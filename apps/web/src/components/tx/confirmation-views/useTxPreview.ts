import { useTransactionsPreviewTransactionV1Mutation } from '@safe-global/store/gateway/AUTO_GENERATED/transactions'
import type { TransactionPreview } from '@safe-global/store/gateway/AUTO_GENERATED/transactions'
import { Operation } from '@safe-global/store/gateway/types'
import type { SafeTransaction } from '@safe-global/types-kit'
import useSafeInfo from '@/hooks/useSafeInfo'
import { useEffect, useMemo } from 'react'
import { isLocalOnlyChain } from '@/config/localChains'

const useTxPreview = (
  safeTxData?: {
    operation: SafeTransaction['data']['operation']
    data: SafeTransaction['data']['data']
    value: SafeTransaction['data']['value']
    to: SafeTransaction['data']['to']
  },
  customSafeAddress?: string,
  txId?: string,
): [TransactionPreview | undefined, Error | undefined, boolean] => {
  const skip = !!txId || !safeTxData
  const {
    safe: { chainId },
    safeAddress,
  } = useSafeInfo()
  const address = customSafeAddress ?? safeAddress
  const { operation = Operation.CALL, data = '', to, value } = safeTxData ?? {}
  // CGW preview 404s on local-only chains (Arb Sepolia). Build a minimal preview from the tx itself.
  const localOnly = isLocalOnlyChain(chainId)
  const localPreview = useMemo<TransactionPreview | undefined>(() => {
    if (!localOnly || !safeTxData) return undefined
    const toAddress = to || address
    return {
      txInfo: {
        type: 'Custom',
        to: { value: toAddress },
        dataSize: String((data.length - 2) / 2),
        value: value || '0',
        isCancellation: false,
        methodName: 'transfer',
      },
      txData: {
        hexData: data || '0x',
        to: { value: toAddress },
        value: value || '0',
        operation,
      },
    }
  }, [localOnly, safeTxData, to, address, data, value, operation])

  const [triggerPreview, { data: txPreview, error, isLoading }] = useTransactionsPreviewTransactionV1Mutation()

  useEffect(() => {
    if (skip || localOnly) return

    triggerPreview({
      chainId,
      safeAddress: address,
      previewTransactionDto: {
        to: to || '',
        data: data || null,
        value: value || '0',
        operation,
      },
    })
  }, [skip, localOnly, chainId, address, operation, data, to, value, triggerPreview])

  if (localOnly) {
    return [localPreview, undefined, false]
  }

  return [txPreview, error as Error | undefined, isLoading]
}

export default useTxPreview
