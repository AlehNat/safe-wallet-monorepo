import { faker } from '@faker-js/faker'
import type { ReactNode } from 'react'
import { fakerChecksummedAddress, render, screen } from '@/tests/test-utils'
import { MethodDetails } from './index'

const mockToken = fakerChecksummedAddress()

jest.mock('@/features/confidential', () => ({
  ConfidentialFeature: {},
  getConfidentialConfig: () => ({ privateErc20: mockToken }),
}))
jest.mock('@/features/__core__', () => ({
  ...jest.requireActual('@/features/__core__'),
  useLoadFeature: () => ({
    $isReady: true,
    EncryptedAmount: ({ handle, children }: { handle: string; children: ReactNode }) => (
      <div data-testid="encrypted-amount" data-handle={handle}>
        {children}
      </div>
    ),
  }),
}))

describe('MethodDetails', () => {
  const handle = faker.string.hexadecimal({ length: 64, casing: 'lower' })
  const data = {
    method: 'confidentialTransfer',
    parameters: [{ name: 'encryptedAmount', type: 'bytes32', value: handle }],
  }

  it.each(['confidentialTransfer', 'unwrap'])('lets the encrypted amount of %s be revealed', (method) => {
    render(<MethodDetails data={{ ...data, method }} contractAddress={mockToken} />)

    expect(screen.getByTestId('encrypted-amount')).toHaveAttribute('data-handle', handle)
  })

  it('shows the plain value for another contract', () => {
    render(<MethodDetails data={data} contractAddress={fakerChecksummedAddress()} />)

    expect(screen.queryByTestId('encrypted-amount')).not.toBeInTheDocument()
    expect(screen.getByText('encryptedAmount')).toBeInTheDocument()
  })
})
