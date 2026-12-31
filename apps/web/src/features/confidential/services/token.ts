import {
  Contract,
  Interface,
  getAddress,
  type Eip1193Provider,
  type Provider,
  type Signer,
  type TransactionReceipt,
} from 'ethers'
import { getWeb3ReadOnly } from '@/hooks/wallets/web3'
import { getConfidentialConfig } from '../config'
import { executeCallsNow, type ExecuteCallsResult } from './execute'
import { buildValidatedInput } from './validatedInput'

export const PRIVATE_TOKEN_IFACE = new Interface([
  'function confidentialBalanceOf(address account) view returns (bytes32)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
])

export const GCACL_IFACE = new Interface([
  'function permitFullViewAccess(address permittee, uint64 expirationDate)',
  'function isFullViewPermitted(address permitter, address permittee) view returns (bool)',
])

const VIEW_TTL_SECONDS = 365n * 24n * 60n * 60n

const ERC20_IFACE = new Interface([
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function approve(address spender, uint256 amount) returns (bool)',
])

const WRAPPER_IFACE = new Interface([
  'function wrap(address to, uint256 amount) returns (bytes32)',
  'function confidentialTransfer(address to, bytes32 amount, bytes data) returns (bytes32)',
  'function unwrap(address from, address to, bytes32 amount, bytes data) returns (bytes32)',
  'event UnwrapRequested(address indexed receiver, bytes32 indexed unwrapRequestId, bytes32 amount)',
  'event UnwrapFinalized(address indexed receiver, bytes32 indexed unwrapRequestId, bytes32 encryptedAmount, uint256 cleartextAmount)',
  'event UnwrapParked(address indexed receiver, bytes32 indexed unwrapRequestId, address indexed holder, uint256 amount)',
])

function requireProvider(): Provider {
  const provider = getWeb3ReadOnly()
  if (!provider) throw new Error('Read-only provider not ready')
  return provider
}

export async function readPrivateBalanceHandle(account: string): Promise<bigint> {
  const { privateErc20 } = getConfidentialConfig()
  if (!privateErc20) throw new Error('Private token is not configured')
  const token = new Contract(privateErc20, PRIVATE_TOKEN_IFACE, requireProvider())
  return BigInt(await token.confidentialBalanceOf(account))
}

export async function readPrivateTokenMeta(): Promise<{ symbol: string; decimals: number }> {
  const { privateErc20 } = getConfidentialConfig()
  if (!privateErc20) throw new Error('Private token is not configured')
  const token = new Contract(privateErc20, PRIVATE_TOKEN_IFACE, requireProvider())
  const [symbol, decimals] = await Promise.all([token.symbol(), token.decimals()])
  return { symbol: String(symbol), decimals: Number(decimals) }
}

export async function readUnderlyingMeta(): Promise<{ symbol: string; decimals: number } | undefined> {
  const { underlying } = getConfidentialConfig()
  if (!underlying) return undefined
  const token = new Contract(underlying, ERC20_IFACE, requireProvider())
  const [symbol, decimals] = await Promise.all([token.symbol(), token.decimals()])
  return { symbol: String(symbol), decimals: Number(decimals) }
}

export async function readUnderlyingBalance(account: string): Promise<bigint> {
  const { underlying } = getConfidentialConfig()
  if (!underlying) throw new Error('Underlying token is not configured')
  const token = new Contract(underlying, ERC20_IFACE, requireProvider())
  return BigInt(await token.balanceOf(account))
}

export async function shieldFromClearNow(params: {
  provider: Eip1193Provider
  amount: bigint
  chainId: string
  safeAddress: string
  /** EOAs granted view of the Safe's private amounts (typically all Safe owners). */
  viewers?: string[]
  label?: string
}): Promise<{
  hash: string
  pendingLocal: boolean
  proposed: boolean
  pendingId?: string
  confirmationsSubmitted?: number
  confirmationsRequired?: number
}> {
  const { privateErc20, underlying } = getConfidentialConfig()
  if (!privateErc20 || !underlying) {
    throw new Error('Private token and underlying must be configured')
  }
  if (params.amount <= 0n) {
    throw new Error('Amount must be greater than 0')
  }

  const calls: { to: string; data: string; value?: string }[] = [
    {
      to: underlying,
      data: ERC20_IFACE.encodeFunctionData('approve', [privateErc20, params.amount]),
    },
    {
      to: privateErc20,
      data: WRAPPER_IFACE.encodeFunctionData('wrap', [getAddress(params.safeAddress), params.amount]),
    },
  ]

  if (params.viewers?.length) {
    calls.push(...(await buildViewGrantCalls({ safeAddress: params.safeAddress, viewers: params.viewers })))
  }

  const result = await executeCallsNow({
    provider: params.provider,
    chainId: params.chainId,
    safeAddress: params.safeAddress,
    label: params.label,
    calls,
  })
  return {
    hash: result.hash,
    pendingLocal: result.pendingLocal,
    proposed: result.proposed,
    pendingId: result.pendingId,
    confirmationsSubmitted: result.confirmationsSubmitted,
    confirmationsRequired: result.confirmationsRequired,
  }
}

/** Whether `viewer` may read every private amount of the Safe, including those of pending transactions. */
export async function isFullViewPermitted(safeAddress: string, viewer: string): Promise<boolean> {
  const { gcAcl } = getConfidentialConfig()
  if (!gcAcl) return false
  const acl = new Contract(gcAcl, GCACL_IFACE, requireProvider())
  return Boolean(await acl.isFullViewPermitted(getAddress(safeAddress), getAddress(viewer)))
}

export async function listOwnersWithoutView(safeAddress: string, owners: string[]): Promise<string[]> {
  const permitted = await Promise.all(owners.map((owner) => isFullViewPermitted(safeAddress, owner)))
  return owners.filter((_, index) => !permitted[index])
}

/** GCACL calls to grant full view to each viewer that does not already have it. */
export async function buildViewGrantCalls(params: {
  safeAddress: string
  viewers: string[]
}): Promise<{ to: string; data: string }[]> {
  const { gcAcl } = getConfidentialConfig()
  if (!gcAcl) return []

  const expiration = BigInt(Math.floor(Date.now() / 1000)) + VIEW_TTL_SECONDS
  const calls: { to: string; data: string }[] = []
  for (const viewer of new Set(params.viewers.map((address) => getAddress(address)))) {
    const already = await isFullViewPermitted(params.safeAddress, viewer).catch(() => false)
    if (already) continue
    calls.push({
      to: gcAcl,
      data: GCACL_IFACE.encodeFunctionData('permitFullViewAccess', [viewer, expiration]),
    })
  }
  return calls
}

/** Lets every viewer that cannot yet read the Safe's private amounts do so. Null when none is missing. */
export async function grantViewNow(params: {
  provider: Eip1193Provider
  viewers: string[]
  chainId: string
  safeAddress: string
}): Promise<ExecuteCallsResult | null> {
  const calls = await buildViewGrantCalls(params)
  if (calls.length === 0) return null
  return executeCallsNow({
    provider: params.provider,
    chainId: params.chainId,
    safeAddress: params.safeAddress,
    label: 'Let owners view private amounts',
    calls,
  })
}

/**
 * Build the private transfer (and any missing view grants) without signing the Safe transaction or broadcasting.
 * The signer, an owner, signs a request for Bubble to validate the encrypted amount for the Safe.
 */
export async function buildPrivateTransferCalls(params: {
  signer: Signer
  aesKeyHex: string
  recipient: string
  amount: bigint
  safeAddress: string
  chainId: number
  viewers?: string[]
}): Promise<{ to: string; data: string }[]> {
  const { privateErc20 } = getConfidentialConfig()
  if (!privateErc20) throw new Error('Private token is not configured')
  if (params.amount <= 0n) throw new Error('Amount must be greater than 0')

  const recipient = getAddress(params.recipient)
  const input = await buildValidatedInput({
    signer: params.signer,
    aesKeyHex: params.aesKeyHex,
    value: params.amount,
    safeAddress: params.safeAddress,
    token: privateErc20,
    chainId: params.chainId,
  })
  const data = WRAPPER_IFACE.encodeFunctionData('confidentialTransfer', [recipient, input.amount, input.data])
  const grants = params.viewers?.length
    ? await buildViewGrantCalls({ safeAddress: params.safeAddress, viewers: params.viewers })
    : []
  return [{ to: privateErc20, data }, ...grants]
}

/** Burns private tokens of the Safe; the MPC network then pays the clear tokens to the Safe. */
export async function unshieldNow(params: {
  provider: Eip1193Provider
  signer: Signer
  aesKeyHex: string
  amount: bigint
  chainId: string
  safeAddress: string
}): Promise<ExecuteCallsResult> {
  const { privateErc20 } = getConfidentialConfig()
  if (!privateErc20) throw new Error('Private token is not configured')
  if (params.amount <= 0n) throw new Error('Amount must be greater than 0')

  const safeAddress = getAddress(params.safeAddress)
  const input = await buildValidatedInput({
    signer: params.signer,
    aesKeyHex: params.aesKeyHex,
    value: params.amount,
    safeAddress,
    token: privateErc20,
    chainId: Number(params.chainId),
  })
  return executeCallsNow({
    provider: params.provider,
    chainId: params.chainId,
    safeAddress,
    label: 'Unshield',
    calls: [
      {
        to: privateErc20,
        data: WRAPPER_IFACE.encodeFunctionData('unwrap', [safeAddress, safeAddress, input.amount, input.data]),
      },
    ],
  })
}

/** `held` payouts stay in the token until anyone calls `claimUnwrapped`. */
export type UnshieldPayout = { status: 'paid' | 'held'; amount: bigint } | { status: 'processing' }

/** Waits for the payout an executed transaction requested. Null when it requested none. */
export async function waitForUnshieldPayout(
  receipt: TransactionReceipt,
  { timeoutMs = 120_000, intervalMs = 3_000 } = {},
): Promise<UnshieldPayout | null> {
  const { privateErc20 } = getConfidentialConfig()
  const request = receipt.logs
    .filter((log) => getAddress(log.address) === getAddress(privateErc20))
    .map((log) => WRAPPER_IFACE.parseLog(log))
    .find((event) => event?.name === 'UnwrapRequested')
  if (!request) return null

  const settledTopics = ['UnwrapFinalized', 'UnwrapParked'].map((name) => WRAPPER_IFACE.getEvent(name)!.topicHash)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const [log] = await requireProvider()
      .getLogs({
        address: privateErc20,
        topics: [settledTopics, null, request.args.unwrapRequestId],
        fromBlock: receipt.blockNumber,
      })
      .catch(() => [])
    const settled = log && WRAPPER_IFACE.parseLog(log)
    if (settled?.name === 'UnwrapFinalized') return { status: 'paid', amount: settled.args.cleartextAmount }
    if (settled) return { status: 'held', amount: settled.args.amount }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return { status: 'processing' }
}
