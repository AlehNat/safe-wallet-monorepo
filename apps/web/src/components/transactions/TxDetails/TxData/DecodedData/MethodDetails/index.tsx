import type { AddressInfo, DataDecoded } from '@safe-global/store/gateway/AUTO_GENERATED/transactions'
import type { ReactElement } from 'react'
import { generateDataRowValue, TxDataRow } from '@/components/transactions/TxDetails/Summary/TxDataRow'
import { isAddress, isArrayParameter, isByte } from '@/utils/transaction-guards'
import { Typography } from '@/components/ui/typography'
import { Value } from '@/components/transactions/TxDetails/TxData/DecodedData/ValueArray'
import { HexEncodedData } from '@/components/transactions/HexEncodedData'
import { ConfidentialFeature, getConfidentialConfig } from '@/features/confidential'
import { useLoadFeature } from '@/features/__core__'
import { sameAddress } from '@safe-global/utils/utils/addresses'

type MethodDetailsProps = {
  data: DataDecoded
  hexData?: string | null
  addressInfoIndex?: {
    [key: string]: AddressInfo
  } | null
  contractAddress?: string
}

export const MethodDetails = ({
  data,
  addressInfoIndex,
  hexData,
  contractAddress,
}: MethodDetailsProps): ReactElement | null => {
  const confidential = useLoadFeature(ConfidentialFeature)
  const isPrivateSpend =
    confidential.$isReady &&
    ['confidentialTransfer', 'unwrap'].includes(data.method) &&
    sameAddress(contractAddress, getConfidentialConfig().privateErc20)
  const showHexData = data.method === 'fallback' && !data.parameters?.length && hexData
  if (!data.parameters?.length) {
    return (
      <>
        <Typography variant="paragraph-small" className="text-muted-foreground">
          No parameters
        </Typography>
        {showHexData && <HexEncodedData title="Data" hexData={hexData} />}
      </>
    )
  }

  return (
    <div className="flex flex-col gap-1.5">
      {data.parameters?.map((param, index) => {
        const isArrayValueParam = isArrayParameter(param.type) || Array.isArray(param.value)
        const inlineType = isAddress(param.type) ? 'address' : isByte(param.type) ? 'bytes' : undefined
        const addressEx = typeof param.value === 'string' ? addressInfoIndex?.[param.value] : undefined

        const title = (
          <div className="-mb-1.5">
            <Typography variant="paragraph-small">{param.name}</Typography>{' '}
            <Typography variant="paragraph-small" className="text-muted-foreground">
              {param.type}
            </Typography>
          </div>
        )

        const inlineValue = generateDataRowValue(param.value as string, inlineType, true, addressEx)

        return (
          <TxDataRow key={`${data.method}_param-${index}`} title={title}>
            {isArrayValueParam ? (
              <Value method={data.method} type={param.type} value={param.value as string} />
            ) : isPrivateSpend && param.name === 'encryptedAmount' ? (
              <confidential.EncryptedAmount handle={param.value as string}>{inlineValue}</confidential.EncryptedAmount>
            ) : (
              inlineValue
            )}
          </TxDataRow>
        )
      })}
    </div>
  )
}
