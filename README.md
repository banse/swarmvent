# Swarmvent Calendar

Explore 24 square doors in an Advent illustration of the Little Computer Pepes house. Each open frame holds its own illustration or film poster. Select a frame to see the artwork, or use **Door list** to find a date.

On desktop, selecting a door opens its details in a centered popup. Close it with the × button, Escape or a click outside. On a phone, today’s details appear beneath the house. Selecting another door updates that reader. [Desktop](output/playwright/approved-design/desktop.png) · [Desktop popup](output/playwright/approved-design/desktop-popup.png) · [Phone](output/playwright/approved-design/phone.png)

The site is configured for Ethereum mainnet. SwarmventCalendar is `0xa6c835F3791BeA91820267155E1291b752128376`, deployed in block 26,531,275. Door 1 opens December 1, 2026 at 00:00 UTC (01:00 in Berlin). [Launch #3555](https://api.imd.fun/launches/ed06feba-1ccb-4a07-b0af-3177828d0554) · [Verified deployment](MAINNET.md#ethereum-deployment)

## Published site

The IMD swarm copies the site from this repository’s `main` branch. Each publish replaces the static files in `web/` and records their development commit in `build.json`. Those files are ready to serve directly. The calendar contract and swarm-hosted site live in the launch repository. [Build record](build.json) · [Launch repository](https://github.com/identity-md-launches/launch-3555-swarmventcalendar)

The site includes the Gloock and IBM Plex fonts and a copy of MIT-licensed ethers.js. [Gloock license](web/assets/gloock-license.txt) · [IBM Plex license](web/assets/plex-license.txt) · [ethers.js license](web/assets/ethers-LICENSE.md)

## Try the contract locally

Run `npm ci` and `npm run mock` from `/Users/banse/codex/ui/swarmvent`. The server uses Anvil, Forge and solc 0.8.26 to run the pinned calendar contract with a local IMD token and Intake. It starts at noon UTC on December 1. Three disposable wallets each have 10 test IMD. [Local calendar](http://127.0.0.1:4175/) · [Test controls](http://127.0.0.1:4175/mock/)

1. Select Door 1, connect the test wallet, enter a word and contribute 0.50 IMD. Approve the amount and confirm the payment.
2. Open **Test controls**, select the ordered door and choose **Deliver artwork**. Return to the calendar to see the picture in its frame and open the free souvenir mint.
3. Use the controls to switch wallets, refuse a pending order, reopen a delivered door as owner, change the order price or advance the clock.

Ctrl+C stops the mock. Restarting gives you a fresh calendar. To start on December 6 or use a different port, run `npm run mock -- --day 6 --port 4176`. Day 0 opens Advent eve and day 25 opens the archive. [Mock server](scripts/mock-server.mjs)

Run `npm run test:mock` for the end-to-end browser tests. Install the two browser engines with `npx playwright-core install chromium webkit` on first use. Each test opens its own loopback server and disposable wallets. The season test runs the public calendar and test controls from Advent eve through the December 25 archive. [Season test](test/rehearsal/mock-season.test.mjs) · [Wallet and owner flows](test/rehearsal/mock-server.test.mjs) · [Phone test](test/rehearsal/mock-phone.test.mjs)

## Run locally

From this directory, run `npm start` and open the calendar in your browser. The server uses Python 3. The site uses plain HTML, CSS and JavaScript and includes its fonts, house illustration and sample media. [Open the calendar](http://127.0.0.1:4173/)

| View | What to try |
| --- | --- |
| [November 30 at 21:00 UTC](http://127.0.0.1:4173/?preview=eve) | See the unopened house. Select Door 1 beside the mailbox to read its schedule. |
| [December 1 at noon UTC](http://127.0.0.1:4173/?preview=collecting#door/1) | As a returning holder, add the last word for 0.10 IMD. Approve it, confirm the sample payment, then find the souvenir in **My doors**. |
| [December 1 at 18:00 UTC](http://127.0.0.1:4173/?preview=day1#calendar) | Select the framed picture beside the mailbox. Choose **View full-size artwork** to inspect the supplied Advent illustration. |
| [December 24 at 18:00 UTC](http://127.0.0.1:4173/?preview=archive#list) | Open the illustration behind Door 1, play the film behind Door 24 or reclaim the sample contribution at Door 2. |

The default site reads Ethereum. Each dated preview starts at the time shown and ticks while open. Its wallet keeps simulated contributions, mints and refunds in this browser, separately for each scenario.

## Project files

Serve the contents of `web/` over HTTP. Hash routes and relative assets work beneath a subdirectory. Run `npm ci`, `npm run build` and `npm test` to prepare the site and check the Ethereum integration, media resolver, wallet, activation and house geometry. To reproduce the ABI and runtime fingerprint from Solidity, use `npm run build -- --from-source`. The build and rehearsal use the Git revision recorded in the source manifest. [Source manifest](scripts/swarmvent-source.json) · [SwarmventCalendar.sol at 8b18461f](https://github.com/identity-md-launches/launch-3549-src-swarmventcalendar-sol/blob/8b18461f486bfd9b14ee95fcfbf95ccd6a668e62/src/SwarmventCalendar.sol) · [V6 delivery](https://api.imd.fun/jobs/bf8fcd2c-1bf9-4fe0-82e0-08abafaaadc6/result)

`npm run rehearse` exercises the wallet and door workflows in Chromium against a disposable deployment. Run `node scripts/check-media-access.mjs` to measure the public IMD result and asset routes from a browser. Pass a published site URL to check its origin. With the local site open in Playwright CLI, `playwright-cli run-code --filename=test/handover.browser.js` checks prices, retry warnings, and the words a future order would use on pending and delivered doors. The `day-one`, `focus`, `season` and `live-start` browser files in `test/` cover artwork layout, keyboard focus, dated previews and live startup.

Run `npm run check:live` to verify the configured contract and current door state. Run `npm run check:fork` to exercise local purchases and refunds against the deployed bytecode. The static files to publish are in `web/`. [Mainnet verification](MAINNET.md) · [Deployment settings](web/deployment.json)

The served house, frame and door positions are in `web/assets/`. The December 1 review includes the approved mock and earlier layouts. [House artwork](web/assets/advent-house.webp) · [Door map](web/assets/doors.json) · [Door 1 original illustration](web/assets/door-01-artwork.png) · [Approved mock](output/review/dec-1-picture-frames/index.html) · [Earlier side-by-side version](output/review/dec-1-picture-frames/side-by-side.html) · [Earlier design PDF](output/pdf/swarmvent-calendar-review.pdf)
