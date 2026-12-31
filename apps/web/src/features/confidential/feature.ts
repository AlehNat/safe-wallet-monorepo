import './services/bufferPolyfill'
import ConfidentialPanel from './components/ConfidentialPanel'
import EncryptedAmount from './components/EncryptedAmount'
import type { ConfidentialContract } from './contract'

const feature: ConfidentialContract = {
  ConfidentialPanel,
  EncryptedAmount,
}

export default feature satisfies ConfidentialContract
