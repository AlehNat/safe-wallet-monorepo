import { act, renderHook, waitFor } from '@/tests/test-utils'
import useLoadSafeInfo from '@/hooks/loadables/useLoadSafeInfo'
import * as safesQueries from '@safe-global/store/gateway/AUTO_GENERATED/safes'
import * as useSafeInfo from '@/hooks/useSafeInfo'
import * as useChainId from '@/hooks/useChainId'
import * as useChains from '@/hooks/useChains'
import * as safeAddressFromUrl from '@/hooks/useSafeAddressFromUrl'
import * as core from '@/features/__core__'
import * as store from '@/store'
import { POLLING_INTERVAL } from '@/config/constants'
import { fetchSafeInfoOnChain } from '@/services/onchain/safeInfo'
import { Errors, logError } from '@/services/exceptions'
import { extendedSafeInfoBuilder } from '@/tests/builders/safe'
import { chainBuilder } from '@/tests/builders/chains'
import { toBeHex } from 'ethers'

jest.mock('@/services/exceptions', () => ({
  ...jest.requireActual('@/services/exceptions'),
  logError: jest.fn(),
}))

jest.mock('@/services/onchain/safeInfo')

const mockedLogError = logError as jest.MockedFunction<typeof logError>

const SAFE_ADDRESS = toBeHex('0x1234', 20)
const CHAIN_ID = '5'

type CgwError = { status: number; message?: string }

describe('useLoadSafeInfo error reporting', () => {
  const mockQuery = (error: CgwError | undefined) =>
    jest.spyOn(safesQueries, 'useSafesGetSafeV1Query').mockReturnValue({
      currentData: undefined,
      error,
      isLoading: false,
      refetch: jest.fn(),
      // The hook reads only these three fields off the query result.
    } as unknown as ReturnType<typeof safesQueries.useSafesGetSafeV1Query>)

  const mockState = ({ hydrated = true, authenticated = false, cfSynced = true } = {}) =>
    jest.spyOn(store, 'useAppSelector').mockImplementation((selector) =>
      selector({
        auth: {
          sessionExpiresAt: authenticated ? Date.now() + 60_000 : undefined,
          isStoreHydrated: hydrated,
          cfSafeSynced: cfSynced,
        },
        undeployedSafes: {},
      } as unknown as Parameters<typeof selector>[0]),
    )

  beforeEach(() => {
    jest.clearAllMocks()
    mockedLogError.mockClear()

    jest.spyOn(safeAddressFromUrl, 'useSafeAddressFromUrl').mockReturnValue(SAFE_ADDRESS)
    jest.spyOn(useChainId, 'default').mockReturnValue(CHAIN_ID)
    jest.spyOn(useChains, 'useCurrentChain').mockReturnValue(chainBuilder().with({ chainId: CHAIN_ID }).build())
    jest.spyOn(useSafeInfo, 'default').mockReturnValue({
      safe: extendedSafeInfoBuilder().build(),
      safeAddress: SAFE_ADDRESS,
      safeLoaded: true,
      safeLoading: false,
      safeError: undefined,
    } as unknown as ReturnType<typeof useSafeInfo.default>)
    jest
      .spyOn(core, 'useLoadFeature')
      .mockReturnValue([{ getUndeployedSafeInfo: jest.fn() }, { $isReady: false }] as unknown as ReturnType<
        typeof core.useLoadFeature
      >)
    mockState()
  })

  it('reports a failing load once, not once per poll', () => {
    // RTK Query writes a fresh error object on every rejection, so a Safe stuck
    // failing its 15s poll used to emit one event every 15 seconds forever.
    mockQuery({ status: 500, message: 'Internal Server Error' })

    const { rerender } = renderHook(() => useLoadSafeInfo())

    mockQuery({ status: 500, message: 'Internal Server Error' })
    rerender()
    mockQuery({ status: 500, message: 'Internal Server Error' })
    rerender()

    expect(mockedLogError).toHaveBeenCalledTimes(1)
    expect(mockedLogError).toHaveBeenCalledWith(Errors._600, 'Internal Server Error', undefined)
  })

  it('reports again when the failure changes', () => {
    mockQuery({ status: 500, message: 'Internal Server Error' })
    const { rerender } = renderHook(() => useLoadSafeInfo())

    mockQuery({ status: 503, message: 'Service Unavailable' })
    rerender()

    expect(mockedLogError).toHaveBeenCalledTimes(2)
  })

  it('stays silent for a 404 while the counterfactual sync is still pending', () => {
    mockState({ authenticated: true, cfSynced: false })
    mockQuery({ status: 404, message: 'Not found' })

    renderHook(() => useLoadSafeInfo())

    expect(mockedLogError).not.toHaveBeenCalled()
  })

  it('still reports a real server error while the counterfactual sync is pending', () => {
    mockState({ authenticated: true, cfSynced: false })
    mockQuery({ status: 500, message: 'Internal Server Error' })

    renderHook(() => useLoadSafeInfo())

    expect(mockedLogError).toHaveBeenCalledTimes(1)
  })

  it('reports a 404 once the counterfactual sync has settled', () => {
    mockState({ authenticated: true, cfSynced: true })
    mockQuery({ status: 404, message: 'Not found' })

    renderHook(() => useLoadSafeInfo())

    expect(mockedLogError).toHaveBeenCalledTimes(1)
  })

  it('reports nothing when the load succeeds', () => {
    mockQuery(undefined)

    renderHook(() => useLoadSafeInfo())

    expect(mockedLogError).not.toHaveBeenCalled()
  })

  describe('for a chain only read from RPC', () => {
    const LOCAL_CHAIN_ID = '421614'
    const mockedFetch = jest.mocked(fetchSafeInfoOnChain)
    const onChainInfo = (address: string, nonce: number) =>
      extendedSafeInfoBuilder()
        .with({ chainId: LOCAL_CHAIN_ID, address: { value: address }, nonce })
        .build()

    beforeEach(() => {
      jest.useFakeTimers()
      jest.spyOn(useChainId, 'default').mockReturnValue(LOCAL_CHAIN_ID)
      jest.spyOn(useChains, 'useCurrentChain').mockReturnValue(chainBuilder().with({ chainId: LOCAL_CHAIN_ID }).build())
      mockQuery({ status: 404, message: 'Not found' })
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    it('picks up a new nonce without a reload', async () => {
      const first = onChainInfo(SAFE_ADDRESS, 0)
      mockedFetch.mockResolvedValueOnce(first).mockResolvedValue({ ...first, nonce: 1 })
      const { result } = renderHook(() => useLoadSafeInfo())
      await waitFor(() => expect(result.current[0]?.nonce).toBe(0))

      await act(() => jest.advanceTimersByTimeAsync(POLLING_INTERVAL))

      expect(result.current[0]?.nonce).toBe(1)
    })

    it('keeps the same object when a poll finds no change', async () => {
      const info = onChainInfo(SAFE_ADDRESS, 0)
      mockedFetch.mockImplementation(async () => ({ ...info }))
      const { result } = renderHook(() => useLoadSafeInfo())
      await waitFor(() => expect(result.current[0]?.nonce).toBe(0))
      const before = result.current[0]

      await act(() => jest.advanceTimersByTimeAsync(POLLING_INTERVAL))

      expect(mockedFetch).toHaveBeenCalledTimes(2)
      expect(result.current[0]).toBe(before)
    })

    it('does not show the previous Safe while the next one loads', async () => {
      mockedFetch.mockResolvedValueOnce(onChainInfo(SAFE_ADDRESS, 7)).mockReturnValue(new Promise(() => {}))
      const { result, rerender } = renderHook(() => useLoadSafeInfo())
      await waitFor(() => expect(result.current[0]?.nonce).toBe(7))

      jest.spyOn(safeAddressFromUrl, 'useSafeAddressFromUrl').mockReturnValue(toBeHex('0x5678', 20))
      rerender()

      expect(result.current[0]).toBeUndefined()
      expect(result.current[2]).toBe(true)
    })
  })
})
