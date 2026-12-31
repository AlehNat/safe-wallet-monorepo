import { localItem } from '@/services/local-storage/local'
import { getConfidentialConfig } from '../config'

const USER_KEYS_STORAGE = 'confidential-safe:bubble-user-keys'

type KeyMap = Record<string, string>

const store = localItem<KeyMap>(USER_KEYS_STORAGE)

/** Each Bubble deployment gives a user its own key, so a key is stored under the deployment's ACL too. */
function keyId(address: string, chainId: number) {
  return `${address.toLowerCase()}:${chainId}:${getConfidentialConfig().gcAcl.toLowerCase()}`
}

export function getStoredUserKey(address: string, chainId: number): string | null {
  const map = store.get() || {}
  return map[keyId(address, chainId)] || null
}

export function storeUserKey(address: string, chainId: number, aesKeyHex: string) {
  const map = store.get() || {}
  map[keyId(address, chainId)] = aesKeyHex
  store.set(map)
}

export function hasStoredUserKey(address: string, chainId: number): boolean {
  return Boolean(getStoredUserKey(address, chainId))
}
