import { Contract, Interface, JsonRpcProvider, getAddress } from 'ethers'
import type { Balances } from '@safe-global/store/gateway/AUTO_GENERATED/balances'
import { TokenType } from '@safe-global/store/gateway/types'
import type { Chain } from '@safe-global/store/gateway/AUTO_GENERATED/chains'
import ExternalStore from '@safe-global/utils/services/ExternalStore'
import { ZERO_ADDRESS } from '@safe-global/utils/utils/constants'
import { createPortfolioBalances, type PortfolioBalances } from '@safe-global/utils/hooks/portfolioBalances'
import { displayTokenName, displayTokenSymbol, getConfidentialConfig } from '@/features/confidential/config'

const ERC20_IFACE = new Interface([
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function name() view returns (string)',
])

function rpcUrl(chain: Chain): string {
  return chain.publicRpcUri?.value || chain.rpcUri?.value || ''
}

const refreshCount = new ExternalStore<number>(0)

/** Changes whenever a transaction asks for the balances to be read again, ahead of the next poll. */
export const useLocalBalancesRefreshCount = refreshCount.useStore
export const refreshLocalChainBalances = () => refreshCount.setStore((count = 0) => count + 1)

const NO_FIAT = { fiatBalance: '0', fiatConversion: '0' } as const

/**
 * CGW does not index local-only chains (e.g. Arbitrum Sepolia). Read native ETH
 * and the configured underlying TestUSDC from RPC so the dashboard can show
 * the clear ERC-20 balance.
 */
export async function fetchLocalChainBalances(chain: Chain, safeAddress: string): Promise<PortfolioBalances> {
  const url = rpcUrl(chain)
  if (!url) throw new Error(`No RPC URL configured for chain ${chain.chainId}`)

  const provider = new JsonRpcProvider(url, Number(chain.chainId), { staticNetwork: true })
  const owner = getAddress(safeAddress)
  const { underlying } = getConfidentialConfig()

  const items: Balances['items'] = []

  if (underlying) {
    const token = new Contract(getAddress(underlying), ERC20_IFACE, provider)
    const [balance, decimals, symbol, name] = await Promise.all([
      token.balanceOf(owner) as Promise<bigint>,
      token.decimals().catch(() => 18) as Promise<bigint | number>,
      token.symbol().catch(() => 'USDC') as Promise<string>,
      token.name().catch(() => 'USDC') as Promise<string>,
    ])

    const rawSymbol = String(symbol)
    items.push({
      tokenInfo: {
        type: TokenType.ERC20,
        address: getAddress(underlying),
        decimals: Number(decimals),
        symbol: displayTokenSymbol(rawSymbol),
        name: displayTokenName(String(name), rawSymbol),
        logoUri: '',
      },
      balance: balance.toString(),
      ...NO_FIAT,
    })
  }

  const native = await provider.getBalance(owner)
  if (native > 0n) {
    items.push({
      tokenInfo: {
        type: TokenType.NATIVE_TOKEN,
        address: ZERO_ADDRESS,
        ...chain.nativeCurrency,
      },
      balance: native.toString(),
      ...NO_FIAT,
    })
  }

  return createPortfolioBalances({ items, fiatTotal: '0' })
}
