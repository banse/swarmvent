# Swarmvent Calendar

## The night before Door 1

A returning IMD holder can find today’s door and see when to add a word. The November 30 preview starts at 21:00 UTC, three hours before contributions begin. All 24 doors are shut. Select Door 1, the spruce door beside the mailbox, to read its schedule and contribution rules. Anyone can browse before connecting a wallet. [Unopened house](output/playwright/approved-design/eve.png)

The earlier review contains a desktop calendar at 1280 × 900, the same calendar on a 390 × 844 phone, and a separate December 1 example of the last contribution. The time, word and balance are sample data. [Earlier design PDF](output/pdf/swarmvent-calendar-review.pdf) · [Contribution study](output/review/add-a-word-phone.png)

## The first Advent artwork

At 18:00 UTC on December 1, Door 01 frames the supplied artwork beside the mailbox. All 23 later doors remain shut. Selecting the frame opens a large print with the delivery time, contributors’ words and amount raised. **View full-size artwork** opens the original square image. [Desktop](output/playwright/approved-design/desktop.png) · [Phone](output/playwright/approved-design/phone.png) · [Door detail](output/playwright/approved-design/desktop-popup.png)

## The calendar exterior

The illustration imagines the other side of the **Little Computer Pepes** house on a snowy December night. Its shallow gable, round attic medallion, chimney and mailbox give the building its silhouette. Pepe and the dog wait outside. Evergreen garlands, cranberry bows and amber bulbs trim the facade. [Calendar exterior](web/assets/advent-house.webp) · [Original exterior study](design/winter-workshop.png) · [Art source record](design/winter-workshop.png.json) · [Little Computer Pepes](https://imd.vibingco.de/pepe/)

Four rows of six solid wooden doors face the visitor. Each square bay has its own frame, hinges and brass knob. Dates appear on the panels in a fixed, out-of-order arrangement. Cranberry, spruce and cream are scattered across the facade. Door 1 is at the far left on the ground floor. The film doors are 6 in the third row and 24 in the ground-floor row. [Door positions and colors](web/assets/doors.json)

Selecting a date brings up its details. A future door stays shut when selected. During collection the shutter uncovers a fraction of its own frame equal to the fraction funded. Delivery fills the square opening with the illustration or film poster, with the door number on a plaque below it. Every adjacent door stays visible.

## The imd.fun interface

The split diamond-and-IMD link and compact uppercase navigation come from the imd.fun homepage. The calendar sits on solid black. A slim steel frame holds the nameplate and house. The season dates are printed in cranberry. The door reader shows the date, countdown, funding and available action in IBM Plex Mono. During collection it offers **Add a word**. On delivery it offers **View full-size artwork** and, while eligible, **Mint free** with the deadline and Ethereum gas disclosed. [IMD homepage](https://imd.fun/)

The desktop house fills the available height. Selecting a door opens a centered popup. **Door list** opens a chronological picker in the same popup. Closing returns focus to the original control. On a portrait phone, the entire facade fits between slim black margins and today’s details sit beneath it. Selecting another date updates those details. A short landscape touch screen can place the reader beside the house. [Approved interactive mock](output/review/dec-1-picture-frames/index.html)

## Contributing a word

The third screen brings the contribution form into the terminal. The holder is connected to Ethereum and has no existing allowance. Door 1 has raised 0.40 of 0.50 IMD, so its green door stands four fifths open over the artwork recess. The holder has typed **lantern**. Display the remaining 0.10 IMD as a fixed amount. When a choice is available, offer an editable amount and slider, both capped at the remainder.

1. Enter a word and review the exact payment. A word can contain 1–20 lowercase letters. Explain that the prompt already includes **pepe** if that word is entered.
2. Connect on request, switch to Ethereum if needed, then **Approve 0.10 IMD** when approval is required. After approval confirms, show **Add word · 0.10 IMD**. Re-read the door, allowance and amount before payment. If another holder fills the door or the amount changes, show the new state and let the visitor review it.
3. On confirmation, show the submitted word and its **elfed** souvenir in **My doors**. Preserve the typed word if a signature is dismissed. A read failure offers **Try again**. Pending actions stay visibly pending until the network confirms them.

## What each door offers

| Door state | What the visitor sees and can do |
|---|---|
| Before its UTC day | A closed wooden door carries its date. The terminal gives the exact time contributions begin. |
| Collecting today | The door stands ajar. The terminal shows IMD raised, time left and **Add a word**. A wallet that already contributed can view its souvenir. |
| Fully funded, awaiting art | The door stands open over the dark artwork recess. **The swarm is making this door** replaces the contribution form. This state can continue past midnight. |
| Delivered today | Open and enlarge the artwork. An eligible wallet can **Mint free** once before midnight UTC and pays Ethereum gas. Doors 6 and 24 show a poster with explicit playback and sound controls. |
| Delivered after its mint window | The art remains available to enlarge or play. Add **View on OpenSea** when the collection or token link is verified. A late delivery never starts a new mint window. |
| Underfunded after midnight | The door is shut. A contributor sees **Reclaim my IMD** and their exact amount, then **Reclaimed** after confirmation. Their elfed token stays. A day with no contributions simply says **Closed**. |
| Order price exceeds the door budget | Show the current order price and pause the final payment before approval. Explain the effect of a competing contribution on a smaller payment. |
| Funded order fails or stalls | Show the failure reason and the 48-hour deadline. Intake can close an unanswered request sooner. When the contract permits a retry, show the selected words, skipped words, exact cost, any repeated refusal and the possibility that an earlier result still wins. |
| Owner skips a word after the first order | In the door details, show the skipped word, its paid slot and which words a future order would use. An outstanding order continues with its submitted words. A delivered door shows the current artwork and all its paid words. |
| Owner reopens or corrects a door | A reopened frame shows its status. Its previous media disappears and free mints close until another eligible delivery. An owner correction fills the frame and is credited in the detail view. All original contributions remain visible. |
| Delivered with missing media | The frame says **Delivered**. Its detail view offers a free reload and the delivery record when available. |
| After December 24 | The house becomes an archive. Delivered doors, wallet holdings and outstanding refund claims stay reachable. |

**My doors** shows holdings for the connected wallet, identifies elfed souvenirs and keeps refund claims discoverable after a token transfer. **How it works** explains the fixed UTC dates, gas, refunds, owner media, reopening a door, skipped words, prompt locking and two-step ownership transfer. The footer carries the project’s experimental-software notice.

## Approved design references

The December 1 mock defines the house, popup and phone layouts. The 1536 × 1024 exterior has 24 mapped square bays, each 170 × 170 source pixels. Expose each date, position and state to keyboard and screen-reader users. Keep buttons, countdowns and messages as real controls and text. Provide visible focus, list entries at least 44 × 44 CSS pixels, a single announcement of state changes and reduced-motion support. The contract specification governs the address, ABI and delivered media used by the live calendar. [Approved mock](output/review/dec-1-picture-frames/index.html) · [Earlier side-by-side mock](output/review/dec-1-picture-frames/side-by-side.html) · [Product record](PRODUCT.md) · [Website brief](/Library/Vibes/aidude/ideas/swarmvent-prompts/site-job.json) · [Contract specification](/Library/Vibes/aidude/ideas/swarmvent-prompts/contract-spec.txt)

The responsive website uses the same exterior and a plain black page. Its door list, UTC countdown, contribution form, artwork viewer and local preview wallet are interactive. [Run the website](README.md) · [Website files](web/)
