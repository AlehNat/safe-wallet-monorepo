import { faker } from '@faker-js/faker'
import { AbiCoder, Interface, ZeroAddress, ZeroHash, id as hashId, toBeHex, zeroPadValue } from 'ethers'
import { http, HttpResponse } from 'msw'
import { server } from '@/tests/server'
import { fakerChecksummedAddress } from '@/tests/test-utils'
import { getLocalChain } from '@/config/localChains'
import { fetchLocalChainTxDetails } from './txDetails'

const PENDING_TX_URL = 'http://pending.test'
const chain = getLocalChain('421614')!

const SAFE_IFACE = new Interface([
  'function getOwners()',
  'function getThreshold()',
  'function nonce()',
  'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)',
])

type RpcRequest = { id: number; method: string; params: [{ data: string }] }

const fakeHash = () => faker.string.hexadecimal({ length: 64, casing: 'lower' })

describe('details of a transaction in the pending-tx service', () => {
  const originalUrl = process.env.NEXT_PUBLIC_PENDING_TX_URL
  const safeAddress = fakerChecksummedAddress()
  const owners = [fakerChecksummedAddress(), fakerChecksummedAddress()]
  const token = fakerChecksummedAddress()
  const [safeTxHash, ethTxHash, blockHash] = [fakeHash(), fakeHash(), fakeHash()]
  const txId = `multisig_${safeAddress}_${safeTxHash}`
  const pending = {
    id: safeTxHash,
    chainId: chain.chainId,
    safeAddress,
    label: 'Safe transaction',
    createdAt: faker.date.recent().toISOString(),
    createdBy: owners[1],
    safeTxHash,
    data: {
      to: token,
      value: '0',
      data: '0x',
      operation: 0,
      gasToken: ZeroAddress,
      refundReceiver: ZeroAddress,
      nonce: 1,
    },
    signatures: [{ signer: owners[1], data: '0x' }],
  }

  const mockRpc = (nonce: number) => {
    const block = toBeHex(100)
    const log = {
      address: safeAddress,
      topics: [hashId('ExecutionSuccess(bytes32,uint256)'), safeTxHash],
      data: toBeHex(0, 32),
      blockNumber: block,
      transactionHash: ethTxHash,
      transactionIndex: '0x0',
      blockHash,
      logIndex: '0x0',
      removed: false,
    }
    const calls: Record<string, string> = {
      getOwners: AbiCoder.defaultAbiCoder().encode(['address[]'], [owners]),
      getThreshold: toBeHex(1, 32),
      nonce: toBeHex(nonce, 32),
    }
    const results: Record<string, unknown> = {
      eth_blockNumber: block,
      eth_getLogs: [log],
      eth_getTransactionByHash: {
        hash: ethTxHash,
        blockHash,
        blockNumber: block,
        transactionIndex: '0x0',
        type: '0x0',
        from: owners[0],
        to: safeAddress,
        nonce: '0x0',
        gas: '0x1',
        gasPrice: '0x1',
        value: '0x0',
        chainId: toBeHex(Number(chain.chainId)),
        input: SAFE_IFACE.encodeFunctionData('execTransaction', [
          token,
          0,
          '0x',
          0,
          0,
          0,
          0,
          ZeroAddress,
          ZeroAddress,
          '0x',
        ]),
        r: zeroPadValue('0x01', 32),
        s: zeroPadValue('0x01', 32),
        v: '0x1b',
      },
      eth_getTransactionReceipt: {
        transactionHash: ethTxHash,
        blockHash,
        blockNumber: block,
        transactionIndex: '0x0',
        from: owners[0],
        to: safeAddress,
        contractAddress: null,
        status: '0x1',
        type: '0x0',
        logs: [log],
        logsBloom: '0x',
        gasUsed: '0x1',
        cumulativeGasUsed: '0x1',
        effectiveGasPrice: '0x1',
      },
      eth_getBlockByNumber: {
        hash: blockHash,
        parentHash: ZeroHash,
        number: block,
        timestamp: toBeHex(1_700_000_000),
        nonce: '0x0000000000000000',
        difficulty: '0x0',
        gasLimit: '0x1',
        gasUsed: '0x1',
        miner: ZeroAddress,
        extraData: '0x',
        baseFeePerGas: '0x1',
        transactions: [],
      },
    }
    const answer = ({ id, method, params }: RpcRequest) => ({
      jsonrpc: '2.0',
      id,
      result:
        method === 'eth_call' ? calls[SAFE_IFACE.parseTransaction(params[0])?.name ?? ''] : (results[method] ?? null),
    })
    server.use(
      http.post(chain.publicRpcUri.value, async ({ request }) => {
        const body = (await request.json()) as RpcRequest | RpcRequest[]
        return HttpResponse.json(Array.isArray(body) ? body.map(answer) : answer(body))
      }),
    )
  }

  beforeEach(() => {
    process.env.NEXT_PUBLIC_PENDING_TX_URL = PENDING_TX_URL
    server.use(http.get(`${PENDING_TX_URL}/*`, () => HttpResponse.json({ success: true, data: { items: [pending] } })))
  })

  afterAll(() => {
    process.env.NEXT_PUBLIC_PENDING_TX_URL = originalUrl
  })

  it('awaits execution while the Safe has not used its nonce', async () => {
    mockRpc(1)

    await expect(fetchLocalChainTxDetails(chain, txId)).resolves.toMatchObject({
      txStatus: 'AWAITING_EXECUTION',
      txHash: null,
    })
  })

  it('is executed, with its hash, nonce and signer, once the Safe has used its nonce', async () => {
    mockRpc(2)

    await expect(fetchLocalChainTxDetails(chain, txId)).resolves.toMatchObject({
      txStatus: 'SUCCESS',
      txHash: ethTxHash,
      executedAt: 1_700_000_000_000,
      detailedExecutionInfo: {
        nonce: 1,
        executor: { value: owners[0] },
        confirmations: [{ signer: { value: owners[1] } }],
      },
    })
  })
})
