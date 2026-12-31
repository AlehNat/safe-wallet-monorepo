/**
 * Pending Safe tx persistence via pending-tx-service (required).
 * No localStorage fallback — set NEXT_PUBLIC_PENDING_TX_URL.
 */
import { getAddress } from 'ethers'
import { getPendingTxServiceUrl } from '../config'
import type { LocalPendingSafeTx } from './localPendingTx'

export type { LocalPendingSafeTx }

type Envelope<T> = {
  success: boolean
  message: string
  data?: T
}

function requireServiceBase(): string {
  const base = getPendingTxServiceUrl()
  if (!base) {
    throw new Error('NEXT_PUBLIC_PENDING_TX_URL is not set — start pending-tx-service and configure the URL')
  }
  return base
}

function pendingPath(chainId: string, safeAddress: string, suffix = ''): string {
  const safe = encodeURIComponent(getAddress(safeAddress))
  return `${requireServiceBase()}/v1/safes/${encodeURIComponent(chainId)}/${safe}/pending${suffix}`
}

async function parseEnvelope<T>(response: Response): Promise<T> {
  const text = await response.text()
  let body: Envelope<T> & { detail?: string }
  try {
    body = JSON.parse(text) as Envelope<T> & { detail?: string }
  } catch {
    throw new Error(`Pending tx service: invalid JSON (${response.status})`)
  }
  if (!response.ok || body.success === false) {
    throw new Error(body.detail || body.message || `Pending tx service HTTP ${response.status}: ${text}`)
  }
  if (body.data === undefined) {
    throw new Error(body.message || 'Pending tx service response missing data')
  }
  return body.data
}

export async function listPendingTxs(chainId: string, safeAddress: string): Promise<LocalPendingSafeTx[]> {
  const data = await parseEnvelope<{ items: LocalPendingSafeTx[] }>(await fetch(pendingPath(chainId, safeAddress)))
  return data.items || []
}

export async function getPendingTx(
  chainId: string,
  safeAddress: string,
  pendingId: string,
): Promise<LocalPendingSafeTx | undefined> {
  const items = await listPendingTxs(chainId, safeAddress)
  return items.find((tx) => tx.id === pendingId || tx.safeTxHash.toLowerCase() === pendingId.toLowerCase())
}

export async function upsertPendingTx(tx: LocalPendingSafeTx): Promise<LocalPendingSafeTx> {
  const path = pendingPath(tx.chainId, tx.safeAddress, `/${encodeURIComponent(tx.safeTxHash)}`)
  return parseEnvelope<LocalPendingSafeTx>(
    await fetch(path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tx),
    }),
  )
}

export async function removePendingTx(chainId: string, safeAddress: string, pendingId: string): Promise<void> {
  const existing = await getPendingTx(chainId, safeAddress, pendingId)
  if (existing?.safeTxHash) {
    const path = pendingPath(chainId, safeAddress, `/${encodeURIComponent(existing.safeTxHash)}`)
    const res = await fetch(path, { method: 'DELETE' })
    if (res.status === 404) return
    await parseEnvelope<{ deleted: boolean }>(res)
    return
  }
  const byId = `${requireServiceBase()}/v1/safes/${encodeURIComponent(chainId)}/${encodeURIComponent(
    getAddress(safeAddress),
  )}/pending-by-id/${encodeURIComponent(pendingId)}`
  const res = await fetch(byId, { method: 'DELETE' })
  if (res.status === 404) return
  await parseEnvelope<{ deleted: boolean }>(res)
}
