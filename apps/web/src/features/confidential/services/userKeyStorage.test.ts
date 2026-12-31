import { fakerChecksummedAddress } from '@/tests/test-utils'
import { getStoredUserKey, storeUserKey } from './userKeyStorage'

let mockGcAcl = fakerChecksummedAddress()

jest.mock('../config', () => ({ getConfidentialConfig: () => ({ gcAcl: mockGcAcl }) }))

describe('userKeyStorage', () => {
  it('does not reuse a key of another Bubble deployment', () => {
    const owner = fakerChecksummedAddress()
    storeUserKey(owner, 421614, 'key')
    expect(getStoredUserKey(owner, 421614)).toBe('key')

    mockGcAcl = fakerChecksummedAddress()

    expect(getStoredUserKey(owner, 421614)).toBeNull()
  })
})
