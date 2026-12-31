import { Contract, Interface, JsonRpcProvider, ZeroAddress, formatUnits, getAddress, id } from 'ethers'
import type { Chain } from '@safe-global/store/gateway/AUTO_GENERATED/chains'
import type { MultiSend, TransactionDetails } from '@safe-global/store/gateway/AUTO_GENERATED/transactions'
import { decodeMultiSendData } from '@safe-global/protocol-kit'
import { isMultiSendCalldata } from '@/utils/transaction-calldata'
import { decodePrivateSpend, getPendingTx } from '@/features/confidential/services'
import { getConfidentialConfig } from '@/features/confidential/config'
import { methodNameFromData } from '@/services/onchain/methodNames'
import type { TransferTransactionInfo } from '@safe-global/store/gateway/AUTO_GENERATED/transactions'

const ERC20_TRANSFER_IFACE = new Interface(['function transfer(address to, uint256 amount)'])

export function decodeErc20Transfer(data: string): { to: string; amount: string } | null {
  if (!data || !data.startsWith('0xa9059cbb')) return null
  try {
    const parsed = ERC20_TRANSFER_IFACE.parseTransaction({ data })
    if (!parsed || parsed.name !== 'transfer') return null
    return { to: getAddress(String(parsed.args.to)), amount: parsed.args.amount.toString() }
  } catch {
    return null
  }
}

const ERC20_DECIMALS_IFACE = new Interface(['function decimals() view returns (uint8)'])

/** Undefined when the token does not report its decimals, so that the raw amount is shown rather than a wrong one. */
export async function readErc20Decimals(chain: Chain, tokenAddress: string): Promise<number | undefined> {
  const provider = new JsonRpcProvider(rpcUrl(chain), Number(chain.chainId), { staticNetwork: true })
  try {
    return Number(await new Contract(getAddress(tokenAddress), ERC20_DECIMALS_IFACE, provider).decimals())
  } catch {
    return undefined
  }
}

export function erc20TransferTxInfo(params: {
  tokenAddress: string
  sender: string
  recipient: string
  amount: string
  decimals: number | undefined
}): TransferTransactionInfo {
  const { underlying } = getConfidentialConfig()
  const isClear = underlying && params.tokenAddress.toLowerCase() === underlying.toLowerCase()
  return {
    type: 'Transfer',
    sender: { value: getAddress(params.sender), name: null, logoUri: null },
    recipient: { value: getAddress(params.recipient), name: null, logoUri: null },
    direction: 'OUTGOING',
    transferInfo: {
      type: 'ERC20',
      tokenAddress: getAddress(params.tokenAddress),
      value: params.amount,
      tokenName: isClear ? 'USDC' : 'Token',
      tokenSymbol: isClear ? 'USDC' : 'TKN',
      decimals: params.decimals,
      trusted: true,
      imitation: false,
    },
  }
}

export function formatErc20Amount(amount: string, decimals: number): string {
  try {
    return formatUnits(amount, decimals)
  } catch {
    return amount
  }
}

const SAFE_IFACE = new Interface([
  'event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)',
  'function getOwners() view returns (address[])',
  'function nonce() view returns (uint256)',
  'function getThreshold() view returns (uint256)',
])

const EXECUTION_SUCCESS_TOPIC = id('ExecutionSuccess(bytes32,uint256)')

const LOG_CHUNK_BLOCKS = 100_000
const MAX_CHUNKS = 40

function rpcUrl(chain: Chain): string {
  return chain.publicRpcUri?.value || chain.rpcUri?.value || ''
}

function getSafeTxHashFromTxId(txId: string): string | undefined {
  if (txId.startsWith('multisig_')) return txId.slice(-66)
  if (txId.startsWith('0x') && txId.length === 66) return txId
  return undefined
}

function parseSafeAddressFromTxId(txId: string): string | undefined {
  if (!txId.startsWith('multisig_')) return undefined
  const rest = txId.slice('multisig_'.length)
  const sep = rest.indexOf('_0x')
  if (sep === -1) return undefined
  try {
    return getAddress(rest.slice(0, sep))
  } catch {
    return undefined
  }
}

function asAddressInfo(value: string) {
  return { value: getAddress(value), name: null, logoUri: null }
}

function buildDataDecoded(data: string): {
  methodName: string | null
  dataDecoded: NonNullable<MultiSend['dataDecoded']> | null
} {
  if (!data || data === '0x') return { methodName: null, dataDecoded: null }

  if (isMultiSendCalldata(data)) {
    try {
      const innerTxs = decodeMultiSendData(data)
      const valueDecoded: MultiSend[] = innerTxs.map((inner) => {
        const innerData = inner.data || '0x'
        return {
          operation: Number(inner.operation) === 1 ? 1 : 0,
          to: getAddress(inner.to),
          value: String(inner.value ?? '0'),
          data: innerData === '0x' ? null : innerData,
          dataDecoded: buildDataDecoded(innerData).dataDecoded ?? undefined,
        }
      })
      return {
        methodName: 'multiSend',
        dataDecoded: {
          method: 'multiSend',
          parameters: [
            {
              name: 'transactions',
              type: 'bytes',
              value: data,
              valueDecoded,
            },
          ],
        },
      }
    } catch {
      return { methodName: 'multiSend', dataDecoded: { method: 'multiSend', parameters: [] } }
    }
  }

  const methodName = methodNameFromData(data)
  if (!methodName) return { methodName: null, dataDecoded: null }
  const transfer = methodName === 'transfer' ? decodeErc20Transfer(data) : null
  if (transfer) {
    return {
      methodName,
      dataDecoded: {
        method: methodName,
        parameters: [
          { name: 'to', type: 'address', value: transfer.to },
          { name: 'amount', type: 'uint256', value: transfer.amount },
        ],
      },
    }
  }
  const privateSpend = decodePrivateSpend(data)
  if (privateSpend) {
    return {
      methodName,
      dataDecoded: {
        method: methodName,
        parameters: [
          ...(privateSpend.from ? [{ name: 'from', type: 'address', value: privateSpend.from }] : []),
          { name: 'to', type: 'address', value: privateSpend.recipient },
          { name: 'encryptedAmount', type: 'bytes32', value: privateSpend.handle },
        ],
      },
    }
  }
  return { methodName, dataDecoded: { method: methodName, parameters: [] } }
}

async function findExecutionSuccessLog(
  provider: JsonRpcProvider,
  safeAddress: string,
  safeTxHash: string,
  knownEthTxHash?: string,
): Promise<{ transactionHash: string; blockNumber: number; payment: string } | undefined> {
  if (knownEthTxHash) {
    const receipt = await provider.getTransactionReceipt(knownEthTxHash)
    if (receipt) {
      const log = receipt.logs.find(
        (entry) =>
          entry.address.toLowerCase() === safeAddress.toLowerCase() &&
          entry.topics[0]?.toLowerCase() === EXECUTION_SUCCESS_TOPIC.toLowerCase(),
      )
      const payment = log?.data && log.data !== '0x' ? BigInt(log.data).toString() : '0'
      return {
        transactionHash: knownEthTxHash,
        blockNumber: Number(receipt.blockNumber),
        payment,
      }
    }
  }

  const latest = await provider.getBlockNumber()
  const topicHash = `0x${safeTxHash.replace(/^0x/i, '').padStart(64, '0')}`

  let toBlock = latest
  for (let i = 0; i < MAX_CHUNKS && toBlock >= 0; i++) {
    const fromBlock = Math.max(0, toBlock - LOG_CHUNK_BLOCKS + 1)
    const logs = await provider.getLogs({
      address: safeAddress,
      topics: [EXECUTION_SUCCESS_TOPIC, topicHash],
      fromBlock,
      toBlock,
    })
    if (logs.length > 0) {
      const log = logs[logs.length - 1]
      const payment = log.data && log.data !== '0x' ? BigInt(log.data).toString() : '0'
      return {
        transactionHash: log.transactionHash,
        blockNumber: Number(log.blockNumber),
        payment,
      }
    }
    if (fromBlock === 0) break
    toBlock = fromBlock - 1
  }
  return undefined
}

export type LocalTxDetailsHints = {
  ethTxHash?: string | null
  nonce?: number
}

/**
 * Rebuild CGW-shaped transaction details from RPC for local-only chains.
 * `txId` is `multisig_${safe}_${safeTxHash}`.
 */
export async function fetchLocalChainTxDetails(
  chain: Chain,
  txId: string,
  hints: LocalTxDetailsHints = {},
): Promise<TransactionDetails> {
  const url = rpcUrl(chain)
  if (!url) throw new Error(`No RPC URL configured for chain ${chain.chainId}`)

  const safeTxHash = getSafeTxHashFromTxId(txId)
  const safeAddress = parseSafeAddressFromTxId(txId)
  if (!safeTxHash || !safeAddress) {
    throw new Error('Could not parse Safe transaction id')
  }

  const provider = new JsonRpcProvider(url, Number(chain.chainId), { staticNetwork: true })
  const address = getAddress(safeAddress)
  const safe = new Contract(address, SAFE_IFACE, provider)

  // The pending-tx service keeps a transaction after it is executed
  const [pending, safeNonce] = await Promise.all([
    getPendingTx(chain.chainId, safeAddress, safeTxHash).catch(() => undefined),
    safe.nonce() as Promise<bigint>,
  ])
  if (pending && BigInt(pending.data.nonce) >= safeNonce) {
    const data = pending.data.data || '0x'
    const dataSize = data === '0x' ? '0' : String((data.length - 2) / 2)
    const submittedAt = Date.parse(pending.createdAt) || Date.now()
    const toInfo = asAddressInfo(pending.data.to)
    const { methodName, dataDecoded } = buildDataDecoded(data)
    const transfer = decodeErc20Transfer(data)
    const [owners, threshold, decimals] = await Promise.all([
      safe.getOwners() as Promise<string[]>,
      safe.getThreshold() as Promise<bigint>,
      transfer ? readErc20Decimals(chain, pending.data.to) : undefined,
    ])
    const thresholdNum = Number(threshold)
    const submitted = pending.signatures.length

    return {
      safeAddress: getAddress(safeAddress),
      txId: txId.startsWith('multisig_') ? txId : `multisig_${getAddress(safeAddress)}_${safeTxHash}`,
      txStatus: submitted >= thresholdNum ? 'AWAITING_EXECUTION' : 'AWAITING_CONFIRMATIONS',
      txHash: null,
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
            to: toInfo,
            dataSize,
            value: String(pending.data.value ?? '0'),
            isCancellation: false,
            methodName: methodName ?? pending.label,
          },
      txData: {
        hexData: data === '0x' ? null : data,
        dataDecoded,
        to: toInfo,
        value: String(pending.data.value ?? '0'),
        operation: Number(pending.data.operation) === 1 ? 1 : 0,
      },
      detailedExecutionInfo: {
        type: 'MULTISIG',
        submittedAt,
        nonce: Number(pending.data.nonce),
        safeTxGas: String(pending.data.safeTxGas ?? '0'),
        baseGas: String(pending.data.baseGas ?? '0'),
        gasPrice: String(pending.data.gasPrice ?? '0'),
        gasToken: pending.data.gasToken,
        fee: '0',
        payment: '0',
        refundReceiver: asAddressInfo(pending.data.refundReceiver),
        safeTxHash,
        signers: owners.map((owner) => asAddressInfo(owner)),
        confirmationsRequired: thresholdNum,
        confirmations: pending.signatures.map((sig) => ({
          signer: asAddressInfo(sig.signer),
          signature: sig.data,
          submittedAt,
        })),
        rejectors: [],
        trusted: true,
      },
    }
  }

  const [match, owners, threshold] = await Promise.all([
    findExecutionSuccessLog(provider, address, safeTxHash, hints.ethTxHash || undefined),
    safe.getOwners() as Promise<string[]>,
    safe.getThreshold() as Promise<bigint>,
  ])

  if (!match) {
    throw new Error('ExecutionSuccess log not found for this Safe transaction')
  }

  const [tx, receipt, block] = await Promise.all([
    provider.getTransaction(match.transactionHash),
    provider.getTransactionReceipt(match.transactionHash),
    provider.getBlock(match.blockNumber),
  ])

  let to = address
  let value = '0'
  let data = '0x'
  let operation: 0 | 1 = 0
  let safeTxGas = '0'
  let baseGas = '0'
  let gasPrice = '0'
  let gasToken = ZeroAddress
  let refundReceiver = ZeroAddress

  if (tx?.data) {
    try {
      const parsed = SAFE_IFACE.parseTransaction({ data: tx.data, value: tx.value ?? 0n })
      if (parsed?.name === 'execTransaction') {
        to = getAddress(String(parsed.args.to))
        value = parsed.args.value.toString()
        data = String(parsed.args.data || '0x')
        operation = Number(parsed.args.operation) === 1 ? 1 : 0
        safeTxGas = parsed.args.safeTxGas.toString()
        baseGas = parsed.args.baseGas.toString()
        gasPrice = parsed.args.gasPrice.toString()
        gasToken = getAddress(String(parsed.args.gasToken))
        refundReceiver = getAddress(String(parsed.args.refundReceiver))
      }
    } catch {
      // keep defaults
    }
  }

  const executedAt = Number(block?.timestamp ?? 0) * 1000
  const dataSize = data === '0x' ? '0' : String((data.length - 2) / 2)
  const { methodName, dataDecoded } = buildDataDecoded(data)
  const thresholdNum = Number(threshold)
  const signerInfos = owners.map((owner) => asAddressInfo(owner))
  const signedBy = pending
    ? pending.signatures.map((sig) => asAddressInfo(sig.signer))
    : signerInfos.slice(0, thresholdNum)
  const confirmations = signedBy.map((signer) => ({
    signer,
    signature: null as string | null,
    submittedAt: executedAt,
  }))

  const executor = receipt?.from ? asAddressInfo(receipt.from) : tx?.from ? asAddressInfo(tx.from) : null
  const toInfo = asAddressInfo(to)

  return {
    safeAddress: address,
    txId: txId.startsWith('multisig_') ? txId : `multisig_${address}_${safeTxHash}`,
    executedAt,
    txStatus: 'SUCCESS',
    txHash: match.transactionHash,
    txInfo: {
      type: 'Custom',
      to: toInfo,
      dataSize,
      value,
      isCancellation: false,
      methodName,
    },
    txData: {
      hexData: data === '0x' ? null : data,
      dataDecoded,
      to: toInfo,
      value,
      operation,
      trustedDelegateCallTarget: null,
      addressInfoIndex: null,
      tokenInfoIndex: null,
    },
    detailedExecutionInfo: {
      type: 'MULTISIG',
      submittedAt: executedAt,
      nonce: hints.nonce ?? Number(pending?.data.nonce ?? 0),
      safeTxGas,
      baseGas,
      gasPrice,
      gasToken,
      fee: '0',
      payment: match.payment,
      refundReceiver: asAddressInfo(refundReceiver),
      safeTxHash,
      executor,
      signers: signerInfos,
      confirmationsRequired: thresholdNum,
      confirmations,
      rejectors: [],
      gasTokenInfo: null,
      trusted: true,
      proposer: confirmations[0]?.signer ?? null,
      proposedByDelegate: null,
    },
    safeAppInfo: null,
    note: null,
  }
}
