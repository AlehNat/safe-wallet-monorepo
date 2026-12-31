import { type ReactElement, useContext, useEffect, useState } from 'react'
import { FormProvider, useForm } from 'react-hook-form'
import { isAddress, parseUnits } from 'ethers'
import { OperationType, type MetaTransactionData } from '@safe-global/types-kit'
import AssetsIcon from '@/public/images/sidebar/assets.svg'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Typography } from '@/components/ui/typography'
import { Separator } from '@/components/ui/separator'
import TxCard, { TxCardActions } from '@/components/tx-flow/common/TxCard'
import { TxFlow } from '@/components/tx-flow/TxFlow'
import { TxFlowStep } from '@/components/tx-flow/TxFlowStep'
import { TxFlowContext, type TxFlowContextType } from '@/components/tx-flow/TxFlowProvider'
import { SafeTxContext } from '@/components/tx-flow/SafeTxProvider'
import ReviewTransaction, { type ReviewTransactionProps } from '@/components/tx/ReviewTransactionV2'
import { createMultiSendCallOnlyTx, createTx } from '@/services/tx/tx-sender'
import { TxFlowType } from '@/services/analytics'
import { createWeb3 } from '@/hooks/wallets/web3'
import useWallet from '@/hooks/wallets/useWallet'
import useSafeInfo from '@/hooks/useSafeInfo'
import useAsync from '@safe-global/utils/hooks/useAsync'
import { displayTokenSymbol } from '../config'
import { requirePrivateBalance } from '../services/privateBalance'
import { ensureUserKey } from '../services/proxy'
import { buildPrivateTransferCalls, listOwnersWithoutView, readPrivateTokenMeta } from '../services/token'

export type PrivateTransferParams = {
  recipient: string
  amount: string
}

const PrivateTransferCreate = (): ReactElement => {
  const { onNext, data } = useContext(TxFlowContext) as TxFlowContextType<PrivateTransferParams>
  const formMethods = useForm<PrivateTransferParams>({
    defaultValues: data || { recipient: '', amount: '' },
    mode: 'onChange',
  })
  const { register, handleSubmit, formState } = formMethods
  const [token, tokenError] = useAsync(readPrivateTokenMeta, [])

  return (
    <TxCard>
      <FormProvider {...formMethods}>
        <form onSubmit={handleSubmit(onNext)}>
          <div className="flex flex-col gap-4">
            <div>
              <Typography variant="paragraph-mini" className="mb-1 block">
                Recipient address
              </Typography>
              <Input
                placeholder="0x…"
                {...register('recipient', {
                  required: true,
                  validate: (value) => isAddress(value.trim()) || 'Enter a valid address',
                })}
              />
            </div>
            <div>
              <Typography variant="paragraph-mini" className="mb-1 block">
                Amount{token ? ` (${displayTokenSymbol(token.symbol)})` : ''}
              </Typography>
              <Input
                placeholder="0.0"
                {...register('amount', {
                  required: true,
                  validate: (value) => {
                    try {
                      return parseUnits(value || '0', token?.decimals) > 0n || 'Enter a positive amount'
                    } catch {
                      return 'Enter a valid amount'
                    }
                  },
                })}
              />
            </div>
            <Typography variant="paragraph-small" className="text-[var(--color-primary-light)]">
              The amount stays encrypted on-chain. You sign it in your wallet first, and co-signers can reveal it in the
              shared queue.
            </Typography>
            {tokenError && (
              <Typography variant="paragraph-small" className="text-[var(--color-error-main)]">
                Could not load the private token
              </Typography>
            )}
            <Separator bleed="6" />
            <TxCardActions>
              <Button type="submit" size="submit" disabled={!formState.isValid || !token}>
                Next
              </Button>
            </TxCardActions>
          </div>
        </form>
      </FormProvider>
    </TxCard>
  )
}

const PrivateTransferReview = ({ onSubmit, children }: ReviewTransactionProps): ReactElement => {
  const { data } = useContext(TxFlowContext) as TxFlowContextType<PrivateTransferParams>
  const { setSafeTx, setSafeTxError } = useContext(SafeTxContext)
  const wallet = useWallet()
  const { safe, safeAddress } = useSafeInfo()
  const [status, setStatus] = useState('Encrypting transfer…')
  const [ready, setReady] = useState(false)
  const ownerKey = safe.owners.map((owner) => owner.value).join(',')

  useEffect(() => {
    if (!wallet?.provider || !safeAddress || !data?.recipient || !data.amount) return
    let cancelled = false

    ;(async () => {
      try {
        const owners = ownerKey ? ownerKey.split(',') : []
        if (safe.threshold > 1 && (await listOwnersWithoutView(safeAddress, owners)).length > 0) {
          throw new Error(
            'Some owners cannot view private amounts, so they could not check this transfer. Grant view access on the private balance panel first.',
          )
        }

        const { decimals } = await readPrivateTokenMeta()
        const chainId = Number(safe.chainId)
        const signer = await createWeb3(wallet.provider).getSigner()
        const aesKeyHex = await ensureUserKey(signer, chainId)
        if (cancelled) return

        const amount = parseUnits(data.amount, decimals)
        setStatus('Checking the private balance…')
        await requirePrivateBalance({ amount, safeAddress, viewerAddress: wallet.address, aesKeyHex, chainId })
        if (cancelled) return

        setStatus('Encrypting transfer…')
        const calls = await buildPrivateTransferCalls({
          signer,
          aesKeyHex,
          recipient: data.recipient.trim(),
          amount,
          safeAddress,
          chainId,
          viewers: owners,
        })
        const transactions: MetaTransactionData[] = calls.map((call) => ({
          to: call.to,
          value: '0',
          data: call.data,
          operation: OperationType.Call,
        }))

        let safeTx
        let lastError: unknown
        for (let attempt = 0; attempt < 8; attempt++) {
          try {
            safeTx =
              transactions.length > 1 ? await createMultiSendCallOnlyTx(transactions) : await createTx(transactions[0])
            break
          } catch (error) {
            lastError = error
            await new Promise((resolve) => setTimeout(resolve, 400))
          }
        }
        if (!safeTx) throw lastError instanceof Error ? lastError : new Error('Safe SDK is not ready yet')
        if (cancelled) return
        setStatus('')
        setSafeTx(safeTx)
        setReady(true)
      } catch (error) {
        if (cancelled) return
        const message = error instanceof Error ? error.message : 'Could not build the private transfer'
        setStatus(message)
        setSafeTxError(error instanceof Error ? error : new Error(message))
      }
    })()

    return () => {
      cancelled = true
    }
  }, [
    wallet?.provider,
    wallet?.address,
    safeAddress,
    safe.chainId,
    safe.threshold,
    ownerKey,
    data?.recipient,
    data?.amount,
    setSafeTx,
    setSafeTxError,
  ])

  if (!ready) {
    return (
      <TxCard>
        <Typography variant="paragraph-small">
          {status.startsWith('Encrypting') ? 'Sign the encrypted amount in your wallet…' : status}
        </Typography>
        <TxCardActions>
          <Button variant="outline" onClick={() => window.history.back()}>
            Back
          </Button>
        </TxCardActions>
      </TxCard>
    )
  }

  return (
    <ReviewTransaction onSubmit={onSubmit}>
      <Typography variant="paragraph-small">
        Private transfer of {data?.amount} to {data?.recipient}. The on-chain amount stays encrypted.
      </Typography>
      {children}
    </ReviewTransaction>
  )
}

const PrivateTransferFlow = (): ReactElement => (
  <TxFlow
    initialData={{ recipient: '', amount: '' }}
    icon={AssetsIcon}
    subtitle="Send private tokens"
    eventCategory={TxFlowType.TOKEN_TRANSFER}
    ReviewTransactionComponent={PrivateTransferReview}
  >
    <TxFlowStep title="New transaction">
      <PrivateTransferCreate />
    </TxFlowStep>
  </TxFlow>
)

export default PrivateTransferFlow
