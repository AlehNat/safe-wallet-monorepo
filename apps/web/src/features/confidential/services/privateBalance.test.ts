import { fakerChecksummedAddress } from '@/tests/test-utils'
import { requirePrivateBalance } from './privateBalance'
import { decryptHandleByOwner } from './proxy'
import { isFullViewPermitted } from './token'

jest.mock('./proxy', () => ({ decryptHandleByOwner: jest.fn() }))
jest.mock('./token', () => ({
  isFullViewPermitted: jest.fn(),
  readPrivateBalanceHandle: jest.fn().mockResolvedValue(5n),
  readPrivateTokenMeta: jest.fn().mockResolvedValue({ symbol: 'cUSDC', decimals: 6 }),
}))

describe('requirePrivateBalance', () => {
  const params = {
    safeAddress: fakerChecksummedAddress(),
    viewerAddress: fakerChecksummedAddress(),
    aesKeyHex: 'key',
    chainId: 421614,
  }

  beforeEach(() => {
    jest.mocked(isFullViewPermitted).mockResolvedValue(true)
    jest.mocked(decryptHandleByOwner).mockReset().mockResolvedValue(8_000_000n)
  })

  it('allows an amount up to the whole balance', async () => {
    await expect(requirePrivateBalance({ ...params, amount: 8_000_000n })).resolves.toEqual({
      handle: 5n,
      value: 8_000_000n,
    })
  })

  it('refuses an amount above the balance', async () => {
    await expect(requirePrivateBalance({ ...params, amount: 8_000_001n })).rejects.toThrow(
      'Amount exceeds the Safe’s private balance of 8.0 cUSDC',
    )
  })

  it('asks for view access when the owner cannot read the balance', async () => {
    jest.mocked(isFullViewPermitted).mockResolvedValue(false)

    await expect(requirePrivateBalance({ ...params, amount: 1n })).rejects.toThrow(/Grant view access/)
    expect(decryptHandleByOwner).not.toHaveBeenCalled()
  })
})
