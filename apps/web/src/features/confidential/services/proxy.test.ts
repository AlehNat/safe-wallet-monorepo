import { faker } from '@faker-js/faker'
import { getAddress, toBeHex } from 'ethers'
import { http, HttpResponse } from 'msw'
import { server } from '@/tests/server'
import { Buffer } from './bufferPolyfill'
import { handleToBase64, prepareMessageForBubble256 } from './crypto'
import { decryptHandleByOwner } from './proxy'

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

describe('decryptHandleByOwner', () => {
  const aesKeyHex = faker.string.hexadecimal({ length: 32, casing: 'lower', prefix: '' })
  const ownerAddress = newAddress()
  const viewerAddress = newAddress()
  const params = { handle: 7n, ownerAddress, viewerAddress, aesKeyHex, chainId: 421614 }

  it('reads the Safe’s amount for the viewer without a wallet signature', async () => {
    const { encryptedHigh, encryptedLow } = prepareMessageForBubble256(42n, viewerAddress, aesKeyHex, ownerAddress)
    const output = Buffer.from(
      toBeHex(encryptedHigh, 32).slice(2) + toBeHex(encryptedLow, 32).slice(2),
      'hex',
    ).toString('base64')
    let body: unknown
    server.use(
      http.post('http://bubble.test/encrypt-to-user', async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ output })
      }),
    )

    await expect(decryptHandleByOwner(params)).resolves.toBe(42n)
    expect(body).toEqual({
      handle: handleToBase64(7n),
      chain_id: 421614,
      owner: ownerAddress,
      sender: viewerAddress,
    })
  })

  it('does not call Bubble for an empty balance', async () => {
    await expect(decryptHandleByOwner({ ...params, handle: 0n })).resolves.toBe(0n)
  })

  it('fails when the viewer has no access', async () => {
    server.use(
      http.post('http://bubble.test/encrypt-to-user', () =>
        HttpResponse.json({ error: 'user is not permitted to make this operation' }, { status: 403 }),
      ),
    )

    await expect(decryptHandleByOwner(params)).rejects.toThrow('HTTP 403')
  })
})
