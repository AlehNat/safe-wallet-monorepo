import { faker } from '@faker-js/faker'
import { AbiCoder, Wallet, concat, getAddress, verifyTypedData } from 'ethers'
import { http, HttpResponse } from 'msw'
import { server } from '@/tests/server'
import { Buffer } from './bufferPolyfill'
import { decryptEncryptedOutput } from './crypto'
import { buildValidatedInput, validatedHandlePrefix } from './validatedInput'

const PROXY = 'http://bubble.test'
const CHAIN_ID = 421614
const HANDLE_VERSION = '0x000000'

jest.mock('soda-sdk', () => {
  const xor = (key: Uint8Array, block: Uint8Array) => block.map((byte, i) => byte ^ key[i])
  return {
    encrypt: (key: Uint8Array, block: Uint8Array) => ({ ciphertext: xor(key, block), r: new Uint8Array(16) }),
    decrypt: (key: Uint8Array, _r1: Uint8Array, high: Uint8Array, _r2: Uint8Array, low: Uint8Array) =>
      new Uint8Array([...xor(key, high), ...xor(key, low)]),
  }
})

const newAddress = () => getAddress(faker.finance.ethereumAddress())

jest.mock('../config', () => ({
  ...jest.requireActual('../config'),
  getBubbleProxyBase: () => 'http://bubble.test',
}))

type RequestBody = {
  ciphertext: string
  bit_size: number
  signer: string
  account: string
  app: string
  chain_id: number
  user_signature: string
}

const fromBase64 = (value: string) => `0x${Buffer.from(value, 'base64').toString('hex')}`

describe('buildValidatedInput', () => {
  const signer = new Wallet(faker.string.hexadecimal({ length: 64, casing: 'lower' }))
  const aesKeyHex = faker.string.hexadecimal({ length: 32, casing: 'lower', prefix: '' })
  const signatures = [
    faker.string.hexadecimal({ length: 130, casing: 'lower' }),
    faker.string.hexadecimal({ length: 130, casing: 'lower' }),
  ]
  const safeAddress = newAddress()
  const token = newAddress()
  const build = (value = 100n) =>
    buildValidatedInput({ signer, aesKeyHex, value, safeAddress, token, chainId: CHAIN_ID })

  const handleFor = (body: RequestBody) =>
    concat([
      validatedHandlePrefix({
        ciphertext: fromBase64(body.ciphertext),
        signer: body.signer,
        account: body.account,
        app: body.app,
        chainId: body.chain_id,
      }),
      HANDLE_VERSION,
    ])

  const respond = (toResponse: (body: RequestBody) => Response) => {
    const requests: RequestBody[] = []
    server.use(
      http.post(`${PROXY}/validate-ciphertext`, async ({ request }) => {
        const body = (await request.json()) as RequestBody
        requests.push(body)
        return toResponse(body)
      }),
    )
    return requests
  }

  it('asks Bubble to validate the owner’s ciphertext for the Safe and returns the token arguments', async () => {
    const requests = respond((body) => HttpResponse.json({ handle: handleFor(body), mpc_signatures: signatures }))

    const input = await build()

    const [body] = requests
    expect(body).toMatchObject({ signer: signer.address, account: safeAddress, app: token, bit_size: 256 })
    expect(decryptEncryptedOutput(Buffer.from(body.ciphertext, 'base64'), aesKeyHex)).toBe(100n)
    expect(input.amount).toBe(handleFor(body))
    expect([...AbiCoder.defaultAbiCoder().decode(['bytes[]'], input.data)[0]]).toEqual(signatures)
  })

  it('signs the request as the owner, bound to the chain, the Safe and the token', async () => {
    const requests = respond((body) => HttpResponse.json({ handle: handleFor(body), mpc_signatures: signatures }))

    await build()

    const [body] = requests
    const recovered = verifyTypedData(
      { name: 'SodaLabs MPC', version: '1', chainId: CHAIN_ID },
      {
        ValidateCiphertext: [
          { name: 'ciphertext', type: 'bytes' },
          { name: 'bitSize', type: 'uint16' },
          { name: 'signer', type: 'address' },
          { name: 'account', type: 'address' },
          { name: 'app', type: 'address' },
        ],
      },
      {
        ciphertext: fromBase64(body.ciphertext),
        bitSize: 256,
        signer: signer.address,
        account: safeAddress,
        app: token,
      },
      fromBase64(body.user_signature),
    )
    expect(recovered).toBe(signer.address)
  })

  it('refuses the handle of another request', async () => {
    respond((body) =>
      HttpResponse.json({
        handle: handleFor({ ...body, account: newAddress() }),
        mpc_signatures: signatures,
      }),
    )

    await expect(build()).rejects.toThrow('does not match the encrypted amount')
  })

  it('refuses a response without signatures', async () => {
    respond((body) => HttpResponse.json({ handle: handleFor(body), mpc_signatures: [] }))

    await expect(build()).rejects.toThrow('no handle or signatures')
  })

  it('reports why Bubble refused', async () => {
    respond(() => HttpResponse.json({ error: 'Chain ID not supported' }, { status: 400 }))

    await expect(build()).rejects.toThrow(/HTTP 400.*Chain ID not supported/)
  })
})

describe('validatedHandlePrefix', () => {
  it('matches a handle the Bubble testnet returned', () => {
    const handle = '0xc9fb1bd7b96df8a83f7cb150f7f837cada07dae8a7635a0887d8056906000000'

    expect(
      validatedHandlePrefix({
        ciphertext:
          '0x9468d6cfcd8f0c456d1031847064802b039ea9ee45d46e73b950f262983fd9f10dd09cef9222809c58c49fd1d77558e43cec830e8e631849af7a08b284270dff',
        signer: '0x3b35fF6f8FA7A088D83a3e187EB7b5090df9bBb0',
        account: '0x15bE30E30aF01D547f77D6079e80c974615c8f32',
        app: '0x685f4777d4619081a86eeBB9b9C69a24F53EddC9',
        chainId: 421614,
      }),
    ).toBe(handle.slice(0, 60))
  })
})
