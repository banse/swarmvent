# Connecting the Swarmvent Calendar

Swarmvent uses fix v6 of the swarm-built `src/SwarmventCalendar.sol` at commit `8b18461f486bfd9b14ee95fcfbf95ccd6a668e62`. IMD job `bf8fcd2c-1bf9-4fe0-82e0-08abafaaadc6` delivered it on 2026-11-30 at 21:38 UTC. Activation verifies the deployed runtime against this release. [Source manifest](scripts/swarmvent-source.json) · [Solidity source at 8b18461f](https://github.com/identity-md-launches/launch-3549-src-swarmventcalendar-sol/blob/8b18461f486bfd9b14ee95fcfbf95ccd6a668e62/src/SwarmventCalendar.sol) · [V6 delivery](https://api.imd.fun/jobs/bf8fcd2c-1bf9-4fe0-82e0-08abafaaadc6/result) · [Deployment settings](web/deployment.json)

## Ethereum deployment

SwarmventCalendar went live at `0xa6c835F3791BeA91820267155E1291b752128376` in Ethereum block **26,531,275** on November 30, 2026 at 23:06:47 UTC (December 1 at 00:06:47 in Berlin). The official launch lists one deployed artifact. Its release commit `9030b81671df6082ed821e1b2384381d5ff434ac` changed only the notes in `launch.json` relative to the site's v6 pin. [Launch #3555](https://api.imd.fun/launches/ed06feba-1ccb-4a07-b0af-3177828d0554) · [Release commit](https://github.com/identity-md-launches/launch-3555-swarmventcalendar/commit/9030b81671df6082ed821e1b2384381d5ff434ac) · [Ethereum receipt](https://etherscan.io/tx/0xe0508890b8fb56958d1c8c33a404a2b6d0e54be82e855a31c8984dd7a36f3acd)

The factory call contained the exact compiled creation bytes and all four constructor arguments. The ownership event assigned the requester, `0x887b86B6B6957F7bbeA88B8CEfD392f39236A88C`, as initial owner. The 22,561-byte instance runtime has Keccak-256 `0x3b1379d57523adebd4b711ab066166fefd7b97689b2bfa40ab8bfd04718a058d`. The launch recorded successful explorer verification at 23:09:22 UTC. [Contract](https://etherscan.io/address/0xa6c835F3791BeA91820267155E1291b752128376#code) · [Saved deployment](web/deployment.json)

At block **26,531,288**, all 24 doors were upcoming and the Intake price was **0.50 IMD**. Chromium loaded the locally served production site against Ethereum, verified the displayed address, opened the desktop door popup and exercised the inline phone reader. Both order and refund tests passed on a fork of the deployed instance at its creation block. [Live reads](output/mainnet/chain-check.json) · [Browser check](output/mainnet/browser-check.json) · [Mainnet calendar screenshot](output/mainnet/calendar.png) · [Fork results](output/mainnet/fork-test.log)

At launch the site read Ethereum through PublicNode, with BlockPI as its fallback. During verification dRPC returned HTTP 429 on a normal calendar load. BlockPI served all 24 doors and the 0.50 IMD price. With a simulated HTTP 503 from PublicNode, Chromium automatically switched to BlockPI and all 13 startup requests succeeded. The December 2 build added Tenderly and MEV Blocker ahead of BlockPI. [Browser failover check](output/mainnet/fallback-check.json) · [Deployment endpoints](web/deployment.json) · [BlockPI public RPC](https://public.blockpi.io/)

## Reproduce the build

Run these commands in `/Users/banse/codex/ui/swarmvent`. The source build and rehearsal require Git, Foundry with solc 0.8.26, and Chromium. Install the Playwright browser with `npx playwright-core install chromium` if needed.

```sh
npm ci
npm run build -- --from-source
npm test
npm run rehearse
```

The source build fetches the pinned revision into `.cache/swarmvent-contract/<commit>/` and uses its own `foundry.toml` with solc 0.8.26, Cancun, 200 optimizer runs and `bytecode_hash = "none"`. It builds the calendar and its test contracts and regenerates the ABI and normalized runtime fingerprint. The regular `npm run build` checks the bundled ABI, fingerprint, source and deployment settings offline. [Build script](scripts/contract-build.mjs) · [ABI](web/assets/swarmvent-abi.json) · [Runtime fingerprint](scripts/swarmvent-runtime.json)

The rehearsal starts temporary loopback services and Chromium, deploys the calendar on Anvil, activates a separate copy of the website and uses the swarm test suite’s `SwarmIMD` and `SwarmIntake`. The Intake fixture implements v2’s four-field request record with the completed flag. An explicit `--artifacts /path/to/out` must match the pinned build. Use `--browser /path/to/chromium` for a separately installed browser. [Rehearsal entry point](scripts/rehearse.mjs)

For manual testing, `npm run mock` starts the same Solidity release on a fresh local chain. Open the house at port 4175. Its test controls at `/mock/` let you select a funded wallet, deliver or refuse an order, reopen a door, adjust the price and advance the chain clock. [Mock instructions](README.md#try-the-contract-locally)

## Contract behavior covered locally

The rebuilt v6 ABI is byte-identical to v5’s 121 entries, with Keccak-256 `0xdca67cf7cb383e0b37d08235af78d2eed4f9f09fb4991b79ce883281cc7cd930`. The v6 runtime is 22,561 bytes. Its normalized Keccak-256 is `0x0f145fc32fde48dc48c1f369c3b92731937d57118ac8efd8178c50e1c3541a54`. Activation accepts v6 and rejects the compiled v5 (`19c3fb2d`) and v4 (`0c43958e`) runtimes before reading getters or writing the site configuration. [Runtime fingerprint](scripts/swarmvent-runtime.json) · [Activation tests](test/activate.test.mjs)

On 2026-11-30, all 78 site tests and all 239 Foundry tests in the published checkout passed, including 148 specific to Swarmvent. The handover’s 240th check is a separate order-body test. Running it against v5 and v6 produced byte-identical requests for Doors 1, 6, 7 and 24 when all paid words were included. [V6 handover](/Library/Vibes/aidude/ideas/swarmvent-site-handover-v6.md)

The full mock E2E passed across Chromium and iPhone-profile WebKit before and after the mainnet configuration was activated. The runs took 126 and 91 seconds respectively. Three wallets made 24 contributions totalling 11.70 test IMD. The calendar delivered 21 illustrations and two playable 1080 × 1080 films, issued 23 free mints and refunded the 0.20 IMD paid into Door 12. The test read the owners of all 47 NFTs and checked each delivered frame against its own delivery directory. The mock supplies the same sample art to each order. [First run](output/playwright/mock-e2e/full.log) · [Post-activation run](output/playwright/mock-e2e/post-activation.log) · [Archive](output/playwright/mock-e2e/archive.png) · [Phone](output/playwright/mock-e2e/phone.png)

In the Chromium rehearsal, a wallet with no prior contributions paid for a retry after the original request was refused. The new request contained only the selected words. In a separate delivered door, an owner skip preserved the visible artwork and the metadata of all three existing NFTs. Reopening and retrying used the new word selection. [Browser rehearsal cases](test/rehearsal/revisions.mjs)

Run the upstream suite from the published checkout after the source build. Add `--match-path test/SwarmventCalendar.t.sol` to run only the calendar tests.

```sh
forge test --root .cache/swarmvent-contract/8b18461f486bfd9b14ee95fcfbf95ccd6a668e62 --offline --summary
```

| Flow | What to verify |
| --- | --- |
| Contributions | Every elf payment can become the order. The wallet transaction includes gas for that path. The final payment is paused when the live order price exceeds the 0.50 IMD door budget. Smaller contributions remain possible. |
| Retry eligibility | Read `canRetry(day)` at the same confirmed block as the door. A failed order can be retried immediately. An unanswered order can be retried at 48 hours or as soon as Intake completes it without an answer. Retry approval is exactly the current `retryPrice()`, including a price above 0.50 IMD. |
| Failure and word selection | After the first order, show the paid slots excluded from future orders, including while the first order is outstanding or after delivery. A later order uses the remaining words. Compare the refused order’s submitted selection with the current one before warning about a repeated refusal. The NFTs retain every paid word. |
| Owner corrections | A reopened door hides its previous URI and closes free mints. The original delivery deadline still applies. An owner media correction can deliver a failed or eligible ordered door. Its emitted image and animation take priority in the frame and detail view. |
| Media recovery | A delivered receipt may contain zero files. The browser can follow the winning request back to its ordering transaction and admitted job. A temporary outage, unavailable file or blocked cross-origin response leaves the delivery visible, with a free reload and a link to its record where available. |
| UTC schedule | Each date has a fixed midnight-to-midnight UTC window. A late launch shortens the active day. Earlier dates stay closed. A late delivery remains in the archive and does not start a new free-mint window. |
| Wallet and activation | The rehearsal exercises funding, free mints, transferred tokens, refunds to the original payer, transaction recovery, receipt-based activation and address discovery. The real configuration stays outside the rehearsal. |

Each `elf` transaction reserves the larger of 1,150,000 gas and 125% of its current estimate. Measurements for v5 on an Anvil fork of Ethereum block 26,530,611 used the deployed IMD and Intake code and 7,000-byte prompts on Doors 1, 6 and 24. Three partial estimates of 196,192 gas became orders using 906,611–906,709 gas after another contribution landed. Direct fills used up to 963,096 gas. These figures are gas units. The wallet shows the fee at the time of signing.

### Check a public media origin

Run `node scripts/check-media-access.mjs` to probe from a temporary loopback page. Pass the published site URL as the argument to test from that origin. The probe opens Chromium, reads the public snapshot, Intake receipt and job result and decodes an accepted image. Its output includes HTTP status, browser response type, allowed origin, file counts and image dimensions. The receipt and image job are independent public samples. [Browser probe](scripts/check-media-access.mjs)

On 2026-11-30, Chromium read these routes from localhost and the public gateway origin `https://imd-ipfs.xyz`. Both runs returned HTTP 200 for all three JSON requests with `Access-Control-Allow-Origin: *` and decoded the 1024 × 1536 image. The sample Intake snapshot returned an empty file list. Cross-origin access and file availability can change independently. [Empty snapshot](https://api.imd.fun/intake-results/16f55699-008c-4125-8d9f-c5500328ae25) · [Image job](https://api.imd.fun/jobs/c10499b5-b489-4efe-b2cc-584b3fee1c16/result)

## Reproduce the activation

1. Inspect the deployed address or its creation transaction. A dry run reads public Ethereum data.

   ```sh
   npm run activate -- --address 0xa6c835F3791BeA91820267155E1291b752128376 --tx 0xe0508890b8fb56958d1c8c33a404a2b6d0e54be82e855a31c8984dd7a36f3acd --dry-run
   ```

   With a creation hash, use `--tx 0xDEPLOYMENT_HASH`. For a factory deployment, supply both `--tx` and `--address`. An optional `--rpc` selects a verification endpoint with access to historical blocks.

2. Save the verified address, creation transaction, deployment block and instance bytecode hash. Then verify the saved configuration.

   ```sh
   npm run activate -- --address 0xa6c835F3791BeA91820267155E1291b752128376 --tx 0xe0508890b8fb56958d1c8c33a404a2b6d0e54be82e855a31c8984dd7a36f3acd
   npm run activate -- --check
   npm run build
   ```

   Activation checks the release fingerprint, creation evidence, canonical block, IMD token, Intake, action, season constants, ERC-721 interface and all 24 doors. A runtime mismatch stops activation before it writes the settings. The intended mainnet constructor uses Intake v2 `0xa43e6f75ee006411f79ac1c84120606c2330de82`, IMD `0xd34a99bc0f67ae1bbd63c660e6d0b0dd03e263b7`, the bytes32 action `job.open@job-1` and the launch payer as initial owner. [Activation command](scripts/activate.mjs)

3. Publish all of `web/`, including `deployment.json`, `assets/` and `vendor/`. Open the site without a preview query and check **Ethereum mainnet** in the footer and **How it works → Calendar contract**. Recheck media access from the published origin. The first production contribution, delivery and marketplace indexing can then be checked against their real receipts. Dated preview links continue to use local sample data.

## Test the deployed instance

`npm run check:live` verifies the activation record, then reads all 24 doors through the site's Ethereum adapter. It reports the block, active date, Intake price and any actual orders. For a delivered door it follows the site's media resolver and checks the files. A calendar with no orders produces an empty order list. [Read-only check](scripts/check-live.mjs)

`npm run check:fork` reads Ethereum state at the deployment block and runs two Foundry tests in memory. Two test wallets fund a door, receive their NFTs and create a real Intake request on the fork. A second test advances past an underfunded door and verifies that the payer receives the refund and keeps the NFT. The printed block identifies the snapshot. Use `-- --block NUMBER` for another block with an untouched door still in season. [Fork runner](scripts/check-fork.mjs) · [Test cases](test/fork/DeployedCalendar.t.sol)

Before launch, both tests passed with the submitted v6 constructor on a fork of Ethereum block 26,531,062. That run used Ethereum’s deployed IMD and Intake code, a 0.50 IMD order price, and a calendar created inside Anvil. [Ethereum block 26,531,062](https://etherscan.io/block/26531062)

For a browser check, open the activated site's URL in Playwright CLI and run `playwright-cli run-code --filename=test/active-chain.browser.js`. It reads the same calendar anonymously, opens Door 1 on desktop and Door 6 on a phone, and compares the address in **How it works** with the activated configuration. [Browser test](test/active-chain.browser.js)
