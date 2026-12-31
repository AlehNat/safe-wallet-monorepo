import { Contract, Interface, JsonRpcProvider, getAddress } from 'ethers'
import type { Chain } from '@safe-global/store/gateway/AUTO_GENERATED/chains'
import type {
  DateLabel,
  TransactionItem,
  TransactionItemPage,
} from '@safe-global/store/gateway/AUTO_GENERATED/transactions'
import { ConflictType, TransactionListItemType } from '@safe-global/store/gateway/types'
import { methodNameFromData } from '@/services/onchain/methodNames'

const SAFE_IFACE = new Interface([
  'event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)',
  'function getThreshold() view returns (uint256)',
  'function nonce() view returns (uint256)',
])

/** Public Arbitrum Sepolia RPC caps eth_getLogs windows; chunk backwards from tip. */
const LOG_CHUNK_BLOCKS = 100_000
const MAX_CHUNKS = 40

function rpcUrl(chain: Chain): string {
  return chain.publicRpcUri?.value || chain.rpcUri?.value || ''
}

function dayStartMs(timestampSec: number): number {
  const date = new Date(timestampSec * 1000)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

type SuccessLog = Awaited<ReturnType<Contract['queryFilter']>>[number]

function isEventLog(log: SuccessLog): log is Extract<SuccessLog, { args: unknown }> {
  return 'args' in log
}

function safeTxHashFromLog(log: SuccessLog): string {
  if (isEventLog(log)) {
    const args = log.args as { txHash?: string; [key: number]: unknown }
    if (args.txHash) return String(args.txHash)
    if (args[0]) return String(args[0])
  }
  // ExecutionSuccess(bytes32 indexed txHash, …) — topic[1] is the Safe tx hash
  if (log.topics?.[1]) return log.topics[1]
  return log.transactionHash
}

async function collectExecutionSuccess(
  safe: Contract,
  latestBlock: number,
  expectedCount: number,
): Promise<SuccessLog[]> {
  const collected: SuccessLog[] = []
  let toBlock = latestBlock

  for (let i = 0; i < MAX_CHUNKS && toBlock >= 0 && collected.length < expectedCount; i++) {
    const fromBlock = Math.max(0, toBlock - LOG_CHUNK_BLOCKS + 1)
    const chunk = await safe.queryFilter(safe.filters.ExecutionSuccess(), fromBlock, toBlock)
    collected.push(...chunk)
    if (fromBlock === 0) break
    toBlock = fromBlock - 1
  }

  const byTxHash = new Map<string, SuccessLog>()
  for (const log of collected) {
    byTxHash.set(log.transactionHash, log)
  }

  return [...byTxHash.values()].sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) return Number(a.blockNumber) - Number(b.blockNumber)
    return Number(a.index) - Number(b.index)
  })
}

/**
 * CGW does not index local-only chains. Rebuild a minimal history page from
 * Safe `ExecutionSuccess` logs + `execTransaction` calldata on the public RPC.
 */
export async function fetchLocalChainTxHistory(chain: Chain, safeAddress: string): Promise<TransactionItemPage> {
  const url = rpcUrl(chain)
  if (!url) throw new Error(`No RPC URL configured for chain ${chain.chainId}`)

  const provider = new JsonRpcProvider(url, Number(chain.chainId), { staticNetwork: true })
  const address = getAddress(safeAddress)
  const safe = new Contract(address, SAFE_IFACE, provider)

  const [latestBlock, nonce, threshold] = await Promise.all([
    provider.getBlockNumber(),
    safe.nonce() as Promise<bigint>,
    safe.getThreshold() as Promise<bigint>,
  ])

  const expectedCount = Number(nonce)
  if (expectedCount === 0) {
    return { results: [], next: null, previous: null }
  }

  const logs = await collectExecutionSuccess(safe, latestBlock, expectedCount)
  const thresholdNum = Number(threshold)
  const newestFirst = [...logs].reverse()

  const rows = await Promise.all(
    newestFirst.map(async (log, newestIndex) => {
      const safeNonce = expectedCount - 1 - newestIndex
      const [tx, block] = await Promise.all([
        provider.getTransaction(log.transactionHash),
        provider.getBlock(log.blockNumber),
      ])

      let to = address
      let value = '0'
      let data = '0x'
      if (tx?.data) {
        try {
          const parsed = SAFE_IFACE.parseTransaction({ data: tx.data, value: tx.value ?? 0n })
          if (parsed?.name === 'execTransaction') {
            to = getAddress(String(parsed.args.to))
            value = parsed.args.value.toString()
            data = String(parsed.args.data || '0x')
          }
        } catch {
          // Module executions may not use execTransaction calldata.
        }
      }

      const safeTxHash = safeTxHashFromLog(log)
      const timestampSec = Number(block?.timestamp ?? 0)
      const dataSize = data === '0x' ? '0' : String((data.length - 2) / 2)

      const item: TransactionItem = {
        type: TransactionListItemType.TRANSACTION,
        conflictType: ConflictType.NONE,
        transaction: {
          id: `multisig_${address}_${safeTxHash}`,
          txHash: log.transactionHash,
          timestamp: timestampSec * 1000,
          txStatus: 'SUCCESS',
          txInfo: {
            type: 'Custom',
            to: { value: to, name: null, logoUri: null },
            dataSize,
            value,
            isCancellation: false,
            methodName: methodNameFromData(data),
          },
          executionInfo: {
            type: 'MULTISIG',
            nonce: safeNonce,
            confirmationsRequired: thresholdNum,
            confirmationsSubmitted: thresholdNum,
            missingSigners: null,
          },
        },
      }

      return { timestampSec, item }
    }),
  )

  const results: (TransactionItem | DateLabel)[] = []
  let lastDay: number | null = null
  for (const row of rows) {
    const day = dayStartMs(row.timestampSec)
    if (lastDay !== day) {
      results.push({ type: TransactionListItemType.DATE_LABEL, timestamp: day })
      lastDay = day
    }
    results.push(row.item)
  }

  return {
    results,
    next: null,
    previous: null,
    count: logs.length,
  }
}
