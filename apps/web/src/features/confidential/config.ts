export const ARBITRUM_SEPOLIA_CHAIN_ID = '421614'

export const GCACL_ADDRESSES: Record<string, string> = {
  [ARBITRUM_SEPOLIA_CHAIN_ID]: '0x151D20043d86d406428bAc0021a74CB00eDD0166',
}

const DEFAULT_BUBBLE_PROXY_URL = 'https://proxy.testnet.bubble.sodalabs.xyz'

function asAddress(value: string | undefined): string {
  const trimmed = value?.trim()
  if (!trimmed) return ''
  if (!/^0x[a-fA-F0-9]{40}$/.test(trimmed)) return ''
  return trimmed
}

export type ConfidentialConfig = {
  chainId: string
  privateErc20: string
  underlying: string
  gcAcl: string
  bubbleProxyUrl: string
}

export function getConfidentialConfig(): ConfidentialConfig {
  const chainId = process.env.NEXT_PUBLIC_CONFIDENTIAL_CHAIN_ID || ARBITRUM_SEPOLIA_CHAIN_ID
  return {
    chainId,
    privateErc20: asAddress(process.env.NEXT_PUBLIC_PRIVATE_ERC20),
    underlying: asAddress(process.env.NEXT_PUBLIC_UNDERLYING),
    gcAcl: asAddress(process.env.NEXT_PUBLIC_GCACL) || GCACL_ADDRESSES[chainId] || '',
    bubbleProxyUrl: (process.env.NEXT_PUBLIC_BUBBLE_PROXY_URL || DEFAULT_BUBBLE_PROXY_URL).replace(/\/+$/, ''),
  }
}

export function isConfidentialConfigured(): boolean {
  const config = getConfidentialConfig()
  return Boolean(config.privateErc20 && config.gcAcl)
}

/** Base URL for the pending Safe tx service (required for multisig queue). */
export function getPendingTxServiceUrl(): string {
  return (process.env.NEXT_PUBLIC_PENDING_TX_URL || '').trim().replace(/\/+$/, '')
}

export function isPendingTxServiceConfigured(): boolean {
  return Boolean(getPendingTxServiceUrl())
}

/** Client-facing labels for test tokens (on-chain symbols stay unchanged). */
const DISPLAY_SYMBOLS: Record<string, string> = {
  TUSDC: 'USDC',
  pTUSDC: 'pUSDC',
  pTUSDC2: 'pUSDC',
  cTUSDC: 'cUSDC',
}

const DISPLAY_NAMES: Record<string, string> = {
  TUSDC: 'USDC',
  'Test USDC': 'USDC',
  pTUSDC: 'Private USDC',
  pTUSDC2: 'Private USDC',
  cTUSDC: 'Confidential USDC',
}

export function displayTokenSymbol(symbol: string): string {
  return DISPLAY_SYMBOLS[symbol] ?? symbol
}

export function displayTokenName(name: string, symbol?: string): string {
  if (symbol && DISPLAY_NAMES[symbol]) return DISPLAY_NAMES[symbol]
  return DISPLAY_NAMES[name] ?? name
}

/** Same-origin rewrite in `next dev` (Bubble proxy has no CORS). */
export function getBubbleProxyBase(): string {
  if (typeof window !== 'undefined') {
    return '/bubble-proxy'
  }
  return getConfidentialConfig().bubbleProxyUrl
}
