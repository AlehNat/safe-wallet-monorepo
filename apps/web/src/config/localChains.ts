import type { Chain } from '@safe-global/store/gateway/AUTO_GENERATED/chains'
import { FEATURES } from '@safe-global/utils/utils/chains'

/** EIP-3770 short name from protocol-kit / ethereum-lists. */
export const ARBITRUM_SEPOLIA_CHAIN_ID = '421614'
export const ARBITRUM_SEPOLIA_SHORT_NAME = 'arb-sep'

const ARBITRUM_RPC = 'https://sepolia-rollup.arbitrum.io/rpc'

/**
 * Official Safe Config / Client Gateway do not list Arbitrum Sepolia (staging CGW only
 * returns Ethereum, Polygon, Sepolia, Hoodi, Zenith). This fork supports Arbitrum Sepolia
 * only — remote chain lists are ignored.
 */
export const ARBITRUM_SEPOLIA_CHAIN: Chain = {
  chainId: ARBITRUM_SEPOLIA_CHAIN_ID,
  chainName: 'Arbitrum Sepolia',
  description: 'Arbitrum Sepolia testnet (local — not indexed by Safe Client Gateway)',
  chainLogoUri: 'https://safe-transaction-assets.safe.global/chains/42161/chain_logo.png',
  l2: true,
  isTestnet: true,
  zk: false,
  shortName: ARBITRUM_SEPOLIA_SHORT_NAME,
  transactionService: '',
  nativeCurrency: {
    name: 'Ether',
    symbol: 'ETH',
    decimals: 18,
    logoUri: 'https://safe-transaction-assets.safe.global/chains/1/currency_logo.png',
  },
  blockExplorerUriTemplate: {
    address: 'https://sepolia.arbiscan.io/address/{{address}}',
    txHash: 'https://sepolia.arbiscan.io/tx/{{txHash}}',
    api: 'https://api-sepolia.arbiscan.io/api?module={{module}}&action={{action}}&address={{address}}&apiKey={{apiKey}}',
  },
  beaconChainExplorerUriTemplate: {},
  rpcUri: { authentication: 'NO_AUTHENTICATION', value: ARBITRUM_RPC },
  safeAppsRpcUri: { authentication: 'NO_AUTHENTICATION', value: ARBITRUM_RPC },
  publicRpcUri: { authentication: 'NO_AUTHENTICATION', value: ARBITRUM_RPC },
  theme: { textColor: '#ffffff', backgroundColor: '#213147' },
  gasPrice: [],
  disabledWallets: [],
  ensRegistryAddress: null,
  features: [
    FEATURES.ERC721,
    FEATURES.EIP1559,
    FEATURES.SAFE_TX_GAS_OPTIONAL,
    FEATURES.EIP1271,
    FEATURES.COUNTERFACTUAL,
    FEATURES.SAFE_APPS,
    FEATURES.NATIVE_WALLETCONNECT,
    FEATURES.MY_ACCOUNTS,
    FEATURES.WELCOME_ACCOUNTS_REDESIGN,
    FEATURES.SEND_FLOW,
    FEATURES.DELETE_TX,
    FEATURES.SPEED_UP_TX,
    FEATURES.TX_NOTES,
  ],
  balancesProvider: { chainName: null, enabled: false },
  recommendedMasterCopyVersion: '1.4.1',
  relayer: null,
}

const LOCAL_CHAINS: Chain[] = [ARBITRUM_SEPOLIA_CHAIN]

export function isLocalOnlyChain(chainId: string): boolean {
  return LOCAL_CHAINS.some((chain) => chain.chainId === String(chainId))
}

export function getLocalChain(chainId: string): Chain | undefined {
  return LOCAL_CHAINS.find((chain) => chain.chainId === chainId)
}

/** Supported networks for this fork — Arbitrum Sepolia only. */
export function getSupportedChains(): Chain[] {
  return LOCAL_CHAINS
}

/**
 * CGW lists many chains; this PoC only supports Arbitrum Sepolia.
 * Ignore remote chain configs and expose the local list alone.
 */
export function mergeLocalChains(): Chain[] {
  return LOCAL_CHAINS
}
