import { type ReactNode, useEffect, useState } from 'react'
import { formatUnits } from 'ethers'
import { Button } from '@/components/ui/button'
import { Typography } from '@/components/ui/typography'
import useSafeInfo from '@/hooks/useSafeInfo'
import useWallet from '@/hooks/wallets/useWallet'
import useIsSafeOwner from '@/hooks/useIsSafeOwner'
import { createWeb3 } from '@/hooks/wallets/web3'
import { isWalletRejection } from '@/utils/wallets'
import { asError } from '@safe-global/utils/services/exceptions/utils'
import { displayTokenSymbol } from '../config'
import { decryptHandleByOwner, ensureUserKey } from '../services/proxy'
import { isFullViewPermitted, readPrivateTokenMeta } from '../services/token'

/** A private-token amount: `children` until an owner with view access reveals it, then the clear value. */
const EncryptedAmount = ({ handle, children }: { handle: string; children: ReactNode }) => {
  const { safe, safeAddress } = useSafeInfo()
  const wallet = useWallet()
  const isOwner = useIsSafeOwner()
  const [amount, setAmount] = useState<string>()
  const [isRevealing, setIsRevealing] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    setAmount(undefined)
    setError(undefined)
  }, [wallet?.address, safeAddress, handle])

  const onReveal = async () => {
    if (!wallet) return
    setIsRevealing(true)
    setError(undefined)
    try {
      if (!(await isFullViewPermitted(safeAddress, wallet.address))) {
        throw new Error('This owner has no view access to the Safe’s private amounts yet')
      }
      const chainId = Number(safe.chainId)
      const aesKeyHex = await ensureUserKey(await createWeb3(wallet.provider).getSigner(), chainId)
      const [value, { symbol, decimals }] = await Promise.all([
        decryptHandleByOwner({
          handle: BigInt(handle),
          ownerAddress: safeAddress,
          viewerAddress: wallet.address,
          aesKeyHex,
          chainId,
        }),
        readPrivateTokenMeta(),
      ])
      setAmount(`${formatUnits(value, decimals)} ${displayTokenSymbol(symbol)}`)
    } catch (err) {
      setError(isWalletRejection(asError(err)) ? 'Rejected in wallet' : asError(err).message)
    } finally {
      setIsRevealing(false)
    }
  }

  if (amount) return <Typography variant="paragraph-bold">{amount}</Typography>

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <Button size="sm" variant="outline" disabled={!wallet || !isOwner || isRevealing} onClick={onReveal}>
          {isRevealing ? 'Decrypting…' : 'Reveal amount'}
        </Button>
      </div>
      {error && (
        <Typography variant="paragraph-small" className="text-[var(--color-error-main)]">
          {error}
        </Typography>
      )}
    </div>
  )
}

export default EncryptedAmount
