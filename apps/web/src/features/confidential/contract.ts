import type ConfidentialPanel from './components/ConfidentialPanel'
import type EncryptedAmount from './components/EncryptedAmount'

export interface ConfidentialContract {
  ConfidentialPanel: typeof ConfidentialPanel
  EncryptedAmount: typeof EncryptedAmount
}
