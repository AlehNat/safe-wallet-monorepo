import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Typography } from '@/components/ui/typography'
import { InfoTooltip } from '@/components/common/InfoTooltip'

const MoveTokensForm = ({
  title,
  tooltip,
  symbol,
  available,
  unavailableLabel = '—',
  amount,
  onAmountChange,
  onSubmit,
  submitLabel,
  canAct,
  isBusy,
}: {
  title: string
  tooltip: string
  symbol: string
  available?: string
  unavailableLabel?: string
  amount: string
  onAmountChange: (amount: string) => void
  onSubmit: () => void
  submitLabel: string
  canAct: boolean
  isBusy: boolean
}) => {
  const label = `Amount (${symbol})`

  return (
    <div>
      <Typography variant="paragraph-bold" className="mb-1">
        {title}
        <InfoTooltip title={tooltip} />
      </Typography>
      <Typography variant="paragraph-small" className="mb-4 block text-[var(--color-primary-light)]">
        Available {symbol}: {available === undefined ? unavailableLabel : `${available} ${symbol}`}
      </Typography>
      <div className="flex flex-col gap-3 md:flex-row md:items-end">
        <div className="flex-1">
          <Typography variant="paragraph-mini" className="mb-1 block">
            {label}
          </Typography>
          <div className="flex gap-2">
            <Input
              inputSize="sm"
              placeholder="0.0"
              aria-label={label}
              value={amount}
              onChange={(e) => onAmountChange(e.target.value)}
              disabled={isBusy}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!canAct || !Number(available)}
              onClick={() => onAmountChange(available ?? '')}
            >
              Max
            </Button>
          </div>
        </div>
        <Button size="sm" disabled={!canAct} onClick={onSubmit}>
          {submitLabel}
        </Button>
      </div>
    </div>
  )
}

export default MoveTokensForm
