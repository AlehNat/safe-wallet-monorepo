# Confidential Safe (fork)

Fork of [safe-global/safe-wallet-monorepo](https://github.com/safe-global/safe-wallet-monorepo) with a Bubble private-token panel on the dashboard, directly under **Total balance**.

GitHub fork: [AlehNat/safe-wallet-monorepo](https://github.com/AlehNat/safe-wallet-monorepo)

## What was added

This fork supports **Arbitrum Sepolia only** (network picker ignores CGW chain lists).

On Arbitrum Sepolia, when `NEXT_PUBLIC_PRIVATE_ERC20` is set, the home dashboard shows:

1. **Private balance** — onboard the owner EOA (`personal_sign`, not a Safe message) and decrypt the Safe’s `confidentialBalanceOf` handle. The decrypted amount is **not** mixed into the CGW `$0.00` total.
2. **Move clear tokens to private** — `approve` + `wrap` on the ERC-7984 token, plus view access for owners who lack it, in one Safe transaction.
3. **Move private tokens to clear** — `unwrap` burns the Safe’s private tokens, then the MPC network decrypts the amount and pays the clear tokens to the Safe. The amount becomes public. The token burns nothing, without reverting, when the amount exceeds the balance, so the panel checks the balance first.
4. **Send** — a private transfer through the Safe tx-flow, for any threshold.
5. **Shared queue** — pending Safe transactions from the pending-tx service, where co-signers confirm and execute.

### How a Safe sends a private amount

A Safe has no Bubble key, so an owner encrypts the amount under their own key and signs an EIP-712 `ValidateCiphertext` request naming the Safe as `account` and the token as `app`. Bubble answers with a handle and the evaluators’ signatures, and the Safe calls `confidentialTransfer(to, handle, abi.encode(signatures))`.

- Only a call from the Safe can use the handle. Once enough owners signed, any account can execute.
- Co-signers decrypt the pending amount with their own Bubble key. This needs `GCACL.permitFullViewAccess` from the Safe: a view grant for the token alone does not open amounts that are not on-chain yet. A multisig cannot send until every owner has it.
- View access opens **all** of the Safe’s private amounts, lasts one year, and is not revoked when an owner is removed.

### Limits

- The Bubble testnet and mainnet deployments do not share keys, handles or permits. Balances of the earlier `PrivateERC20` tokens are not readable or spendable here.
- An unwrap payout the token puts on hold (paused, or a blocked account) has no claim button; anyone can call `claimUnwrapped`.
- `confidentialBalanceOf` is a handle; CGW is never used for the private amount.

## Run locally

Requires Node ≥ 22.12 and Yarn 4 (`corepack enable`).

```bash
cd confidential-safe
yarn install
cp apps/web/.env.example apps/web/.env
# fill NEXT_PUBLIC_INFURA_TOKEN and NEXT_PUBLIC_WC_PROJECT_ID
yarn workspace @safe-global/web dev
```

Open a Safe on Arbitrum Sepolia (`arb-sep:0x…`). The confidential card appears under Total balance.

Safe’s staging Client Gateway does **not** list Arbitrum Sepolia (only Ethereum, Polygon, Sepolia, Hoodi, Zenith). This fork injects the network locally and reads Safe owners/threshold from RPC when CGW 404s.

Bubble env (already in `.env.example`):

```
NEXT_PUBLIC_CONFIDENTIAL_CHAIN_ID=421614
NEXT_PUBLIC_PRIVATE_ERC20=0xfDb6A7EF65CE16081E02cecd2Bb7223d3C0e5Bf2
NEXT_PUBLIC_UNDERLYING=0x348C2264d48F784657d1B3Fe97b1292B9C628c52
NEXT_PUBLIC_GCACL=0x151D20043d86d406428bAc0021a74CB00eDD0166
NEXT_PUBLIC_BUBBLE_PROXY_URL=https://proxy.testnet.bubble.sodalabs.xyz
```

`next dev` rewrites `/bubble-proxy/*` to the Bubble proxy (the proxy does not send CORS headers). Production static export does not include Next rewrites — use root `vercel.json` so Vercel proxies `/bubble-proxy/*` → `NEXT_PUBLIC_BUBBLE_PROXY_URL` (default `https://proxy.testnet.bubble.sodalabs.xyz`).

## Layout

Code lives in `apps/web/src/features/confidential/`. It is lazy-loaded and hidden on other chains or when `NEXT_PUBLIC_PRIVATE_ERC20` is empty.
