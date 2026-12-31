import { Buffer } from './bufferPolyfill'
import type { Signer } from 'ethers'
import { getAddress } from 'ethers'
import { getBubbleProxyBase } from '../config'
import { decryptEncryptedOutput, handleToBase64, onboardViaProxy } from './crypto'
import { getStoredUserKey, storeUserKey } from './userKeyStorage'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Sanity bound: private balances above this almost certainly mean a bad decrypt (wrong key/ACL). */
const MAX_SANE_PRIVATE_BALANCE = 10n ** 36n // 1e18 tokens at 18 decimals

async function retry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (e) {
      last = e
      const msg = e instanceof Error ? e.message.toLowerCase() : String(e).toLowerCase()
      const retryable = msg.includes('pending') || msg.includes('unknown handle') || msg.includes('temporarily')
      if (!retryable || i === attempts - 1) throw e
      await sleep(3000 * (i + 1))
    }
  }
  throw last
}

function assertSaneBalance(value: bigint): bigint {
  if (value < 0n || value > MAX_SANE_PRIVATE_BALANCE) {
    throw new Error('Decrypt produced an impossible amount: the stored Bubble key does not match this account.')
  }
  return value
}

export async function ensureUserKey(signer: Signer, chainId: number): Promise<string> {
  const address = await signer.getAddress()
  const existing = getStoredUserKey(address, chainId)
  if (existing) return existing
  const aesKeyHex = await onboardViaProxy(signer)
  storeUserKey(address, chainId, aesKeyHex)
  return aesKeyHex
}

/**
 * Decrypt a handle via Bubble `/encrypt-to-user`, encrypted to `viewerAddress`.
 *
 * When the viewer is not the owner, the owner must have granted it full view access. That also opens amounts Bubble
 * validated for the owner that no transaction has used yet, such as the one in a pending Safe transaction.
 */
export async function decryptHandleByOwner(params: {
  handle: bigint
  ownerAddress: string
  viewerAddress: string
  /** The viewer's Bubble key. */
  aesKeyHex: string
  chainId: number
}): Promise<bigint> {
  const { handle, ownerAddress, viewerAddress, aesKeyHex, chainId } = params
  if (handle === 0n) return 0n

  const data = await retry(async () => {
    const response = await fetch(`${getBubbleProxyBase()}/encrypt-to-user`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: handleToBase64(handle),
        chain_id: chainId,
        owner: getAddress(ownerAddress),
        sender: getAddress(viewerAddress),
      }),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${text}`)
    return JSON.parse(text) as { output?: string; error?: string }
  })

  if (typeof data.output !== 'string') {
    throw new Error(data.error || 'Proxy response missing output')
  }
  return assertSaneBalance(decryptEncryptedOutput(Buffer.from(data.output, 'base64'), aesKeyHex))
}
