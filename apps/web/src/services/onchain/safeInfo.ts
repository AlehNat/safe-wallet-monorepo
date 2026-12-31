import { Contract, Interface, JsonRpcProvider, getAddress, ZeroAddress } from 'ethers'
import type { Chain } from '@safe-global/store/gateway/AUTO_GENERATED/chains'
import { ImplementationVersionState } from '@safe-global/store/gateway/types'
import { defaultSafeInfo } from '@safe-global/store/slices/SafeInfo/utils'
import type { ExtendedSafeInfo } from '@safe-global/store/slices/SafeInfo/types'

const EIP1967_IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'

const SAFE_READ_IFACE = new Interface([
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function nonce() view returns (uint256)',
  'function VERSION() view returns (string)',
  'function getFallbackHandler() view returns (address)',
  'function getGuard() view returns (address)',
  'function masterCopy() view returns (address)',
])

function rpcUrl(chain: Chain): string {
  return chain.publicRpcUri?.value || chain.rpcUri?.value || ''
}

function addressFromSlot(word: string): string {
  return getAddress(`0x${word.slice(-40)}`)
}

export async function fetchSafeInfoOnChain(chain: Chain, safeAddress: string): Promise<ExtendedSafeInfo> {
  const url = rpcUrl(chain)
  if (!url) throw new Error(`No RPC URL configured for chain ${chain.chainId}`)

  const provider = new JsonRpcProvider(url, Number(chain.chainId), { staticNetwork: true })
  const address = getAddress(safeAddress)
  const code = await provider.getCode(address)
  if (!code || code === '0x') {
    throw new Error('No contract at this address')
  }

  const safe = new Contract(address, SAFE_READ_IFACE, provider)
  const [owners, threshold, nonce, version] = await Promise.all([
    safe.getOwners() as Promise<string[]>,
    safe.getThreshold() as Promise<bigint>,
    safe.nonce() as Promise<bigint>,
    safe.VERSION() as Promise<string>,
  ])

  let fallbackHandler: string | undefined
  try {
    fallbackHandler = getAddress(await safe.getFallbackHandler())
  } catch {
    fallbackHandler = undefined
  }

  let guard: string | undefined
  try {
    const value = getAddress(await safe.getGuard())
    guard = value === ZeroAddress ? undefined : value
  } catch {
    guard = undefined
  }

  let implementation = ZeroAddress
  try {
    implementation = addressFromSlot(await provider.getStorage(address, EIP1967_IMPLEMENTATION_SLOT))
  } catch {
    implementation = ZeroAddress
  }
  if (implementation === ZeroAddress) {
    try {
      implementation = getAddress(await safe.masterCopy())
    } catch {
      implementation = ZeroAddress
    }
  }

  return {
    ...defaultSafeInfo,
    address: { value: address },
    chainId: chain.chainId,
    nonce: Number(nonce),
    // The queue and history reload when their tag changes
    txQueuedTag: String(nonce),
    txHistoryTag: String(nonce),
    threshold: Number(threshold),
    owners: owners.map((value) => ({ value: getAddress(value) })),
    implementation: { value: implementation },
    fallbackHandler: fallbackHandler ? { value: fallbackHandler } : null,
    guard: guard ? { value: guard } : null,
    modules: null,
    version,
    implementationVersionState: ImplementationVersionState.UNKNOWN,
    deployed: true,
  }
}
