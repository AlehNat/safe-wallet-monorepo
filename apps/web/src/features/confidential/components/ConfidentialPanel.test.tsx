import { faker } from '@faker-js/faker'
import { Interface, type TransactionReceipt } from 'ethers'
import { extendedSafeInfoBuilder } from '@/tests/builders/safe'
import { connectedWalletBuilder } from '@/tests/builders/wallet'
import { fakerChecksummedAddress, renderWithUserEvent, screen, waitFor } from '@/tests/test-utils'
import { refreshLocalChainBalances } from '@/services/onchain/balances'
import type { LocalPendingSafeTx } from '../services/localPendingTx'
import { listPendingTxs } from '../services/pendingTxStore'
import { decryptHandleByOwner } from '../services/proxy'
import {
  grantViewNow,
  isFullViewPermitted,
  listOwnersWithoutView,
  shieldFromClearNow,
  unshieldNow,
  waitForUnshieldPayout,
} from '../services/token'
import ConfidentialPanel from './ConfidentialPanel'

const mockToken = fakerChecksummedAddress()
const mockUnderlying = fakerChecksummedAddress()
const owners = [fakerChecksummedAddress(), fakerChecksummedAddress()]
const mockWallet = connectedWalletBuilder().with({ address: owners[0] }).build()
const mockSafe = extendedSafeInfoBuilder()
  .with({ chainId: '421614', threshold: 2, nonce: 1, owners: owners.map((value) => ({ value })) })
  .build()

jest.mock('../config', () => ({
  ...jest.requireActual('../config'),
  getConfidentialConfig: () => ({ privateErc20: mockToken, underlying: mockUnderlying, gcAcl: '' }),
}))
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
jest.mock('../flows/PrivateTransferFlow', () => ({ __esModule: true, default: () => null }))
jest.mock('../services/pendingTxStore')
jest.mock('@/services/onchain/balances', () => ({ refreshLocalChainBalances: jest.fn() }))
jest.mock('../services/proxy', () => ({
  decryptHandleByOwner: jest.fn(),
  ensureUserKey: jest.fn().mockResolvedValue('key'),
}))
jest.mock('../services/token', () => ({
  grantViewNow: jest.fn(),
  isFullViewPermitted: jest.fn(),
  listOwnersWithoutView: jest.fn(),
  readPrivateBalanceHandle: jest.fn().mockResolvedValue(1n),
  readPrivateTokenMeta: jest.fn().mockResolvedValue({ symbol: 'cTUSDC', decimals: 6 }),
  readUnderlyingBalance: jest.fn().mockResolvedValue(3_000_000n),
  readUnderlyingMeta: jest.fn().mockResolvedValue({ symbol: 'USDC', decimals: 6 }),
  shieldFromClearNow: jest.fn(),
  unshieldNow: jest.fn(),
  waitForUnshieldPayout: jest.fn(),
}))

const recipient = fakerChecksummedAddress()
const handle = faker.string.hexadecimal({ length: 64, casing: 'lower' })
const pending = {
  id: faker.string.uuid(),
  chainId: '421614',
  safeAddress: mockSafe.address.value,
  label: 'Safe transaction',
  createdBy: owners[1],
  data: {
    to: mockToken,
    data: new Interface(['function confidentialTransfer(address,bytes32,bytes)']).encodeFunctionData(
      'confidentialTransfer',
      [recipient, handle, '0x'],
    ),
    nonce: 1,
  },
  signatures: [{ signer: owners[1], data: '0x' }],
} as LocalPendingSafeTx

describe('ConfidentialPanel', () => {
  beforeEach(() => {
    jest.mocked(listPendingTxs).mockResolvedValue([pending])
    jest.mocked(listOwnersWithoutView).mockResolvedValue([])
    jest.mocked(isFullViewPermitted).mockResolvedValue(true)
    jest.mocked(decryptHandleByOwner).mockResolvedValue(2_500_000n)
  })

  it('lets a co-signer reveal the amount of a pending private transfer', async () => {
    const { user } = renderWithUserEvent(<ConfidentialPanel />)

    await user.click(await screen.findByRole('button', { name: 'Reveal amount' }))

    expect(await screen.findByText('2.5 cUSDC')).toBeInTheDocument()
    expect(decryptHandleByOwner).toHaveBeenCalledWith(
      expect.objectContaining({
        handle: BigInt(handle),
        ownerAddress: mockSafe.address.value,
        viewerAddress: owners[0],
      }),
    )
  })

  it('does not list a transaction the Safe has already executed', async () => {
    const waiting = { ...pending, id: faker.string.uuid(), data: { ...pending.data, nonce: 1 } }
    const executed = { ...pending, id: faker.string.uuid(), data: { ...pending.data, nonce: 0 } }
    jest.mocked(listPendingTxs).mockResolvedValue([executed, waiting])
    renderWithUserEvent(<ConfidentialPanel />)

    expect(await screen.findByText(/nonce 1/)).toBeInTheDocument()
    expect(screen.queryByText(/nonce 0/)).not.toBeInTheDocument()
  })

  it('does not decrypt for an owner without view access', async () => {
    jest.mocked(isFullViewPermitted).mockResolvedValue(false)
    jest.mocked(decryptHandleByOwner).mockClear()
    const { user } = renderWithUserEvent(<ConfidentialPanel />)

    await user.click(await screen.findByRole('button', { name: 'Reveal amount' }))

    expect(await screen.findByText(/no view access/)).toBeInTheDocument()
    expect(decryptHandleByOwner).not.toHaveBeenCalled()
  })

  it('offers to grant view access while an owner lacks it', async () => {
    jest.mocked(listOwnersWithoutView).mockResolvedValueOnce([owners[1]])
    jest.mocked(grantViewNow).mockResolvedValue(null)
    const { user } = renderWithUserEvent(<ConfidentialPanel />)

    await user.click(await screen.findByRole('button', { name: 'Grant view access' }))

    expect(grantViewNow).toHaveBeenCalledWith(expect.objectContaining({ viewers: owners }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Grant view access' })).not.toBeInTheDocument())
  })

  it('keeps shielding and unshielding collapsed until asked for', async () => {
    const { user } = renderWithUserEvent(<ConfidentialPanel />)
    await screen.findByText(/nonce 1/)
    expect(screen.queryByRole('button', { name: 'Shield' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Shield or unshield' }))

    expect(screen.getByRole('button', { name: 'Shield' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unshield' })).toBeInTheDocument()
  })

  it('refreshes the Total balance right after shielding', async () => {
    jest.mocked(refreshLocalChainBalances).mockClear()
    jest.mocked(shieldFromClearNow).mockResolvedValue({ hash: '0x1', pendingLocal: false, proposed: false })
    const { user } = renderWithUserEvent(<ConfidentialPanel />)
    await user.click(screen.getByRole('button', { name: 'Shield or unshield' }))
    await screen.findByText('Available USDC: 3.0 USDC')

    await user.type(screen.getByLabelText('Amount (USDC)'), '2')
    await user.click(screen.getByRole('button', { name: 'Shield' }))

    expect(await screen.findByText(/^Moved 2.0 USDC to private/)).toBeInTheDocument()
    expect(refreshLocalChainBalances).toHaveBeenCalledTimes(1)
  })

  describe('unshielding', () => {
    const unshield = async (amount: string) => {
      const { user } = renderWithUserEvent(<ConfidentialPanel />)
      await user.click(screen.getByRole('button', { name: 'Shield or unshield' }))
      await user.type(await screen.findByLabelText('Amount (cUSDC)'), amount)
      await user.click(screen.getByRole('button', { name: 'Unshield' }))
    }

    beforeEach(() => {
      jest.mocked(unshieldNow).mockReset()
      jest.mocked(refreshLocalChainBalances).mockClear()
    })

    it('reports the clear amount once it is paid', async () => {
      const receipt = {} as TransactionReceipt
      jest.mocked(unshieldNow).mockResolvedValue({
        hash: '0x1',
        receipt,
        pendingLocal: false,
        proposed: false,
        confirmationsRequired: 1,
        confirmationsSubmitted: 1,
      })
      jest.mocked(waitForUnshieldPayout).mockResolvedValue({ status: 'paid', amount: 1_500_000n })

      await unshield('1.5')

      expect(await screen.findByText('Moved 1.5 USDC to the clear balance')).toBeInTheDocument()
      expect(unshieldNow).toHaveBeenCalledWith(expect.objectContaining({ amount: 1_500_000n }))
      expect(waitForUnshieldPayout).toHaveBeenCalledWith(receipt)
      expect(refreshLocalChainBalances).toHaveBeenCalled()
    })

    it('refuses more than the private balance, which the token would silently ignore', async () => {
      await unshield('2.6')

      expect(await screen.findByText(/exceeds the Safe’s private balance of 2.5 cUSDC/)).toBeInTheDocument()
      expect(unshieldNow).not.toHaveBeenCalled()
    })

    it('waits until every owner of a multisig can check the amount', async () => {
      jest.mocked(listOwnersWithoutView).mockResolvedValue([owners[1]])

      await unshield('1')

      expect(await screen.findByText(/Grant every owner view access first/)).toBeInTheDocument()
      expect(unshieldNow).not.toHaveBeenCalled()
    })
  })
})
