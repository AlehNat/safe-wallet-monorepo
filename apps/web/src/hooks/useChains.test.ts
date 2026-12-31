import { readFileSync } from 'fs'
import path from 'path'
import { faker } from '@faker-js/faker'
import { renderHook } from '@/tests/test-utils'
import { FEATURES } from '@safe-global/utils/utils/chains'
import type { Chain } from '@safe-global/store/gateway/AUTO_GENERATED/chains'
import useChains, { useChain, useHasFeature } from './useChains'
import * as store from '@/store'
import * as gateway from '@safe-global/store/gateway'
import * as useChainIdModule from './useChainId'
import { ARBITRUM_SEPOLIA_CHAIN_ID } from '@/config/localChains'

/**
 * Override *behaviour* is covered where it lives, in
 * `features/feature-flag-overrides/hooks/useChainOverrides.test.ts`. What is left here is the
 * wiring: proof that both paths out of this file — the `configs` array and the single-chain
 * `useChain`/`useCurrentChain`/`useHasFeature` chain — actually run through those hooks.
 *
 * This fork exposes Arbitrum Sepolia only; tests assert against that single supported chain.
 */
describe('useChains override wiring', () => {
  const CHAIN_ID = ARBITRUM_SEPOLIA_CHAIN_ID
  const OTHER_CHAIN_ID = faker.number.int({ min: 1000, max: 1999 }).toString()

  const mockChains = (chains: Chain[]) => {
    const ids = chains.map((chain) => (chain as unknown as { chainId: string }).chainId)
    jest.spyOn(gateway, 'useGetChainsConfigV2Query').mockReturnValue({
      data: { ids, entities: Object.fromEntries(ids.map((id, i) => [id, chains[i]])) },
    } as unknown as ReturnType<typeof gateway.useGetChainsConfigV2Query>)
  }

  const chainWith = (chainId: string, features: string[]) => ({ chainId, features }) as unknown as Chain

  const pickFeature = (): FEATURES => faker.helpers.arrayElement(Object.values(FEATURES))

  beforeEach(() => {
    jest.spyOn(useChainIdModule, 'default').mockReturnValue(CHAIN_ID)
    mockChains([chainWith(CHAIN_ID, [])])
  })

  afterEach(() => jest.restoreAllMocks())

  it('exposes only Arbitrum Sepolia and applies overrides', () => {
    const overridden = pickFeature()
    mockChains([chainWith(CHAIN_ID, []), chainWith(OTHER_CHAIN_ID, [])])
    jest.spyOn(store, 'useAppSelector').mockReturnValue({ [overridden]: true })

    const { result } = renderHook(() => useChains())

    expect(result.current.configs.map((chain) => chain.chainId)).toEqual([CHAIN_ID])
    expect(result.current.configs[0]?.features.includes(overridden)).toBe(true)
  })

  it('reflects a forced-on override', () => {
    const overridden = pickFeature()
    jest.spyOn(store, 'useAppSelector').mockReturnValue({ [overridden]: true })
    const { result } = renderHook(() => useHasFeature(overridden))
    expect(result.current).toBe(true)
  })

  it('reflects a forced-off override', () => {
    const overridden = pickFeature()
    mockChains([chainWith(CHAIN_ID, [overridden])])
    jest.spyOn(store, 'useAppSelector').mockReturnValue({ [overridden]: false })
    const { result } = renderHook(() => useHasFeature(overridden))
    expect(result.current).toBe(false)
  })

  it('returns undefined for a chain that is not Arbitrum Sepolia', () => {
    jest.spyOn(store, 'useAppSelector').mockReturnValue({ [pickFeature()]: true })

    const { result } = renderHook(() => useChain(OTHER_CHAIN_ID))

    expect(result.current).toBeUndefined()
  })

  it('keeps the same chain reference across re-renders', () => {
    jest.spyOn(store, 'useAppSelector').mockReturnValue({ [pickFeature()]: true })

    const { result, rerender } = renderHook(() => useChain(CHAIN_ID))
    const first = result.current
    rerender()

    expect(result.current).toBe(first)
  })
})

/**
 * The production guard for overrides now lives in one place,
 * `features/feature-flag-overrides/hooks/useChainOverrides.ts`, which owns the source-form
 * assertions. This is the other half of that contract: the check must not creep back in here.
 */
describe('production guard placement', () => {
  it('leaves the production check to the feature', () => {
    const source = readFileSync(path.join(__dirname, 'useChains.ts'), 'utf8')
    expect(source).not.toContain('NEXT_PUBLIC_IS_PRODUCTION')
    expect(source).not.toMatch(/\bIS_PRODUCTION\b/)
  })
})
