import { extendedSafeInfoBuilder } from '@/tests/builders/safe'
import { connectedWalletBuilder } from '@/tests/builders/wallet'
import { fakerChecksummedAddress, renderWithUserEvent, screen } from '@/tests/test-utils'
import { requirePrivateBalance } from '../services/privateBalance'
import { buildPrivateTransferCalls } from '../services/token'
import PrivateTransferFlow from './PrivateTransferFlow'

const mockWallet = connectedWalletBuilder().build()
const mockSafe = extendedSafeInfoBuilder().with({ chainId: '421614', threshold: 1 }).build()

jest.mock('@/hooks/useSafeInfo', () => ({
  __esModule: true,
  default: () => ({ safe: mockSafe, safeAddress: mockSafe.address.value, safeLoaded: true }),
}))
jest.mock('@/hooks/wallets/useWallet', () => ({
  __esModule: true,
  default: () => mockWallet,
  useSigner: () => mockWallet,
}))
jest.mock('@/hooks/wallets/web3', () => ({
  ...jest.requireActual('@/hooks/wallets/web3'),
  createWeb3: () => ({ getSigner: async () => ({}) }),
}))
jest.mock('../services/proxy', () => ({ ensureUserKey: jest.fn().mockResolvedValue('key') }))
jest.mock('../services/privateBalance', () => ({ requirePrivateBalance: jest.fn() }))
jest.mock('../services/token', () => ({
  buildPrivateTransferCalls: jest.fn(),
  listOwnersWithoutView: jest.fn().mockResolvedValue([]),
  readPrivateTokenMeta: jest.fn().mockResolvedValue({ symbol: 'cUSDC', decimals: 6 }),
}))

describe('PrivateTransferFlow', () => {
  it('stops before signing when the private balance does not cover the amount', async () => {
    jest.mocked(requirePrivateBalance).mockRejectedValue(new Error('Amount exceeds the Safe’s private balance'))
    const { user } = renderWithUserEvent(<PrivateTransferFlow />)
    await screen.findByText('Amount (cUSDC)')

    await user.type(screen.getByPlaceholderText('0x…'), fakerChecksummedAddress())
    await user.type(screen.getByPlaceholderText('0.0'), '9')
    await user.click(screen.getByRole('button', { name: 'Next' }))

    expect(await screen.findByText('Amount exceeds the Safe’s private balance')).toBeInTheDocument()
    expect(requirePrivateBalance).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 9_000_000n, viewerAddress: mockWallet.address }),
    )
    expect(buildPrivateTransferCalls).not.toHaveBeenCalled()
  })
})
