import { faker } from '@faker-js/faker'
import { AbiCoder, Interface, JsonRpcProvider, Wallet, toBeHex, type TransactionReceipt } from 'ethers'
import { http, HttpResponse } from 'msw'
import { server } from '@/tests/server'
import { fakerChecksummedAddress } from '@/tests/test-utils'
import { executeCallsNow } from './execute'
import {
  buildPrivateTransferCalls,
  buildViewGrantCalls,
  grantViewNow,
  listOwnersWithoutView,
  readPrivateBalanceHandle,
  shieldFromClearNow,
  unshieldNow,
  waitForUnshieldPayout,
} from './token'
import { buildValidatedInput } from './validatedInput'

const mockConfig = {
  privateErc20: fakerChecksummedAddress(),
  underlying: fakerChecksummedAddress(),
  gcAcl: fakerChecksummedAddress(),
}
const mockProvider = new JsonRpcProvider('http://rpc.test', 421614, { staticNetwork: true, batchMaxCount: 1 })

jest.mock('../config', () => ({ ...jest.requireActual('../config'), getConfidentialConfig: () => mockConfig }))
jest.mock('@/hooks/wallets/web3', () => ({ getWeb3ReadOnly: () => mockProvider }))
jest.mock('./execute', () => ({ executeCallsNow: jest.fn() }))
jest.mock('./validatedInput', () => ({ buildValidatedInput: jest.fn() }))

const mockExecute = jest.mocked(executeCallsNow)
const mockBuildInput = jest.mocked(buildValidatedInput)

const IFACE = new Interface([
  'function approve(address spender, uint256 amount)',
  'function wrap(address to, uint256 amount)',
  'function unwrap(address from, address to, bytes32 amount, bytes data)',
  'function confidentialTransfer(address to, bytes32 amount, bytes data)',
  'function confidentialBalanceOf(address account) view returns (bytes32)',
  'function permitFullViewAccess(address permittee, uint64 expirationDate)',
  'function isFullViewPermitted(address permitter, address permittee) view returns (bool)',
])

const decode = (data: string) => {
  const parsed = IFACE.parseTransaction({ data })
  return { name: parsed?.name, args: parsed?.args.toArray() }
}

type RpcRequest = { id: number; method: string; params: [{ to: string; data: string }] }

const mockRpc = (answer: (call: { to: string; data: string }) => string) =>
  server.use(
    http.post('http://rpc.test', async ({ request }) => {
      const { id, params } = (await request.json()) as RpcRequest
      return HttpResponse.json({ jsonrpc: '2.0', id, result: answer(params[0]) })
    }),
  )

describe('confidential token calls', () => {
  const safeAddress = fakerChecksummedAddress()
  const permitted = fakerChecksummedAddress()
  const missing = fakerChecksummedAddress()
  const provider = { request: jest.fn() }
  const executed = {
    hash: '0x1',
    receipt: null,
    pendingLocal: false,
    proposed: false,
    confirmationsRequired: 1,
    confirmationsSubmitted: 1,
  }

  beforeEach(() => {
    jest.clearAllMocks()
    mockExecute.mockResolvedValue(executed)
    mockRpc(({ data }) => {
      const { args } = decode(data)
      return AbiCoder.defaultAbiCoder().encode(['bool'], [args?.[0] === safeAddress && args?.[1] === permitted])
    })
  })

  it('reads the ERC-7984 balance handle', async () => {
    const handle = faker.string.hexadecimal({ length: 64, casing: 'lower' })
    mockRpc(({ to, data }) =>
      to.toLowerCase() === mockConfig.privateErc20.toLowerCase() && decode(data).name === 'confidentialBalanceOf'
        ? handle
        : '0x',
    )

    await expect(readPrivateBalanceHandle(safeAddress)).resolves.toBe(BigInt(handle))
  })

  it('lists the owners the Safe gave no full view access', async () => {
    await expect(listOwnersWithoutView(safeAddress, [permitted, missing])).resolves.toEqual([missing])
  })

  it('grants full view once to each viewer that lacks it', async () => {
    const calls = await buildViewGrantCalls({ safeAddress, viewers: [permitted, missing, missing.toLowerCase()] })

    expect(calls.map(({ to, data }) => ({ to, ...decode(data) }))).toEqual([
      { to: mockConfig.gcAcl, name: 'permitFullViewAccess', args: [missing, expect.any(BigInt)] },
    ])
  })

  it('sends no Safe transaction when every viewer has access', async () => {
    const result = await grantViewNow({ provider, viewers: [permitted], chainId: '421614', safeAddress })

    expect(result).toBeNull()
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('shields by wrapping to the Safe and granting view in the same transaction', async () => {
    await shieldFromClearNow({ provider, amount: 5n, chainId: '421614', safeAddress, viewers: [missing] })

    const { calls } = mockExecute.mock.calls[0][0]
    expect(calls.map(({ to, data }) => ({ to, ...decode(data) }))).toEqual([
      { to: mockConfig.underlying, name: 'approve', args: [mockConfig.privateErc20, 5n] },
      { to: mockConfig.privateErc20, name: 'wrap', args: [safeAddress, 5n] },
      { to: mockConfig.gcAcl, name: 'permitFullViewAccess', args: [missing, expect.any(BigInt)] },
    ])
  })

  it('transfers an amount validated for the Safe and the token', async () => {
    const amount = faker.string.hexadecimal({ length: 64, casing: 'lower' })
    const recipient = fakerChecksummedAddress()
    const signer = new Wallet(faker.string.hexadecimal({ length: 64, casing: 'lower' }))
    mockBuildInput.mockResolvedValue({ amount, data: '0x1234' })

    const calls = await buildPrivateTransferCalls({
      signer,
      aesKeyHex: 'key',
      recipient,
      amount: 9n,
      safeAddress,
      chainId: 421614,
      viewers: [permitted],
    })

    expect(mockBuildInput).toHaveBeenCalledWith({
      signer,
      aesKeyHex: 'key',
      value: 9n,
      safeAddress,
      token: mockConfig.privateErc20,
      chainId: 421614,
    })
    expect(calls.map(({ to, data }) => ({ to, ...decode(data) }))).toEqual([
      { to: mockConfig.privateErc20, name: 'confidentialTransfer', args: [recipient, amount, '0x1234'] },
    ])
  })

  it('unshields from the Safe to the Safe', async () => {
    const amount = faker.string.hexadecimal({ length: 64, casing: 'lower' })
    const signer = new Wallet(faker.string.hexadecimal({ length: 64, casing: 'lower' }))
    mockBuildInput.mockResolvedValue({ amount, data: '0x1234' })

    await unshieldNow({ provider, signer, aesKeyHex: 'key', amount: 9n, chainId: '421614', safeAddress })

    expect(mockBuildInput).toHaveBeenCalledWith(expect.objectContaining({ value: 9n, safeAddress, chainId: 421614 }))
    const { calls } = mockExecute.mock.calls[0][0]
    expect(calls.map(({ to, data }) => ({ to, ...decode(data) }))).toEqual([
      { to: mockConfig.privateErc20, name: 'unwrap', args: [safeAddress, safeAddress, amount, '0x1234'] },
    ])
  })
})

describe('waitForUnshieldPayout', () => {
  const EVENTS = new Interface([
    'event UnwrapRequested(address indexed receiver, bytes32 indexed unwrapRequestId, bytes32 amount)',
    'event UnwrapFinalized(address indexed receiver, bytes32 indexed unwrapRequestId, bytes32 encryptedAmount, uint256 cleartextAmount)',
    'event UnwrapParked(address indexed receiver, bytes32 indexed unwrapRequestId, address indexed holder, uint256 amount)',
  ])
  const safeAddress = fakerChecksummedAddress()
  const handle = faker.string.hexadecimal({ length: 64, casing: 'lower' })
  let requestId: string
  let requested: TransactionReceipt
  const log = (name: string, args: unknown[]) => ({
    address: mockConfig.privateErc20,
    ...EVENTS.encodeEventLog(name, args),
    blockNumber: toBeHex(101),
    blockHash: handle,
    transactionHash: handle,
    transactionIndex: '0x0',
    logIndex: '0x0',
    removed: false,
  })
  const receiptWith = (...logs: ReturnType<typeof log>[]) =>
    ({ blockNumber: 100, logs }) as unknown as TransactionReceipt
  // ethers answers a repeated request from its cache for 250 ms
  const fast = { timeoutMs: 1_500, intervalMs: 300 }

  const mockLogs = (...responses: ReturnType<typeof log>[][]) => {
    const filters: unknown[] = []
    server.use(
      http.post('http://rpc.test', async ({ request }) => {
        const { id, params } = (await request.json()) as { id: number; params: unknown[] }
        filters.push(params[0])
        return HttpResponse.json({ jsonrpc: '2.0', id, result: responses.shift() ?? [] })
      }),
    )
    return filters
  }

  beforeEach(() => {
    requestId = faker.string.hexadecimal({ length: 64, casing: 'lower' })
    requested = receiptWith(log('UnwrapRequested', [safeAddress, requestId, handle]))
  })

  it('reports the amount paid once the network settles this request', async () => {
    const filters = mockLogs([], [log('UnwrapFinalized', [safeAddress, requestId, handle, 7n])])

    await expect(waitForUnshieldPayout(requested, fast)).resolves.toEqual({ status: 'paid', amount: 7n })
    expect(filters[0]).toMatchObject({ topics: [expect.anything(), null, requestId], fromBlock: toBeHex(100) })
  })

  it('reports a payout the token put on hold', async () => {
    mockLogs([log('UnwrapParked', [safeAddress, requestId, safeAddress, 7n])])

    await expect(waitForUnshieldPayout(requested, fast)).resolves.toEqual({ status: 'held', amount: 7n })
  })

  it('stops waiting when the network is slow', async () => {
    mockLogs()

    await expect(waitForUnshieldPayout(requested, fast)).resolves.toEqual({ status: 'processing' })
  })

  it('does not wait for a transaction that unshields nothing', async () => {
    await expect(waitForUnshieldPayout(receiptWith(), fast)).resolves.toBeNull()
  })
})
