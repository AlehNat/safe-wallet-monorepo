import { faker } from '@faker-js/faker'
import { Interface, concat, dataLength, solidityPacked } from 'ethers'
import { fakerChecksummedAddress } from '@/tests/test-utils'
import { decodePrivateSpend, findPrivateSpends } from './inspectPending'

const mockToken = fakerChecksummedAddress()

jest.mock('../config', () => ({
  ...jest.requireActual('../config'),
  getConfidentialConfig: () => ({ privateErc20: mockToken }),
}))

const TOKEN_IFACE = new Interface([
  'function confidentialTransfer(address to, bytes32 amount, bytes data)',
  'function confidentialTransfer(address to, bytes32 amount)',
])
const MULTI_SEND_IFACE = new Interface(['function multiSend(bytes transactions)'])

const newTransfer = () => ({
  method: 'confidentialTransfer',
  recipient: fakerChecksummedAddress(),
  handle: faker.string.hexadecimal({ length: 64, casing: 'lower' }),
})
type Transfer = ReturnType<typeof newTransfer>
const encodeInput = ({ recipient, handle }: Transfer) =>
  TOKEN_IFACE.encodeFunctionData('confidentialTransfer(address,bytes32,bytes)', [recipient, handle, '0x1234'])
const encodeHandle = ({ recipient, handle }: Transfer) =>
  TOKEN_IFACE.encodeFunctionData('confidentialTransfer(address,bytes32)', [recipient, handle])

const multiSend = (calls: { to: string; data: string }[]) =>
  MULTI_SEND_IFACE.encodeFunctionData('multiSend', [
    concat(
      calls.map(({ to, data }) =>
        solidityPacked(['uint8', 'address', 'uint256', 'uint256', 'bytes'], [0, to, 0, dataLength(data), data]),
      ),
    ),
  ])

describe('findPrivateSpends', () => {
  it('finds a single transfer', () => {
    const transfer = newTransfer()

    expect(findPrivateSpends({ to: mockToken, data: encodeInput(transfer) })).toEqual([transfer])
  })

  it('finds every private transfer of a batch', () => {
    const [first, second] = [newTransfer(), newTransfer()]
    const data = multiSend([
      { to: mockToken, data: encodeInput(first) },
      { to: fakerChecksummedAddress(), data: encodeInput(newTransfer()) },
      { to: mockToken, data: encodeHandle(second) },
    ])

    expect(findPrivateSpends({ to: fakerChecksummedAddress(), data })).toEqual([first, second])
  })

  it('ignores the same call on another contract and calls without data', () => {
    expect(findPrivateSpends({ to: fakerChecksummedAddress(), data: encodeInput(newTransfer()) })).toEqual([])
    expect(findPrivateSpends({ to: mockToken, data: '0x' })).toEqual([])
  })
})

describe('decodePrivateSpend', () => {
  it('returns null for other calldata', () => {
    expect(decodePrivateSpend('0xa9059cbb')).toBeNull()
  })

  it('finds an unwrap, with the account it burns from', () => {
    const [from, recipient] = [fakerChecksummedAddress(), fakerChecksummedAddress()]
    const handle = faker.string.hexadecimal({ length: 64, casing: 'lower' })
    const data = new Interface(['function unwrap(address,address,bytes32,bytes)']).encodeFunctionData('unwrap', [
      from,
      recipient,
      handle,
      '0x1234',
    ])

    expect(findPrivateSpends({ to: mockToken, data })).toEqual([{ method: 'unwrap', from, recipient, handle }])
  })
})
