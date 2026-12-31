const METHOD_NAMES: Record<string, string> = {
  '0xa9059cbb': 'transfer',
  '0x095ea7b3': 'approve',
  '0x23b872dd': 'transferFrom',
  '0x8d80ff0a': 'multiSend',
  '0x6a761202': 'execTransaction',
  '0x2fb74e62': 'confidentialTransfer',
  '0x5bebed7e': 'confidentialTransfer',
  '0xbf376c7a': 'wrap',
  '0x5bf4ef06': 'unwrap',
  '0xbda06923': 'permitFullViewAccess',
}

export function methodNameFromData(data: string | null | undefined): string | null {
  if (!data || data.length < 10) return null
  return METHOD_NAMES[data.slice(0, 10).toLowerCase()] ?? null
}
