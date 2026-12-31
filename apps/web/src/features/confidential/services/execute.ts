import type { Eip1193Provider, TransactionReceipt } from 'ethers'
import { getAddress } from 'ethers'
import { OperationType, type MetaTransactionData, type SafeTransaction } from '@safe-global/types-kit'
import { getSafeSDKWithSigner, tryOffChainTxSigning } from '@/services/tx/tx-sender/sdk'
import { createWeb3, getWeb3ReadOnly } from '@/hooks/wallets/web3'
import { resolveTxFeeOverrides } from './txFeeOverrides'
import { getPendingTx, removePendingTx, upsertPendingTx, type LocalPendingSafeTx } from './pendingTxStore'
import { hasSignerSigned, hydrateSafeTransaction, serializeSafeTxSignatures } from './localPendingTx'

export type ExecuteCallsResult = {
  /** On-chain hash when executed; empty when waiting for more local signatures. */
  hash: string
  receipt: TransactionReceipt | null
  /** True when the Safe tx was saved for co-signers on the pending-tx service. */
  pendingLocal: boolean
  pendingId?: string
  confirmationsRequired: number
  confirmationsSubmitted: number
  /** @deprecated alias of pendingLocal for older callers */
  proposed: boolean
}

async function executeSigned(
  provider: Eip1193Provider,
  signedTx: SafeTransaction,
): Promise<{ hash: string; receipt: TransactionReceipt }> {
  const sdk = await getSafeSDKWithSigner(provider)
  const readOnly = getWeb3ReadOnly()
  if (!readOnly) throw new Error('Read-only provider not ready')

  const result = await sdk.executeTransaction(signedTx, await resolveTxFeeOverrides(readOnly))
  const receipt = await readOnly.waitForTransaction(result.hash)
  if (!receipt || receipt.status === 0) {
    throw new Error('Confidential Safe transaction reverted')
  }
  return { hash: result.hash, receipt }
}

/**
 * Build a Safe MultiSend (or single call), sign with the connected owner, then:
 * - execute immediately if threshold is met
 * - otherwise persist the signed Safe tx on pending-tx-service for co-signers
 *
 * Requires NEXT_PUBLIC_PENDING_TX_URL (no localStorage fallback).
 */
export async function executeCallsNow(params: {
  provider: Eip1193Provider
  calls: { to: string; data: string; value?: string }[]
  chainId: string
  safeAddress: string
  label?: string
}): Promise<ExecuteCallsResult> {
  if (params.calls.length === 0) {
    throw new Error('No calls to execute')
  }

  const sdk = await getSafeSDKWithSigner(params.provider)
  const sender = getAddress(
    await createWeb3(params.provider)
      .getSigner()
      .then((s) => s.getAddress()),
  )
  const transactions: MetaTransactionData[] = params.calls.map((call) => ({
    to: call.to,
    value: call.value ?? '0',
    data: call.data,
    operation: OperationType.Call,
  }))

  const safeTx =
    transactions.length === 1
      ? await sdk.createTransaction({ transactions })
      : await sdk.createTransaction({ transactions, onlyCalls: true })

  const signedTx = await tryOffChainTxSigning(safeTx, sdk)
  const threshold = Number(await sdk.getThreshold())
  const submitted = signedTx.signatures.size

  if (submitted >= threshold) {
    const { hash, receipt } = await executeSigned(params.provider, signedTx)
    return {
      hash,
      receipt,
      pendingLocal: false,
      proposed: false,
      confirmationsRequired: threshold,
      confirmationsSubmitted: submitted,
    }
  }

  const safeTxHash = await sdk.getTransactionHash(signedTx)
  const pending: LocalPendingSafeTx = {
    id: crypto.randomUUID(),
    chainId: params.chainId,
    safeAddress: getAddress(params.safeAddress),
    label: params.label || 'Confidential Safe tx',
    createdAt: new Date().toISOString(),
    createdBy: sender,
    safeTxHash,
    data: { ...signedTx.data },
    signatures: serializeSafeTxSignatures(signedTx),
  }
  await upsertPendingTx(pending)

  return {
    hash: '',
    receipt: null,
    pendingLocal: true,
    proposed: true,
    pendingId: pending.id,
    confirmationsRequired: threshold,
    confirmationsSubmitted: submitted,
  }
}

/**
 * Co-sign a stored Safe tx with the connected owner, or execute if already fully signed.
 */
export async function confirmLocalPendingTx(params: {
  provider: Eip1193Provider
  chainId: string
  safeAddress: string
  pendingId: string
}): Promise<ExecuteCallsResult> {
  const pending = await getPendingTx(params.chainId, params.safeAddress, params.pendingId)
  if (!pending) {
    throw new Error('Pending transaction not found (maybe already executed or cleared)')
  }

  const sdk = await getSafeSDKWithSigner(params.provider)
  const sender = getAddress(
    await createWeb3(params.provider)
      .getSigner()
      .then((s) => s.getAddress()),
  )
  const owners = (await sdk.getOwners()).map((o) => getAddress(o).toLowerCase())
  if (!owners.includes(sender.toLowerCase())) {
    throw new Error(`${sender} is not a Safe owner`)
  }

  const onChainNonce = Number(await sdk.getNonce())
  if (Number(pending.data.nonce) < onChainNonce) {
    await removePendingTx(params.chainId, params.safeAddress, pending.id)
    throw new Error('This transaction is stale (Safe nonce advanced). It was removed.')
  }

  let signedTx = hydrateSafeTransaction(pending)
  const expectedHash = await sdk.getTransactionHash(signedTx)
  if (expectedHash.toLowerCase() !== pending.safeTxHash.toLowerCase()) {
    await removePendingTx(params.chainId, params.safeAddress, pending.id)
    throw new Error('Transaction hash mismatch — removed. Create a new one.')
  }

  const already = hasSignerSigned(pending, sender)
  if (!already) {
    signedTx = await tryOffChainTxSigning(signedTx, sdk)
  }

  const threshold = Number(await sdk.getThreshold())
  const submitted = signedTx.signatures.size

  if (submitted >= threshold) {
    const { hash, receipt } = await executeSigned(params.provider, signedTx)
    await removePendingTx(params.chainId, params.safeAddress, pending.id)
    return {
      hash,
      receipt,
      pendingLocal: false,
      proposed: false,
      confirmationsRequired: threshold,
      confirmationsSubmitted: submitted,
    }
  }

  if (already) {
    throw new Error('This owner already signed; waiting for more signatures')
  }

  const updated: LocalPendingSafeTx = {
    ...pending,
    signatures: serializeSafeTxSignatures(signedTx),
  }
  await upsertPendingTx(updated)

  return {
    hash: '',
    receipt: null,
    pendingLocal: true,
    proposed: true,
    pendingId: pending.id,
    confirmationsRequired: threshold,
    confirmationsSubmitted: submitted,
  }
}
