import type { QueuedItemPage, TransactionQueuedItem } from '@safe-global/store/gateway/AUTO_GENERATED/transactions'
import { ConflictType, LabelValue, TransactionListItemType } from '@safe-global/store/gateway/types'
import { Contract, Interface, JsonRpcProvider, getAddress } from 'ethers'
import type { Chain } from '@safe-global/store/gateway/AUTO_GENERATED/chains'
import { isPendingTxServiceConfigured } from '@/features/confidential/config'
import { listPendingTxs, type LocalPendingSafeTx } from '@/features/confidential/services'
import { getLocalChain } from '@/config/localChains'
import { decodeErc20Transfer, erc20TransferTxInfo, readErc20Decimals } from '@/services/onchain/txDetails'
import { methodNameFromData } from '@/services/onchain/methodNames'

const SAFE_IFACE = new Interface([
  'function getThreshold() view returns (uint256)',
  'function nonce() view returns (uint256)',
])

const UNKNOWN_SAFE_STATE = { threshold: 1, nonce: 0 }

function rpcUrl(chain: Chain): string {
  return chain.publicRpcUri?.value || chain.rpcUri?.value || ''
}

async function readSafeState(chainId: string, safeAddress: string): Promise<{ threshold: number; nonce: number }> {
  const chain = getLocalChain(chainId)
  if (!chain) return UNKNOWN_SAFE_STATE
  const url = rpcUrl(chain)
  if (!url) return UNKNOWN_SAFE_STATE
  const provider = new JsonRpcProvider(url, Number(chain.chainId), { staticNetwork: true })
  const safe = new Contract(getAddress(safeAddress), SAFE_IFACE, provider)
  try {
    const [threshold, nonce] = await Promise.all([safe.getThreshold(), safe.nonce()])
    return { threshold: Number(threshold), nonce: Number(nonce) }
  } catch {
    return UNKNOWN_SAFE_STATE
  }
}

async function pendingToQueuedItem(pending: LocalPendingSafeTx, threshold: number): Promise<TransactionQueuedItem> {
  const data = pending.data.data || '0x'
  const dataSize = data === '0x' ? '0' : String((data.length - 2) / 2)
  const submitted = pending.signatures.length
  const status = submitted >= threshold ? ('AWAITING_EXECUTION' as const) : ('AWAITING_CONFIRMATIONS' as const)

  const transfer = decodeErc20Transfer(data)
  const chain = getLocalChain(pending.chainId)
  const decimals = transfer && chain ? await readErc20Decimals(chain, pending.data.to) : undefined

  return {
    type: TransactionListItemType.TRANSACTION,
    conflictType: ConflictType.NONE,
    transaction: {
      id: pending.id.startsWith('multisig_')
        ? pending.id
        : `multisig_${getAddress(pending.safeAddress)}_${pending.safeTxHash}`,
      timestamp: Date.parse(pending.createdAt) || Date.now(),
      txStatus: status,
      txInfo: transfer
        ? erc20TransferTxInfo({
            tokenAddress: pending.data.to,
            sender: pending.safeAddress,
            recipient: transfer.to,
            amount: transfer.amount,
            decimals,
          })
        : {
            type: 'Custom',
            to: { value: getAddress(pending.data.to), name: null, logoUri: null },
            dataSize,
            value: String(pending.data.value ?? '0'),
            isCancellation: false,
            methodName: methodNameFromData(data) ?? (pending.label || null),
          },
      executionInfo: {
        type: 'MULTISIG',
        nonce: Number(pending.data.nonce),
        confirmationsRequired: threshold,
        confirmationsSubmitted: submitted,
        missingSigners: null,
      },
    },
  }
}

/**
 * CGW has no queue for local-only chains. Use pending-tx-service when configured.
 */
export async function fetchLocalChainTxQueue(chainId: string, safeAddress: string): Promise<QueuedItemPage> {
  if (!isPendingTxServiceConfigured()) {
    return { results: [], next: null, previous: null }
  }

  try {
    const [items, { threshold, nonce }] = await Promise.all([
      listPendingTxs(chainId, safeAddress),
      readSafeState(chainId, safeAddress),
    ])
    const executable = items.filter((item) => Number(item.data.nonce) >= nonce)
    const sorted = executable.sort((a, b) => Number(a.data.nonce) - Number(b.data.nonce))
    const queued = await Promise.all(sorted.map((item) => pendingToQueuedItem(item, threshold)))

    if (queued.length === 0) {
      return { results: [], next: null, previous: null }
    }

    return {
      results: [{ type: TransactionListItemType.LABEL, label: LabelValue.Next }, ...queued],
      next: null,
      previous: null,
      count: queued.length,
    }
  } catch {
    return { results: [], next: null, previous: null }
  }
}
