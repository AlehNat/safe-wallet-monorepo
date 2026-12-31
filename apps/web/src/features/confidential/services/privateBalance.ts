import { formatUnits } from 'ethers'
import { displayTokenSymbol } from '../config'
import { decryptHandleByOwner } from './proxy'
import { isFullViewPermitted, readPrivateBalanceHandle, readPrivateTokenMeta } from './token'

/**
 * Throws unless the Safe's private balance covers `amount`. The token itself moves nothing, without reverting, when it
 * does not.
 */
export async function requirePrivateBalance(params: {
  amount: bigint
  safeAddress: string
  viewerAddress: string
  aesKeyHex: string
  chainId: number
}): Promise<{ handle: bigint; value: bigint }> {
  const { amount, safeAddress, viewerAddress, aesKeyHex, chainId } = params
  if (!(await isFullViewPermitted(safeAddress, viewerAddress))) {
    throw new Error(
      'This owner cannot view the private balance, so the amount cannot be checked. Grant view access on the private balance panel first.',
    )
  }

  const [handle, { symbol, decimals }] = await Promise.all([
    readPrivateBalanceHandle(safeAddress),
    readPrivateTokenMeta(),
  ])
  const value = await decryptHandleByOwner({ handle, ownerAddress: safeAddress, viewerAddress, aesKeyHex, chainId })
  if (amount > value) {
    throw new Error(
      `Amount exceeds the Safe’s private balance of ${formatUnits(value, decimals)} ${displayTokenSymbol(symbol)}`,
    )
  }
  return { handle, value }
}
