import type {
  TransactionDetails,
  ProposeTransactionDto,
  Operation,
} from '@safe-global/store/gateway/AUTO_GENERATED/transactions'
import { cgwApi } from '@safe-global/store/gateway/AUTO_GENERATED/transactions'
import type { SafeTransaction } from '@safe-global/types-kit'
import { getAddress } from 'ethers'
import { getStoreInstance } from '@/store'
import { asError } from '@safe-global/utils/services/exceptions/utils'
import { isLocalOnlyChain } from '@/config/localChains'
import {
  getPendingTx,
  serializeSafeTxSignatures,
  upsertPendingTx,
  type LocalPendingSafeTx,
} from '@/features/confidential/services'

function localTxId(safeAddress: string, safeTxHash: string): string {
  return `multisig_${getAddress(safeAddress)}_${safeTxHash}`
}

function pendingToDetails(pending: LocalPendingSafeTx, confirmationsRequired: number): TransactionDetails {
  const data = pending.data.data || '0x'
  const dataSize = data === '0x' ? '0' : String((data.length - 2) / 2)
  const submitted = pending.signatures.length
  const submittedAt = Date.parse(pending.createdAt) || Date.now()
  const to = getAddress(pending.data.to)

  return {
    safeAddress: getAddress(pending.safeAddress),
    txId: localTxId(pending.safeAddress, pending.safeTxHash),
    txStatus: submitted >= confirmationsRequired ? 'AWAITING_EXECUTION' : 'AWAITING_CONFIRMATIONS',
    txHash: null,
    txInfo: {
      type: 'Custom',
      to: { value: to, name: null, logoUri: null },
      dataSize,
      value: String(pending.data.value ?? '0'),
      isCancellation: false,
      methodName: data.slice(0, 10).toLowerCase() === '0xa9059cbb' ? 'transfer' : pending.label,
    },
    txData: {
      hexData: data === '0x' ? null : data,
      to: { value: to, name: null, logoUri: null },
      value: String(pending.data.value ?? '0'),
      operation: (pending.data.operation ?? 0) as Operation,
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
      refundReceiver: { value: pending.data.refundReceiver, name: null, logoUri: null },
      safeTxHash: pending.safeTxHash,
      signers: pending.signatures.map((sig) => ({ value: sig.signer, name: null, logoUri: null })),
      confirmationsRequired,
      confirmations: pending.signatures.map((sig) => ({
        signer: { value: sig.signer, name: null, logoUri: null },
        signature: sig.data,
        submittedAt,
      })),
      rejectors: [],
      trusted: true,
    },
  }
}

async function proposeLocalTx(
  chainId: string,
  safeAddress: string,
  sender: string,
  tx: SafeTransaction,
  safeTxHash: string,
): Promise<TransactionDetails> {
  const existing = await getPendingTx(chainId, safeAddress, safeTxHash)
  const pending: LocalPendingSafeTx = {
    id: existing?.id || crypto.randomUUID(),
    chainId,
    safeAddress: getAddress(safeAddress),
    label: existing?.label || 'Safe transaction',
    createdAt: existing?.createdAt || new Date().toISOString(),
    createdBy: existing?.createdBy || getAddress(sender),
    safeTxHash,
    data: { ...tx.data },
    signatures: serializeSafeTxSignatures(tx),
  }
  await upsertPendingTx(pending)
  return pendingToDetails(pending, pending.signatures.length)
}

const proposeTx = async (
  chainId: string,
  safeAddress: string,
  sender: string,
  tx: SafeTransaction,
  safeTxHash: string,
  origin?: string,
): Promise<TransactionDetails> => {
  // CGW transaction service does not index local-only chains (Arb Sepolia).
  if (isLocalOnlyChain(chainId)) {
    return proposeLocalTx(chainId, safeAddress, sender, tx, safeTxHash)
  }

  const signatures = tx.signatures.size > 0 ? tx.encodedSignatures() : undefined

  const proposeTransactionDto: ProposeTransactionDto = {
    to: tx.data.to,
    value: tx.data.value?.toString() ?? '0',
    data: tx.data.data || undefined,
    nonce: tx.data.nonce.toString(),
    operation: tx.data.operation as Operation,
    safeTxGas: tx.data.safeTxGas?.toString() ?? '0',
    baseGas: tx.data.baseGas?.toString() ?? '0',
    gasPrice: tx.data.gasPrice?.toString() ?? '0',
    gasToken: tx.data.gasToken,
    refundReceiver: tx.data.refundReceiver,
    safeTxHash,
    sender,
    signature: signatures,
    origin,
  }

  const store = getStoreInstance()

  const result = await store.dispatch(
    cgwApi.endpoints.transactionsProposeTransactionV1.initiate({
      chainId,
      safeAddress,
      proposeTransactionDto,
    }),
  )

  if ('error' in result) {
    throw asError(result.error)
  }

  return result.data
}

export default proposeTx
