import { Interface, getAddress } from 'ethers'
import { decodeMultiSendData } from '@safe-global/protocol-kit'
import { getConfidentialConfig } from '../config'
import type { LocalPendingSafeTx } from './localPendingTx'

const PRIVATE_SPEND_IFACE = new Interface([
  'function confidentialTransfer(address to, bytes32 amount, bytes data) returns (bytes32)',
  'function confidentialTransfer(address to, bytes32 amount) returns (bytes32)',
  'function unwrap(address from, address to, bytes32 amount, bytes data) returns (bytes32)',
])

/** A private transfer, or an unwrap to the clear token. */
export type PrivateSpend = {
  method: 'confidentialTransfer' | 'unwrap'
  /** Whose tokens an unwrap burns. */
  from?: string
  recipient: string
  /** The handle of the encrypted amount. */
  handle: string
}

export function decodePrivateSpend(data: string): PrivateSpend | null {
  try {
    const parsed = PRIVATE_SPEND_IFACE.parseTransaction({ data })
    if (!parsed) return null
    const spend = { recipient: getAddress(String(parsed.args.to)), handle: String(parsed.args.amount) }
    return parsed.name === 'unwrap'
      ? { method: 'unwrap', from: getAddress(String(parsed.args.from)), ...spend }
      : { method: 'confidentialTransfer', ...spend }
  } catch {
    return null
  }
}

/** The transfers and unwraps of the private token in a Safe tx's calldata, a single call or a MultiSend. */
export function findPrivateSpends(txData: Pick<LocalPendingSafeTx['data'], 'to' | 'data'>): PrivateSpend[] {
  const { privateErc20 } = getConfidentialConfig()
  if (!privateErc20) return []

  const calls = [{ to: txData.to, data: txData.data || '0x' }]
  try {
    calls.push(...decodeMultiSendData(calls[0].data))
  } catch {
    // Not a MultiSend
  }

  return calls
    .filter((call) => getAddress(call.to) === getAddress(privateErc20))
    .map((call) => decodePrivateSpend(call.data))
    .filter((spend): spend is PrivateSpend => spend !== null)
}
