import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { formatUnits, parseUnits, type TransactionReceipt } from 'ethers'
import { createWeb3 } from '@/hooks/wallets/web3'
import { ArrowUpRight, QrCode } from 'lucide-react'
import { ActionBar, ActionButton } from '@/components/common/ActionBar'
import QrCodeButton from '@/components/common/QrCodeButton'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import { Typography } from '@/components/ui/typography'
import { InfoTooltip } from '@/components/common/InfoTooltip'
import useSafeInfo from '@/hooks/useSafeInfo'
import useWallet from '@/hooks/wallets/useWallet'
import useIsSafeOwner from '@/hooks/useIsSafeOwner'
import { useAppDispatch } from '@/store'
import { showNotification } from '@/store/notificationsSlice'
import { isWalletRejection } from '@/utils/wallets'
import { asError } from '@safe-global/utils/services/exceptions/utils'
import { POLLING_INTERVAL } from '@/config/constants'
import { displayTokenSymbol, getConfidentialConfig } from '../config'
import { TxModalContext } from '@/components/tx-flow'
import PrivateTransferFlow from '../flows/PrivateTransferFlow'
import EncryptedAmount from './EncryptedAmount'
import MoveTokensForm from './MoveTokensForm'
import { hasStoredUserKey } from '../services/userKeyStorage'
import { confirmLocalPendingTx } from '../services/execute'
import { hasSignerSigned, type LocalPendingSafeTx } from '../services/localPendingTx'
import { listPendingTxs, removePendingTx } from '../services/pendingTxStore'
import { findPrivateSpends } from '../services/inspectPending'
import { refreshLocalChainBalances } from '@/services/onchain/balances'
import { decodeErc20Transfer, formatErc20Amount } from '@/services/onchain/txDetails'
import { decryptHandleByOwner, ensureUserKey } from '../services/proxy'
import { requirePrivateBalance } from '../services/privateBalance'
import {
  grantViewNow,
  isFullViewPermitted,
  listOwnersWithoutView,
  readPrivateBalanceHandle,
  readPrivateTokenMeta,
  readUnderlyingBalance,
  readUnderlyingMeta,
  shieldFromClearNow,
  unshieldNow,
  waitForUnshieldPayout,
} from '../services/token'

const MPC_WAIT_MS = 8000
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

function shortenHandle(handle: bigint): string {
  const hex = handle.toString(16).padStart(64, '0')
  return `0x${hex.slice(0, 6)}…${hex.slice(-4)}`
}

function errorMessage(err: unknown): string {
  return asError(err).message || 'Something went wrong'
}

const ConfidentialPanel = () => {
  const { safe, safeAddress } = useSafeInfo()
  const wallet = useWallet()
  const isOwner = useIsSafeOwner()
  const dispatch = useAppDispatch()
  const { setTxFlow } = useContext(TxModalContext)
  const config = useMemo(() => getConfidentialConfig(), [])

  const [busy, setBusy] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [onboarded, setOnboarded] = useState(false)
  const [handle, setHandle] = useState<bigint | null>(null)
  const [decryptedBalance, setDecryptedBalance] = useState<{ handle: bigint; value: bigint } | null>(null)
  const [symbol, setSymbol] = useState('pUSDC')
  const [decimals, setDecimals] = useState(18)
  const [shieldAmount, setShieldAmount] = useState('')
  const [unshieldAmount, setUnshieldAmount] = useState('')
  const [ownersWithoutView, setOwnersWithoutView] = useState<string[]>([])
  const [clearSymbol, setClearSymbol] = useState('USDC')
  const [clearDecimals, setClearDecimals] = useState(18)
  const [clearBalance, setClearBalance] = useState<bigint | null>(null)
  const [pendingTxs, setPendingTxs] = useState<LocalPendingSafeTx[]>([])

  const chainIdNum = Number(safe.chainId)
  const canAct = Boolean(wallet && isOwner && !busy)
  const needsCosign = safe.threshold > 1
  const decrypted = decryptedBalance?.handle === handle ? decryptedBalance?.value : undefined
  // The pending-tx service keeps transactions after they are executed
  const openTxs = pendingTxs.filter((pending) => Number(pending.data.nonce) >= safe.nonce)
  const ownerKey = safe.owners.map((owner) => owner.value).join(',')

  const refreshViewAccess = useCallback(async () => {
    if (!safeAddress || !ownerKey) return
    setOwnersWithoutView(await listOwnersWithoutView(safeAddress, ownerKey.split(',')))
  }, [safeAddress, ownerKey])

  useEffect(() => {
    refreshViewAccess().catch(() => setStatus('Could not check which owners can view private amounts'))
  }, [refreshViewAccess])

  const notify = (message: string, variant: 'success' | 'info' | 'error' = 'info') => {
    dispatch(showNotification({ message, variant, groupKey: 'confidential' }))
    setStatus(message)
  }

  const refreshPending = useCallback(() => {
    if (!safeAddress || !safe.chainId) {
      setPendingTxs([])
      return
    }
    void listPendingTxs(safe.chainId, safeAddress)
      .then(setPendingTxs)
      .catch((err) => {
        const message = errorMessage(err)
        dispatch(showNotification({ message, variant: 'error', groupKey: 'confidential' }))
        setStatus(message)
      })
  }, [safeAddress, safe.chainId, dispatch])

  const refreshBalances = useCallback(async () => {
    if (!safeAddress || !config.privateErc20) return
    const [balanceHandle, underlyingBal] = await Promise.all([
      readPrivateBalanceHandle(safeAddress),
      config.underlying ? readUnderlyingBalance(safeAddress) : Promise.resolve(null),
    ])
    setHandle(balanceHandle)
    if (underlyingBal != null) setClearBalance(underlyingBal)
  }, [safeAddress, config.privateErc20, config.underlying])

  const refreshAfterExecution = () => {
    refreshLocalChainBalances()
    return Promise.all([refreshBalances(), refreshViewAccess()])
  }

  useEffect(() => {
    const id = window.setInterval(() => void refreshBalances().catch(() => undefined), POLLING_INTERVAL)
    return () => window.clearInterval(id)
  }, [refreshBalances])

  useEffect(() => {
    refreshPending()
  }, [refreshPending, wallet?.address])

  useEffect(() => {
    if (!safeAddress || !safe.chainId) return
    const id = window.setInterval(() => refreshPending(), 4000)
    return () => window.clearInterval(id)
  }, [safeAddress, safe.chainId, refreshPending])

  useEffect(() => {
    if (!wallet?.address || !safe.chainId) {
      setOnboarded(false)
      return
    }
    setOnboarded(hasStoredUserKey(wallet.address, chainIdNum))
  }, [wallet?.address, safe.chainId, chainIdNum])

  useEffect(() => {
    if (!safeAddress || !config.privateErc20) return
    let cancelled = false
    ;(async () => {
      try {
        const [meta, balanceHandle, underlyingMeta, underlyingBal] = await Promise.all([
          readPrivateTokenMeta(),
          readPrivateBalanceHandle(safeAddress),
          readUnderlyingMeta(),
          config.underlying ? readUnderlyingBalance(safeAddress) : Promise.resolve(null),
        ])
        if (cancelled) return
        setSymbol(displayTokenSymbol(meta.symbol))
        setDecimals(meta.decimals)
        setHandle(balanceHandle)
        if (underlyingMeta) {
          setClearSymbol(displayTokenSymbol(underlyingMeta.symbol))
          setClearDecimals(underlyingMeta.decimals)
        }
        if (underlyingBal != null) setClearBalance(underlyingBal)
      } catch {
        if (!cancelled) setStatus('Could not read the private-token handle')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [safeAddress, config.privateErc20, config.underlying])

  const withBusy = async (labelText: string, fn: () => Promise<void>) => {
    if (!wallet) {
      notify('Connect the Safe owner wallet', 'error')
      return
    }
    if (!isOwner) {
      notify('Only a Safe owner can run confidential actions', 'error')
      return
    }
    setBusy(labelText)
    try {
      await fn()
    } catch (err) {
      if (isWalletRejection(asError(err))) {
        notify('Rejected in wallet', 'error')
      } else {
        notify(errorMessage(err), 'error')
      }
    } finally {
      setBusy(null)
      refreshPending()
    }
  }

  const getEthersSigner = async () => {
    if (!wallet) throw new Error('Connect a wallet')
    return createWeb3(wallet.provider).getSigner()
  }

  /** Whether the executed transaction was an unshield. */
  const reportUnshieldPayout = async (receipt: TransactionReceipt): Promise<boolean> => {
    notify('Executed. Waiting for the network to confirm the result…')
    const payout = await waitForUnshieldPayout(receipt)
    if (!payout) return false
    if (payout.status === 'processing') {
      notify(`The ${clearSymbol} payout is taking longer than usual. It arrives in the Safe on its own.`)
      return true
    }
    await refreshAfterExecution()
    const amountLabel = `${formatUnits(payout.amount, clearDecimals)} ${clearSymbol}`
    if (payout.status === 'held') {
      notify(`The payout of ${amountLabel} is on hold in the token contract and can be claimed later`, 'error')
    } else if (payout.amount === 0n) {
      notify('Nothing was unshielded: the amount exceeded the private balance', 'error')
    } else {
      notify(`Moved ${amountLabel} to the clear balance`, 'success')
    }
    return true
  }

  const onConfirmPending = (pending: LocalPendingSafeTx) =>
    withBusy(`pending:${pending.id}`, async () => {
      const already = wallet?.address ? hasSignerSigned(pending, wallet.address) : false
      notify(already ? 'Broadcasting Safe transaction…' : 'Sign the pending Safe transaction…')
      const result = await confirmLocalPendingTx({
        provider: wallet!.provider,
        chainId: safe.chainId,
        safeAddress,
        pendingId: pending.id,
      })
      if (result.pendingLocal) {
        notify(
          `Signed (${result.confirmationsSubmitted}/${result.confirmationsRequired}). Switch to another owner to continue.`,
          'success',
        )
        return
      }
      await refreshAfterExecution()
      if (result.receipt && (await reportUnshieldPayout(result.receipt))) return
      notify('Local transaction executed on-chain', 'success')
    })

  const onDiscardPending = (pending: LocalPendingSafeTx) => {
    void removePendingTx(safe.chainId, safeAddress, pending.id)
      .then(() => {
        refreshPending()
        notify('Discarded pending transaction', 'info')
      })
      .catch((err) => notify(errorMessage(err), 'error'))
  }

  const onGrantView = () =>
    withBusy('grant-view', async () => {
      const result = await grantViewNow({
        provider: wallet!.provider,
        viewers: ownerKey.split(','),
        chainId: safe.chainId,
        safeAddress,
      })
      if (result?.pendingLocal) {
        notify('View access signed. Another owner has to confirm it in the shared queue.', 'success')
        return
      }
      await refreshViewAccess()
      notify('All owners can view private amounts', 'success')
    })

  const onOnboard = () =>
    withBusy('onboard', async () => {
      const signer = await getEthersSigner()
      notify('Sign the Bubble onboard message in your wallet…')
      await ensureUserKey(signer, chainIdNum)
      setOnboarded(true)
      notify('Bubble key stored locally', 'success')
    })

  const onDecrypt = () =>
    withBusy('decrypt', async () => {
      const signer = await getEthersSigner()
      notify('Loading Bubble key…')
      const aesKeyHex = await ensureUserKey(signer, chainIdNum)
      setOnboarded(true)

      const balanceHandle = await readPrivateBalanceHandle(safeAddress)
      setHandle(balanceHandle)
      if (balanceHandle === 0n) {
        setDecryptedBalance({ handle: 0n, value: 0n })
        notify('Private balance is 0', 'success')
        return
      }

      if (!(await isFullViewPermitted(safeAddress, wallet!.address))) {
        notify('Granting the owners view of the Safe’s private amounts…')
        const grant = await grantViewNow({
          provider: wallet!.provider,
          viewers: ownerKey.split(','),
          chainId: safe.chainId,
          safeAddress,
        })
        if (grant?.pendingLocal) {
          notify('View access signed. Another owner has to confirm it, then decrypt again.', 'info')
          return
        }
        await refreshViewAccess()
        notify('Waiting for MPC…')
        await delay(MPC_WAIT_MS)
      }

      notify('Decrypting private balance…')
      const value = await decryptHandleByOwner({
        handle: balanceHandle,
        ownerAddress: safeAddress,
        viewerAddress: wallet!.address,
        aesKeyHex,
        chainId: chainIdNum,
      })
      setDecryptedBalance({ handle: balanceHandle, value })
      notify(`Private balance: ${formatUnits(value, decimals)} ${symbol}`, 'success')
    })

  const onShield = () =>
    withBusy('shield', async () => {
      const quantity = parseUnits(shieldAmount || '0', clearDecimals)
      if (quantity <= 0n) {
        throw new Error(`Enter a positive ${clearSymbol} amount`)
      }
      if (clearBalance != null && quantity > clearBalance) {
        throw new Error(`Amount exceeds the Safe’s ${clearSymbol} balance`)
      }

      const amountLabel = `${formatUnits(quantity, clearDecimals)} ${clearSymbol}`
      const viewers = safe.owners.map((o) => o.value)
      notify(`Signing shield + view grant for ${amountLabel}…`)
      const result = await shieldFromClearNow({
        provider: wallet!.provider,
        amount: quantity,
        chainId: safe.chainId,
        safeAddress,
        viewers,
        label: `Shield ${amountLabel} + view`,
      })

      if (result.pendingLocal) {
        setShieldAmount('')
        notify(
          `Shield+view signed (${result.confirmationsSubmitted ?? 1}/${result.confirmationsRequired ?? safe.threshold}). Other owners can open the shared queue and confirm.`,
          'success',
        )
        return
      }

      await refreshAfterExecution()
      setShieldAmount('')
      notify(`Moved ${amountLabel} to private. Every owner can decrypt the balance.`, 'success')
    })

  const onUnshield = () =>
    withBusy('unshield', async () => {
      const quantity = parseUnits(unshieldAmount || '0', decimals)
      if (quantity <= 0n) {
        throw new Error(`Enter a positive ${symbol} amount`)
      }
      if (needsCosign && ownersWithoutView.length > 0) {
        throw new Error('Grant every owner view access first, so that they can check the amount before signing')
      }

      const signer = await getEthersSigner()
      const aesKeyHex = await ensureUserKey(signer, chainIdNum)
      setOnboarded(true)

      notify('Checking the private balance…')
      const balance = await requirePrivateBalance({
        amount: quantity,
        safeAddress,
        viewerAddress: wallet!.address,
        aesKeyHex,
        chainId: chainIdNum,
      })
      setHandle(balance.handle)
      setDecryptedBalance(balance)

      notify('Sign the amount, then the Safe transaction…')
      const result = await unshieldNow({
        provider: wallet!.provider,
        signer,
        aesKeyHex,
        amount: quantity,
        chainId: safe.chainId,
        safeAddress,
      })
      setUnshieldAmount('')
      if (!result.receipt) {
        notify(
          `Unshield signed (${result.confirmationsSubmitted}/${result.confirmationsRequired}). Another owner has to confirm it in the shared queue.`,
          'success',
        )
        return
      }
      await refreshBalances()
      await reportUnshieldPayout(result.receipt)
    })

  const balanceLabel =
    decrypted !== undefined
      ? `${formatUnits(decrypted, decimals)} ${symbol}`
      : handle === null
        ? '—'
        : handle === 0n
          ? `0 ${symbol}`
          : `Encrypted ${shortenHandle(handle)}`

  return (
    <section className="flex flex-col gap-6 overflow-hidden rounded-3xl bg-[var(--color-background-paper)] px-6 py-5">
      <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-end">
        <div>
          <Typography variant="paragraph-bold" className="mb-1">
            Private balance
            <InfoTooltip title="Decrypted locally. This is a Bubble handle, not a CGW amount, so it is not mixed into Total balance." />
          </Typography>
          <div className="m-0 text-[28px] font-semibold leading-[1.2]">{balanceLabel}</div>
        </div>
        <ActionBar>
          <ActionButton variant="default" disabled={!canAct} onClick={() => setTxFlow(<PrivateTransferFlow />)}>
            <ArrowUpRight className="size-5 text-green-400" />
            Send
          </ActionButton>
          <QrCodeButton>
            <ActionButton variant="secondary">
              <QrCode className="size-5" />
              Receive
            </ActionButton>
          </QrCodeButton>
        </ActionBar>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={!canAct || onboarded} onClick={onOnboard}>
          {busy === 'onboard' ? 'Onboarding…' : onboarded ? 'Onboarded' : 'Onboard'}
        </Button>
        <Button size="sm" disabled={!canAct} onClick={onDecrypt}>
          {busy === 'decrypt' ? 'Decrypting…' : 'Decrypt'}
        </Button>
      </div>

      {(needsCosign || openTxs.length > 0) && (
        <div className="border-t border-[var(--color-border-light)] pt-5">
          <Typography variant="paragraph-bold" className="mb-1">
            Shared queue
            <InfoTooltip title="Signed Safe transactions stored on the pending-tx service (SQLite). Polls every few seconds so co-signers on other browsers/machines see the same queue." />
          </Typography>
          {openTxs.length === 0 ? (
            <Typography variant="paragraph-small" className="text-[var(--color-primary-light)]">
              No pending local transactions.
            </Typography>
          ) : (
            <div className="flex flex-col gap-3">
              {openTxs.map((pending) => {
                const already = wallet?.address ? hasSignerSigned(pending, wallet.address) : false
                const confirming = busy === `pending:${pending.id}`
                const thresholdMet = pending.signatures.length >= safe.threshold
                let actionLabel = 'Confirm & execute'
                if (confirming) actionLabel = thresholdMet && already ? 'Executing…' : 'Signing…'
                else if (thresholdMet && already) actionLabel = 'Execute'
                else if (already) actionLabel = 'Already signed'

                const privateSpends = findPrivateSpends(pending.data)
                const clearTransfer = decodeErc20Transfer(pending.data.data || '0x')
                const queueTitle = clearTransfer
                  ? `Transfer ${formatErc20Amount(clearTransfer.amount, clearDecimals)} ${clearSymbol}`
                  : privateSpends.length > 0
                    ? privateSpends.some(({ method }) => method === 'confidentialTransfer')
                      ? 'Private transfer'
                      : 'Unshield'
                    : pending.label

                return (
                  <div
                    key={pending.id}
                    className="flex flex-col gap-2 rounded-2xl border border-[var(--color-border-light)] px-4 py-3"
                  >
                    <Typography variant="paragraph-bold">{queueTitle}</Typography>
                    {privateSpends.map(({ recipient, handle }, index) => (
                      <div key={`${handle}-${index}`} className="flex flex-col gap-1">
                        <Typography variant="paragraph-small" className="text-[var(--color-primary-light)]">
                          Recipient {recipient}
                        </Typography>
                        <EncryptedAmount handle={handle}>
                          <Typography variant="paragraph-small" className="text-[var(--color-primary-light)]">
                            Encrypted amount
                          </Typography>
                        </EncryptedAmount>
                      </div>
                    ))}
                    <Typography variant="paragraph-mini" className="text-[var(--color-primary-light)]">
                      {pending.signatures.length}/{safe.threshold} signatures · nonce {pending.data.nonce} · by{' '}
                      {pending.createdBy.slice(0, 8)}…
                    </Typography>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        disabled={!canAct || (already && !thresholdMet)}
                        onClick={() => onConfirmPending(pending)}
                      >
                        {actionLabel}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={Boolean(busy)}
                        onClick={() => onDiscardPending(pending)}
                      >
                        Discard
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      <Accordion className="border-t border-[var(--color-border-light)]">
        <AccordionItem value="move-tokens">
          <AccordionTrigger className="pb-0 text-base">Shield or unshield</AccordionTrigger>
          <AccordionContent className="flex flex-col gap-6 pt-5 pb-1">
            <MoveTokensForm
              title="Move clear tokens to private"
              tooltip="Approves and wraps the tokens in one Safe transaction, and lets every owner who cannot yet view the Safe’s private amounts do so."
              symbol={clearSymbol}
              available={clearBalance == null ? undefined : formatUnits(clearBalance, clearDecimals)}
              amount={shieldAmount}
              onAmountChange={setShieldAmount}
              onSubmit={onShield}
              submitLabel={busy === 'shield' ? 'Signing…' : 'Shield'}
              canAct={canAct}
              isBusy={Boolean(busy)}
            />

            <MoveTokensForm
              title="Move private tokens to clear"
              tooltip="Burns private tokens, then the Bubble network pays the same amount of clear tokens to this Safe, usually within a minute. The amount becomes public."
              symbol={symbol}
              available={decrypted === undefined ? undefined : formatUnits(decrypted, decimals)}
              unavailableLabel="decrypt the balance to see it"
              amount={unshieldAmount}
              onAmountChange={setUnshieldAmount}
              onSubmit={onUnshield}
              submitLabel={busy === 'unshield' ? 'Unshielding…' : 'Unshield'}
              canAct={canAct}
              isBusy={Boolean(busy)}
            />
          </AccordionContent>
        </AccordionItem>
      </Accordion>

      {ownersWithoutView.length > 0 && (
        <div className="border-t border-[var(--color-border-light)] pt-5">
          <Typography variant="paragraph-bold" className="mb-1">
            Owner view access
            <InfoTooltip title="Owners with view access can decrypt every private amount of this Safe, including amounts in transactions that are still waiting for signatures. Access lasts one year." />
          </Typography>
          <Typography variant="paragraph-small" className="mb-3 block text-[var(--color-primary-light)]">
            {ownersWithoutView.length} of {safe.owners.length} owners cannot view private amounts.
            {needsCosign ? ' Every owner needs access before this Safe can send private tokens.' : ''}
          </Typography>
          <Button size="sm" variant="outline" disabled={!canAct} onClick={onGrantView}>
            {busy === 'grant-view' ? 'Signing…' : 'Grant view access'}
          </Button>
        </div>
      )}

      {status && (
        <Typography variant="paragraph-mini" className="block text-[var(--color-primary-light)]">
          {status}
        </Typography>
      )}
    </section>
  )
}

export default ConfidentialPanel
