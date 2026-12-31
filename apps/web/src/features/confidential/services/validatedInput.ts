import {
  AbiCoder,
  type Signer,
  concat,
  dataSlice,
  getAddress,
  keccak256,
  solidityPackedKeccak256,
  toBeHex,
} from 'ethers'
import { getBubbleProxyBase } from '../config'
import { hexToBase64, prepareMessageForBubble256 } from './crypto'

const BIT_SIZE = 256
/** The type byte of a 256-bit value's handle. */
const HANDLE_TYPE_UINT256 = 6

const VALIDATE_CIPHERTEXT_TYPES = {
  ValidateCiphertext: [
    { name: 'ciphertext', type: 'bytes' },
    { name: 'bitSize', type: 'uint16' },
    { name: 'signer', type: 'address' },
    { name: 'account', type: 'address' },
    { name: 'app', type: 'address' },
  ],
}

/** The `amount` and `data` arguments of an ERC-7984 encrypted input. */
export type ValidatedInput = { amount: string; data: string }

/**
 * The handle Bubble derives from a request, without its last three bytes (the chain's handle version). It hashes the
 * ciphertext, so a response cannot pass off a handle of another amount.
 */
export function validatedHandlePrefix(request: {
  ciphertext: string
  signer: string
  account: string
  app: string
  chainId: number
}): string {
  const hash = solidityPackedKeccak256(
    ['string', 'uint256', 'address', 'address', 'address', 'uint8', 'bytes32'],
    [
      'VERIFYINPUT',
      request.chainId,
      request.app,
      request.account,
      request.signer,
      HANDLE_TYPE_UINT256,
      keccak256(request.ciphertext),
    ],
  )
  return concat([dataSlice(hash, 0, 28), toBeHex(HANDLE_TYPE_UINT256, 1)])
}

/**
 * Has Bubble validate `value`, encrypted and signed by an owner, for the Safe to spend on `token`. Only a call from the
 * Safe can use the result, and any account may submit that call.
 */
export async function buildValidatedInput(params: {
  signer: Signer
  aesKeyHex: string
  value: bigint
  safeAddress: string
  token: string
  chainId: number
}): Promise<ValidatedInput> {
  const { signer, aesKeyHex, value, chainId } = params
  const owner = getAddress(await signer.getAddress())
  const account = getAddress(params.safeAddress)
  const app = getAddress(params.token)

  const { encryptedHigh, encryptedLow } = prepareMessageForBubble256(value, owner, aesKeyHex, app)
  const ciphertext = concat([toBeHex(encryptedHigh, 32), toBeHex(encryptedLow, 32)])
  const signature = await signer.signTypedData(
    { name: 'SodaLabs MPC', version: '1', chainId },
    VALIDATE_CIPHERTEXT_TYPES,
    { ciphertext, bitSize: BIT_SIZE, signer: owner, account, app },
  )

  const response = await fetch(`${getBubbleProxyBase()}/validate-ciphertext`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ciphertext: hexToBase64(ciphertext),
      bit_size: BIT_SIZE,
      signer: owner,
      account,
      app,
      chain_id: chainId,
      user_signature: hexToBase64(signature),
    }),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`Bubble could not validate the encrypted amount: HTTP ${response.status}: ${text}`)
  }

  const { handle, mpc_signatures: signatures } = JSON.parse(text) as { handle?: string; mpc_signatures?: string[] }
  if (!handle || !signatures?.length) {
    throw new Error('Bubble returned no handle or signatures for the encrypted amount')
  }
  if (dataSlice(handle, 0, 29) !== validatedHandlePrefix({ ciphertext, signer: owner, account, app, chainId })) {
    throw new Error('Bubble returned a handle that does not match the encrypted amount')
  }
  return { amount: handle, data: AbiCoder.defaultAbiCoder().encode(['bytes[]'], [signatures]) }
}
