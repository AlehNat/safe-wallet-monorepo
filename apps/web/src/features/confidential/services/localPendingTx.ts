import { getAddress } from 'ethers'
import { EthSafeSignature, EthSafeTransaction } from '@safe-global/protocol-kit'
import type { SafeTransaction, SafeTransactionData } from '@safe-global/types-kit'

export type StoredSafeSignature = {
  signer: string
  data: string
  isContractSignature?: boolean
}

/** Domain type for a pending Safe tx (persisted by pending-tx-service). */
export type LocalPendingSafeTx = {
  id: string
  chainId: string
  safeAddress: string
  label: string
  createdAt: string
  createdBy: string
  safeTxHash: string
  data: SafeTransactionData
  signatures: StoredSafeSignature[]
}

export function serializeSafeTxSignatures(safeTx: SafeTransaction): StoredSafeSignature[] {
  return Array.from(safeTx.signatures.values()).map((sig) => ({
    signer: getAddress(sig.signer),
    data: sig.data,
    isContractSignature: Boolean(sig.isContractSignature),
  }))
}

export function hydrateSafeTransaction(pending: LocalPendingSafeTx): SafeTransaction {
  const safeTx = new EthSafeTransaction({
    ...pending.data,
    value: String(pending.data.value ?? '0'),
    safeTxGas: String(pending.data.safeTxGas ?? '0'),
    baseGas: String(pending.data.baseGas ?? '0'),
    gasPrice: String(pending.data.gasPrice ?? '0'),
    nonce: Number(pending.data.nonce),
  })
  for (const sig of pending.signatures) {
    safeTx.addSignature(new EthSafeSignature(sig.signer, sig.data, sig.isContractSignature))
  }
  return safeTx
}

export function hasSignerSigned(pending: LocalPendingSafeTx, signer: string): boolean {
  const target = getAddress(signer).toLowerCase()
  return pending.signatures.some((s) => s.signer.toLowerCase() === target)
}
