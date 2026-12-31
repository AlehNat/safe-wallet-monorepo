import { id } from 'ethers'
import { methodNameFromData } from './methodNames'

describe('methodNameFromData', () => {
  it.each([
    ['transfer', 'transfer(address,uint256)'],
    ['multiSend', 'multiSend(bytes)'],
    ['confidentialTransfer', 'confidentialTransfer(address,bytes32,bytes)'],
    ['confidentialTransfer', 'confidentialTransfer(address,bytes32)'],
    ['wrap', 'wrap(address,uint256)'],
    ['unwrap', 'unwrap(address,address,bytes32,bytes)'],
    ['permitFullViewAccess', 'permitFullViewAccess(address,uint64)'],
  ])('names %s from the selector of %s', (name, signature) => {
    expect(methodNameFromData(id(signature).slice(0, 10))).toBe(name)
  })

  it.each([null, undefined, '0x', '0x12345678'])('returns null for %s', (data) => {
    expect(methodNameFromData(data)).toBeNull()
  })
})
