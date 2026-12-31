import { faker } from '@faker-js/faker'
import { AbiCoder, Interface, ZeroAddress, dataLength, solidityPacked, toBeHex } from 'ethers'
import { http, HttpResponse } from 'msw'
import { server } from '@/tests/server'
import { fakerChecksummedAddress } from '@/tests/test-utils'
import { getLocalChain } from '@/config/localChains'
import { fetchLocalChainTxDetails } from './txDetails'
import { fetchLocalChainTxQueue } from './txQueue'

const PENDING_TX_URL = 'http://pending.test'
const chain = getLocalChain('421614')!

const TOKEN_IFACE = new Interface(['function transfer(address to, uint256 amount)'])
const RPC_IFACE = new Interface([
  'function getOwners()',
  'function getThreshold()',
  'function nonce()',
  'function decimals() view returns (uint8)',
])

type RpcRequest = { id: number; params: [{ data: string }] }

const mockRpc = (decimals: number | null, nonce = 0) => {
  const answer = ({ id, params }: RpcRequest) => {
    const coder = AbiCoder.defaultAbiCoder()
    const results: Record<string, string> = {
      getOwners: coder.encode(['address[]'], [[fakerChecksummedAddress()]]),
      getThreshold: toBeHex(2, 32),
      nonce: toBeHex(nonce, 32),
      decimals: decimals === null ? '0x' : toBeHex(decimals, 32),
    }
    return { jsonrpc: '2.0', id, result: results[RPC_IFACE.parseTransaction(params[0])?.name ?? ''] }
  }
  server.use(
    http.post(chain.publicRpcUri.value, async ({ request }) => {
      const body = (await request.json()) as RpcRequest | RpcRequest[]
      return HttpResponse.json(Array.isArray(body) ? body.map(answer) : answer(body))
    }),
  )
}

describe('pending transactions on a local-only chain', () => {
  const originalUrl = process.env.NEXT_PUBLIC_PENDING_TX_URL
  const safeAddress = fakerChecksummedAddress()
  const safeTxHash = faker.string.hexadecimal({ length: 64, casing: 'lower' })
  const pending = {
    id: safeTxHash,
    chainId: chain.chainId,
    safeAddress,
    label: 'Transfer',
    createdAt: faker.date.recent().toISOString(),
    createdBy: fakerChecksummedAddress(),
    safeTxHash,
    data: {
      to: fakerChecksummedAddress(),
      value: '0',
      data: TOKEN_IFACE.encodeFunctionData('transfer', [fakerChecksummedAddress(), 2_500_000n]),
      operation: 0,
      safeTxGas: '0',
      baseGas: '0',
      gasPrice: '0',
      gasToken: ZeroAddress,
      refundReceiver: ZeroAddress,
      nonce: 0,
    },
    signatures: [],
  }

  beforeEach(() => {
    process.env.NEXT_PUBLIC_PENDING_TX_URL = PENDING_TX_URL
    server.use(http.get(`${PENDING_TX_URL}/*`, () => HttpResponse.json({ success: true, data: { items: [pending] } })))
  })

  afterAll(() => {
    process.env.NEXT_PUBLIC_PENDING_TX_URL = originalUrl
  })

  it.each([6, 18])('reports a token’s own %i decimals in the queue and the details', async (decimals) => {
    mockRpc(decimals)

    const queue = await fetchLocalChainTxQueue(chain.chainId, safeAddress)
    const details = await fetchLocalChainTxDetails(chain, `multisig_${safeAddress}_${safeTxHash}`)

    const transferInfo = expect.objectContaining({ value: '2500000', decimals })
    expect(queue.results[1]).toMatchObject({ transaction: { txInfo: { transferInfo } } })
    expect(details.txInfo).toMatchObject({ transferInfo })
  })

  it('leaves out a transaction whose nonce the Safe has already used', async () => {
    mockRpc(6, 1)

    const queue = await fetchLocalChainTxQueue(chain.chainId, safeAddress)

    expect(queue.results).toEqual([])
  })

  it('keeps the transfer in the queue without decimals when the token does not report them', async () => {
    mockRpc(null)

    const queue = await fetchLocalChainTxQueue(chain.chainId, safeAddress)

    expect(queue.results[1]).toMatchObject({
      transaction: { txInfo: { transferInfo: { value: '2500000', decimals: undefined } } },
    })
  })

  it('decodes the private transfer inside a batch', async () => {
    mockRpc(6)
    const token = fakerChecksummedAddress()
    const recipient = fakerChecksummedAddress()
    const handle = faker.string.hexadecimal({ length: 64, casing: 'lower' })
    const transfer = new Interface(['function confidentialTransfer(address,bytes32,bytes)']).encodeFunctionData(
      'confidentialTransfer',
      [recipient, handle, '0x'],
    )
    const packed = solidityPacked(
      ['uint8', 'address', 'uint256', 'uint256', 'bytes'],
      [0, token, 0, dataLength(transfer), transfer],
    )
    const batch = new Interface(['function multiSend(bytes)']).encodeFunctionData('multiSend', [packed])
    server.use(
      http.get(`${PENDING_TX_URL}/*`, () =>
        HttpResponse.json({ success: true, data: { items: [{ ...pending, data: { ...pending.data, data: batch } }] } }),
      ),
    )

    const details = await fetchLocalChainTxDetails(chain, `multisig_${safeAddress}_${safeTxHash}`)

    expect(details.txData?.dataDecoded?.parameters?.[0].valueDecoded).toEqual([
      expect.objectContaining({
        to: token,
        dataDecoded: {
          method: 'confidentialTransfer',
          parameters: [
            { name: 'to', type: 'address', value: recipient },
            { name: 'encryptedAmount', type: 'bytes32', value: handle },
          ],
        },
      }),
    ])
  })
})
