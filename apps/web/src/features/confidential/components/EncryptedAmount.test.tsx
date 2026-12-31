import { faker } from '@faker-js/faker'
import { extendedSafeInfoBuilder } from '@/tests/builders/safe'
import { connectedWalletBuilder } from '@/tests/builders/wallet'
import { renderWithUserEvent, screen } from '@/tests/test-utils'
import { decryptHandleByOwner } from '../services/proxy'
import { isFullViewPermitted } from '../services/token'
import EncryptedAmount from './EncryptedAmount'

let mockWallet = connectedWalletBuilder().build()
const mockSafe = extendedSafeInfoBuilder().with({ chainId: '421614', threshold: 1 }).build()

jest.mock('@/hooks/useSafeInfo', () => ({
  __esModule: true,
  default: () => ({ safe: mockSafe, safeAddress: mockSafe.address.value }),
}))
jest.mock('@/hooks/wallets/useWallet', () => ({ __esModule: true, default: () => mockWallet }))
jest.mock('@/hooks/useIsSafeOwner', () => ({ __esModule: true, default: () => true }))
jest.mock('@/hooks/wallets/web3', () => ({
  ...jest.requireActual('@/hooks/wallets/web3'),
  createWeb3: () => ({ getSigner: async () => ({}) }),
}))
jest.mock('../services/proxy', () => ({
  decryptHandleByOwner: jest.fn(),
  ensureUserKey: jest.fn().mockResolvedValue('key'),
}))
jest.mock('../services/token', () => ({
  isFullViewPermitted: jest.fn(),
  readPrivateTokenMeta: jest.fn().mockResolvedValue({ symbol: 'cUSDC', decimals: 6 }),
}))

const handle = faker.string.hexadecimal({ length: 64, casing: 'lower' })

describe('EncryptedAmount', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(isFullViewPermitted).mockResolvedValue(true)
    jest.mocked(decryptHandleByOwner).mockResolvedValue(2_500_000n)
  })

  it('replaces the handle with the clear amount for an owner with view access', async () => {
    const { user } = renderWithUserEvent(<EncryptedAmount handle={handle}>{handle}</EncryptedAmount>)

    await user.click(screen.getByRole('button', { name: 'Reveal amount' }))

    expect(await screen.findByText('2.5 cUSDC')).toBeInTheDocument()
    expect(screen.queryByText(handle)).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(decryptHandleByOwner).toHaveBeenCalledWith(
      expect.objectContaining({
        handle: BigInt(handle),
        ownerAddress: mockSafe.address.value,
        viewerAddress: mockWallet.address,
      }),
    )
  })

  it('hides the amount again when another account connects', async () => {
    const { user, rerender } = renderWithUserEvent(<EncryptedAmount handle={handle}>{handle}</EncryptedAmount>)
    await user.click(screen.getByRole('button', { name: 'Reveal amount' }))
    await screen.findByText(/2\.5 cUSDC/)

    mockWallet = connectedWalletBuilder().build()
    rerender(<EncryptedAmount handle={handle}>{handle}</EncryptedAmount>)

    expect(await screen.findByRole('button', { name: 'Reveal amount' })).toBeInTheDocument()
    expect(screen.queryByText(/2\.5 cUSDC/)).not.toBeInTheDocument()
  })

  it('does not decrypt for an owner without view access', async () => {
    jest.mocked(isFullViewPermitted).mockResolvedValue(false)
    const { user } = renderWithUserEvent(<EncryptedAmount handle={handle}>{handle}</EncryptedAmount>)

    await user.click(screen.getByRole('button', { name: 'Reveal amount' }))

    expect(await screen.findByText(/no view access/)).toBeInTheDocument()
    expect(screen.getByText(handle)).toBeInTheDocument()
    expect(decryptHandleByOwner).not.toHaveBeenCalled()
  })
})
