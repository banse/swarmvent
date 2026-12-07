# Swarmvent Calendar

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The primary visitor is a returning IMD holder who comes to add a word to today’s door. Anyone can explore the house and enjoy delivered artwork before connecting a wallet.

## Product Purpose

From December 1 through 24, 2026, visitors commission one piece of Advent art together each day. Their words determine what the IMD swarm makes. December 6 features a St. Nicholas film, and a second film closes Advent on December 24. Both feature original instrumental music. The other 22 doors commission square illustrations.

## Capabilities and Constraints

- Each door accepts one word per wallet during its own UTC day. Words use 1–20 lowercase letters. The prompts already include `pepe` as their first word, so contributors choose another.
- A contribution costs 0.1–0.5 IMD, capped at the amount still needed. A final remainder below 0.1 IMD is valid. The contributor receives an ERC-721 souvenir with their word and the `elfed` trait as soon as their contribution confirms.
- Reaching 0.50 IMD places the order if its live price fits the budget. A payment that would fill an over-budget door is paused. Every contribution reserves enough gas to order the artwork if another contribution confirms first.
- The dates are fixed. A late deployment shortens the active day and leaves earlier dates closed. Delivery during the door’s own UTC day opens one free mint per wallet until midnight. Ethereum gas applies. Later artwork stays in the archive.
- After an underfunded day, each contributor can reclaim their exact payment once and keep their souvenir. The contract allows an order retry after failure, after 48 hours, or as soon as Intake completes a request without answering. The person retrying pays the full current price. An earlier order can still deliver first.
- Once a door has been ordered, the owner can skip a paid word for future orders. Visitors can see the skipped words and future selection while the artwork is in progress, after failure and after delivery. Every NFT keeps all the paid words.
- The owner can set media once, reopen a delivered door once before correction and transfer ownership in two steps. The owner can edit the three prompts until they lock them. The site gives owner-supplied media precedence and offers a free reload and delivery record when a file is unavailable.
- The website ships as a static directory with relative asset paths for IPFS. The live calendar verifies the contract, reads the doors through Multicall3 and requests wallet access on an explicit action. Dated previews keep simulated transactions in the visitor’s browser. [Mainnet setup](MAINNET.md)

## Brand Commitments

Use the name **Swarmvent Calendar** and collection symbol `SWARMVENT`. The website takes its visual language from **imd.fun**. The split diamond-and-IMD link and compact uppercase navigation sit above the calendar on a solid black page. A slim steel frame holds the nameplate and house. A desktop door opens in a centered popup. On a phone, its details sit beneath the house. Phosphor-green readouts give the date, funding and available action in IBM Plex Mono. [IMD homepage](https://imd.fun/)

**Little Computer Pepes** supplies the architectural reference for the illustration. The Advent calendar shows the house from outside, with its low gable, round attic medallion, chimney and mailbox. Pepe and the dog stand in the snow. Four rows of six square wooden doors carry out-of-order dates and a fixed mix of cranberry, spruce and cream. An open door frames one square illustration or film poster in its original bay. Brass knobs, amber lights, evergreen garlands and red bows complete the facade. [Little Computer Pepes](https://imd.vibingco.de/pepe/) · [The house project](/Library/Vibes/aidude/ideas/seat-house-life-sim.md) · [Calendar illustration](web/assets/advent-house.webp)

## Evidence on Hand

The November 29 website prompt defines the calendar states, navigation and static delivery. The November 30 design direction pairs the imd.fun interface with a newly illustrated exterior of the Little Computer Pepes house. The source record identifies the visual reference and the calendar artwork. [Art source record](design/winter-workshop.png.json) · [Website brief](/Library/Vibes/aidude/ideas/swarmvent-prompts/site-job.json)

The v6 handover updates the owner’s word-selection rules for the swarm-built calendar. The source manifest identifies its delivery and repository. Mainnet activation fills the empty contract address. Review screens use sample times, balances and words. [V6 handover](/Library/Vibes/aidude/ideas/swarmvent-site-handover-v6.md) · [V5 integration brief](/Library/Vibes/aidude/ideas/swarmvent-site-handover.md) · [Source manifest](scripts/swarmvent-source.json) · [Media templates](/Library/Vibes/aidude/ideas/swarmvent-prompts/README.md)

Door 1 uses the supplied illustration of Pepe beside a snowy well. The square original, including its brass “10” plaque, appears in the December 1 mock and its archive entry. [Door 1 illustration](web/assets/door-01-artwork.png)
