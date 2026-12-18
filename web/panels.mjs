import {quoteAmount} from "./calendar.mjs";
import {countdown, doorLocation} from "./navigation.mjs";
import {deliveryFileLinks, deliveryRecordUrl, displayArtwork} from "./media.mjs";

const drafts = new WeakMap();
const inProgress = new WeakSet();
const stateNames = {
  upcoming: "Upcoming", collecting: "Collecting", funded: "Swarm at work",
  delivered: "Delivered", closed: "Closed", refundable: "Closed below goal", failed: "Order failed"
};
const stateName = door => door.status === "failed" && door.failureReason === "reopened" ? "Reopened" : stateNames[door.status];
const utcDate = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "short", year: "numeric", timeZone: "UTC"
});
const utcShortDate = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "short", timeZone: "UTC"
});
const utcClock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC"
});

const number = day => String(day).padStart(2, "0");
const live = model => model.scenario === "live";
const needsNetwork = model => live(model) && model.wallet && model.walletChainId !== model.chainId;
const networkName = model => model.chainId === 31337 ? "local Ethereum" : "Ethereum mainnet";

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function imd(value) {
  const raw = String(value ?? "");
  if (!raw || !Number.isFinite(Number(raw))) return "—";
  if (/^\d*(?:\.\d{0,18})?$/.test(raw)) {
    const [whole, fraction = ""] = raw.split(".");
    return `${whole.replace(/^0+(?=\d)/, "") || "0"}.${fraction.replace(/0+$/, "").padEnd(2, "0")}`;
  }
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: 18, useGrouping: false
  });
}

function editorState(model, day, scenario) {
  if (!drafts.has(model)) drafts.set(model, new Map());
  const states = drafts.get(model);
  if (!states.has(day)) states.set(day, {
    word: scenario === "collecting" && day === 1 ? "lantern" : "", amount: null, notice: ""
  });
  const state = states.get(day);
  if (live(model) && state.account !== model.wallet) {
    state.notice = "";
    state.account = model.wallet;
  }
  return state;
}

const pageLink = (route, label, classes = "") =>
  `<a class="${classes}" href="#${route}">${esc(label)}</a>`;

function heading(title, subtitle = "", layout = "page") {
  const tag = layout === "inline" ? "h2" : "h1";
  const attributes = layout === "popup" ? ' id="door-popup-title" autofocus'
    : layout === "inline" ? ' id="door-inline-title"' : "";
  return `<header class="p-face">
    <div class="p-face-copy">
      ${layout === "page" ? '<a class="p-back" href="#calendar" data-act="back"><span class="p-back-arrow" aria-hidden="true"></span>Calendar</a>' : ""}
      <${tag} tabindex="-1"${attributes}>${esc(title)}</${tag}>
      ${subtitle ? `<p>${esc(subtitle)}</p>` : ""}
    </div>
    ${layout !== "page" ? '<button class="p-popup-close" type="button" data-act="close-door" aria-label="Close door details" title="Close door details"></button>' : ""}
  </header>`;
}

function feedback(text = "") {
  return `<p class="p-feedback" data-feedback role="status" aria-live="polite" tabindex="-1">${esc(text)}</p>`;
}

function command(label, action, price) {
  return `<button class="p-command" type="button" data-act="${action}"${price == null ? "" : ' data-price="' + esc(price) + '"'}>${esc(label)}<span class="p-forward" aria-hidden="true"></span></button>`;
}

function walletCommand(model, label, action, price) {
  if (!model.wallet) return command(live(model) ? "Connect wallet" : "Connect preview wallet","wallet");
  if (needsNetwork(model)) return command("Switch to " + networkName(model),"switch-network");
  return command(label,action,price);
}

function transactionMessage(ctx, draft) {
  const {model, route} = ctx;
  const tx = model.pending || model.lastTransaction;
  if (!tx) return "";
  const otherWallet = model.wallet && tx.account !== model.wallet;
  if (!model.pending && (otherWallet || (route.day && route.day !== tx.day))) return "";
  const action = {approve:"approval",contribute:"contribution",mint:"mint",reclaim:"refund",retry:"new order",approveRetry:"retry approval"}[tx.action] || "transaction";
  const account = !model.wallet || otherWallet ? " (" + tx.account.slice(0,6) + "…" + tx.account.slice(-4) + ")" : "";
  const subject = "Door " + number(tx.day) + " " + action + account;
  const status = model.pending ? (tx.stage === "confirming" ? " submitted. Waiting for confirmation." : " is waiting for wallet confirmation.") :
    {confirmed:" confirmed.",reverted:" reverted. Check the door before trying again.",replaced:" was replaced. Check your wallet activity."}[tx.status];
  const receipt = /^0x[a-fA-F0-9]{64}$/.test(tx.hash) && ctx.deployment?.chainId === 1 ?
    `<a href="https://etherscan.io/tx/${tx.hash}" target="_blank" rel="noopener noreferrer">View transaction</a>` : "";
  if (!model.pending && draft?.notice && draft.receiptHash === tx.hash) return receipt ? `<p class="p-wallet-progress">${receipt}</p>` : "";
  const activity = model.pending?.hash && route.view !== "wallet" ? pageLink("wallet","Wallet activity","p-text-link") : "";
  return `<p class="p-wallet-progress" role="status">${esc(subject + status)} ${receipt} ${activity}</p>`;
}

function wordFacts(door) {
  const paid = door.words || [];
  const fact = (label, words, empty) =>
    `<div><dt>${label}</dt><dd>${esc(words.length ? words.join(", ") : empty)}</dd></div>`;
  if (!door.usedWords) {
    const empty = door.status === "upcoming" || door.status === "collecting" ? "None yet" : "None";
    return fact(door.skippedSlots?.length ? "Paid words" : "Contributed words", paid, empty);
  }
  const used = fact(door.ownerMedia ? "Order words" : "Words used", door.usedWords, "None");
  return door.skippedSlots?.length ? used + fact("Paid words", paid, "None") : used;
}

function detailReadout(door, model) {
  const raised = door.raisedExact ?? door.raised;
  const now = model.nowMs();
  const deadline = door.status === "upcoming" ? door.opensAt : door.status === "collecting" ? door.closesAt : null;
  let timing;
  if (door.status === "upcoming") timing = `Contributions start ${utcShortDate.format(door.opensAt)} at 00:00 UTC`;
  else if (door.status === "collecting") {
    const opening = model.deployedAt > door.opensAt ? `Opened at launch, ${utcClock.format(model.deployedAt)} UTC. ` : "";
    timing = opening + `Closes ${utcShortDate.format(door.closesAt)} at 00:00 UTC`;
  }
  else timing = `Door date · ${utcDate.format(door.opensAt)} UTC`;
  return `<section class="p-readout" aria-label="Door status">
    <div class="p-row p-statusrow"><span class="p-state p-state-${door.status}">${stateName(door)}</span>
      <time datetime="${new Date(door.opensAt).toISOString()}">${utcDate.format(door.opensAt).toUpperCase()}</time></div>
    <div class="p-row p-raised"><span>Raised</span><strong>${imd(raised)} / 0.50 IMD</strong></div>
    <div class="p-progress" role="meter" aria-label="Door funding" aria-valuenow="${raised}" aria-valuemin="0" aria-valuemax="0.5" aria-valuetext="${imd(raised)} of 0.50 IMD">
      <span style="width:${Math.min(100, 200 * door.raised)}%"></span></div>
    ${deadline ? `<div class="p-row p-countdown"><span>${door.status === "upcoming" ? "Opens in" : "Closes in"}</span><strong data-countdown="${deadline}">${countdown(deadline, now)}</strong></div>` : ""}
    <p class="p-timing">${esc(timing)}</p>
    <dl class="p-facts">${wordFacts(door)}</dl>
  </section>`;
}

function paymentStage(model, door, word, amount) {
  if (door.fillPriceBlocked) {
    const remaining = door.remainingExact;
    try {
      if (imd(quoteAmount(amount,remaining)) === imd(remaining)) return {
        action:"price-blocked",step:"Order price",stage:"Final payment paused",
        label:"Final payment unavailable",help:"The door can finish funding when the order price is available within its 0.50 IMD budget."
      };
    } catch { /* The form reports invalid amounts when submitted. */ }
  }
  if (!model.wallet) return {
    action: "connect", step: live(model) ? "Wallet" : "Preview wallet", stage: "Connect to contribute",
    label: live(model) ? "Connect wallet" : "Connect preview wallet", help: "Your word stays here while you connect."
  };
  if (needsNetwork(model)) return {
    action: "switch-network", step: "Wallet network", stage: "Switch network",
    label: "Switch to " + networkName(model), help: "Return here to review your contribution."
  };
  if (model.canPay(door.day, amount, word)) return {
    action: "pay", step: "Step 2 of 2", stage: "Payment", label: `Add word · ${imd(amount)} IMD`,
    help: live(model) ? "Confirm the payment in your wallet to add your word." : "Confirm the preview payment to add your word."
  };
  return {
    action: "approve", step: "Step 1 of 2", stage: "Token approval", label: `Approve ${imd(amount)} IMD`,
    help: "Next, confirm payment in your wallet."
  };
}

function contribution(model, door, draft, layout) {
  const remaining = door.remainingExact ?? String(door.remaining);
  const fixed = imd(quoteAmount("0.10", remaining)) === imd(remaining);
  const amount = fixed ? remaining : (draft.amount ?? "0.10");
  const stage = paymentStage(model, door, draft.word, amount);
  const prefix = layout === "page" ? "" : layout + "-";
  return `<form class="p-contribution" novalidate>
    <h2>Add a word</h2>
    ${priceWarning(door)}
    <div class="p-row p-word-label"><label for="${prefix}door-word">Your word</label><span data-count>${draft.word.length} / 20</span></div>
    <input id="${prefix}door-word" name="word" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="20"
      required pattern="[a-z]{1,20}" value="${esc(draft.word)}" aria-describedby="${prefix}word-hint ${prefix}word-error">
    <p class="p-help" id="${prefix}word-hint">Use 1–20 lowercase letters.</p>
    <p class="p-error" id="${prefix}word-error" data-word-error role="alert"></p>
    <div class="p-amount-block">
      ${fixed ? `<div class="p-row"><span>Your contribution</span><strong class="p-amount">${imd(amount)} IMD</strong></div>
          <input type="hidden" name="amount" value="${esc(amount)}"><p class="p-help">This fills Door ${number(door.day)}.</p>`
        : `<div class="p-row"><label for="${prefix}door-amount">Your contribution</label><div class="p-number-field">
          <input id="${prefix}door-amount" name="amount" type="number" inputmode="decimal" min="0.1" max="${esc(remaining)}" step="any" value="${esc(amount)}" aria-describedby="${prefix}amount-hint ${prefix}amount-error"><span>IMD</span></div></div>
          <input type="range" name="slider" min="0.1" max="${esc(remaining)}" step="any" value="${esc(amount)}" aria-label="Adjust contribution in IMD">
          <p class="p-help" id="${prefix}amount-hint">Choose 0.10 to ${imd(remaining)} IMD.</p>`}
      <p class="p-error" id="${prefix}amount-error" data-amount-error role="alert"></p>
      <p class="p-souvenir" data-souvenir></p>
    </div>
    <div class="p-pay">
      <div class="p-row p-step"><span data-step>${esc(stage.step)}</span><span data-stage>${esc(stage.stage)}</span></div>
      <button type="submit" class="p-command"><span data-submit-label>${esc(stage.label)}</span><span class="p-forward" aria-hidden="true"></span></button>
      <p class="p-error" data-transaction-error role="alert"></p>
      <p class="p-pay-help" data-next>${esc(stage.help)}</p>
      <p class="p-help p-local">${live(model) ? "Your wallet shows the network fee before you confirm." : "Local preview. No IMD or gas is spent."}</p>
    </div>
  </form>`;
}

function priceWarning(door) {
  if (!door.fillPriceBlocked) return "";
  const price = door.orderPriceExact;
  const why = price && Number(price) > 0 ? `The swarm order costs ${imd(price)} IMD, above this door’s 0.50 IMD budget.` :
    "The swarm order price is unavailable.";
  const partial = imd(quoteAmount("0.1",door.remainingExact)) !== imd(door.remainingExact);
  const race = partial ? " A smaller payment can still fail if another contribution makes yours the final one before it confirms." : "";
  return `<p class="p-wallet-progress" data-price-warning>${why} The final payment is paused.${race}</p>`;
}

function mediaContent(art, full = false) {
  // The panel shows the gateway's 1024 px copy (art.preview); "View full-size artwork" opens the original.
  const still = full ? art?.image : art?.preview || art?.image;
  if (art?.video) return `<video controls playsinline muted preload="none"${still ? ' poster="' + esc(still) + '"' : ''} aria-label="${art.sample ? 'Preview Advent film' : 'Advent film'}">
    <source src="${esc(art.video)}">Your browser does not support this film.</video>`;
  return still ? `<img src="${esc(still)}" alt="${esc(art.alt)}" decoding="async">` : "";
}

function deliveredRecord(ctx, door, draft) {
  const {model} = ctx;
  const art = displayArtwork(door.artwork,ctx.deployment);
  const hasMedia = Boolean(art?.image || art?.video);
  const fileNames = {record:"delivery record",image:door.isVideo ? "poster" : "artwork",video:"film"};
  const fileLinks = links => links.map(({kind,href}) =>
    `<p><a class="p-text-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">Open ${fileNames[kind]} on ${esc(new URL(href).host)}</a></p>`).join("");
  const external = fileLinks(art?.externalLinks || []);
  const sampleCaption = art?.video && art.sample
    ? (door.day === 6 ? "Advent finale sample from Door 24" : "Sample Advent finale film") : "";
  const label = sampleCaption || (door.isVideo ? "Advent film" : "Advent illustration");
  const fullSize = art?.video ? "View full-size film" : "View full-size artwork";
  const receipt = !door.ownerMedia && live(model) ? deliveryRecordUrl(door.resultUri,ctx.deployment) : null;
  const unavailable = door.ownerMedia ? "The artwork linked by the owner could not be loaded." :
    "The contract records delivery. Its artwork is unavailable in this browser.";
  let media;
  if (hasMedia) {
    media = `<figure class="p-artwork">${mediaContent(art)}${sampleCaption ? `<figcaption>${esc(sampleCaption)}</figcaption>` : ""}</figure>`;
  } else if (external) {
    media = `<div class="p-outcome">${external}</div>`;
  } else if (ctx.artwork?.status(door.day) === "loading") {
    media = '<p role="status">Loading the delivered artwork…</p>';
  } else {
    const direct = live(model) ? fileLinks(deliveryFileLinks(door,ctx.deployment)) : "";
    media = `<div class="p-outcome"><p>${unavailable}</p>${direct}${receipt ? `<a class="p-text-link" href="${esc(receipt)}" target="_blank" rel="noopener noreferrer">Open delivery record</a>` : ""}
      ${live(model) ? command("Retry artwork","retry-art") + '<p class="p-help">Reloading the media is free.</p>' : ""}</div>`;
  }
  return `<div class="p-selected-record">
    ${media}<div class="p-record-meta">
      <div class="p-record-status"><strong class="p-state p-state-delivered">${stateNames.delivered}</strong>
        ${door.deliveredAt ? `<time datetime="${new Date(door.deliveredAt).toISOString()}">${utcClock.format(door.deliveredAt)} UTC</time>` : ""}</div>
      <dl class="p-facts">
        <div><dt>Date</dt><dd><time datetime="${new Date(door.opensAt).toISOString().slice(0, 10)}">${utcDate.format(door.opensAt)}</time></dd></div>
        ${wordFacts(door)}
        <div><dt>Raised</dt><dd>${imd(door.raisedExact ?? door.raised)} / 0.50 IMD</dd></div>
      </dl>
      ${door.ownerMedia ? '<p class="p-help" data-owner-media>Media set by the calendar owner.</p>' : ""}
      ${hasMedia ? external : ""}
      ${hasMedia && art.videoUnavailable ? '<p class="p-wallet-progress">Only the film poster is available. ' + command("Reload film","retry-art") + '</p>' : ""}
      ${orderWords(door)}
      ${hasMedia ? `<button type="button" class="terminal-key p-enlarge" data-act="enlarge">${fullSize}<span class="p-forward" aria-hidden="true"></span></button>` : ""}
      ${outcome(ctx, door)}${transactionMessage(ctx,draft)}${feedback(draft.notice)}
    </div>
  </div>${hasMedia ? `<dialog class="p-art-dialog" aria-label="${esc(label)}">
    <div class="p-dialog-tools"><span>${esc(label)}</span><button class="p-small-key" type="button" data-act="close-art">Close</button></div>
    <div data-large-art></div></dialog>` : ""}`;
}

function orderWords(door) {
  const omitted = (door.skippedSlots ?? []).map(slot => `“${door.words[slot - 1]}” (slot ${slot})`);
  const skipped = omitted.length
    ? `<p data-skipped-words>The owner skipped ${esc(omitted.join(", "))} for future orders. Every NFT keeps all the paid words.</p>` : "";
  const selection = (door.canRetry || omitted.length) && door.retryWords?.length
    ? `<p data-retry-words>A later order would use ${esc(door.retryWords.join(", "))}.</p>` : "";
  return skipped + selection;
}

function outcome(ctx, door) {
  const {model} = ctx;
  let content = "";
  if (door.status === "upcoming") {
    const kind = door.isVideo ? (door.day === 6 ? "A St. Nicholas film" : "The Advent finale") : "An Advent illustration";
    content = `<h2>${kind}</h2>
      <p>Bring one word on ${utcShortDate.format(door.opensAt)}. When contributions reach 0.50 IMD, the swarm uses those words to make the ${door.isVideo ? "film" : "illustration"}.</p>
      ${pageLink("how", "How contributions work", "p-text-link")}`;
  } else if (door.status === "collecting") {
    content = `<h2>Your word is in</h2><p>This door needs another ${imd(door.remainingExact ?? door.remaining)} IMD to commission its artwork.</p>` + priceWarning(door);
  } else if (door.status === "funded" || door.status === "failed") {
    content = door.status === "failed" ? (door.failureReason === "reopened" ? "<h2>Door reopened</h2>" : "<h2>The order failed</h2>") :
      "<h2>The swarm is making this door</h2><p>The 0.50 IMD goal is complete. Its artwork appears here after delivery.</p>";
    if (door.status === "failed" && door.failureReason) content += `<p data-failure-reason>The recorded reason is “${esc(door.failureReason)}”.</p>`;
    if (door.reopened) content += `<p data-reopened>The owner reopened this door. ${model.nowMs() < door.closesAt ?
      "Free minting can resume if another delivery arrives before midnight UTC." : "Its free mint window has ended."}</p>`;
    content += orderWords(door);
    if (ctx.deployment?.chainId === 1 && live(model)) content += `<div class="p-record-links"><a class="p-text-link" data-artwork-job hidden target="_blank" rel="noopener noreferrer">${
      door.status === "funded" ? "Follow the job on IMD Explorer" : "View job on IMD Explorer"}</a></div>`;
    if (door.canRetry && door.retryPriceExact != null) {
      const approved = door.canPayRetry;
      const price = imd(door.retryPriceExact);
      content += `<div class="p-owned"><h3>Order the artwork again</h3>
        ${door.unchangedRefusal ? '<p class="p-wallet-progress" data-refusal-warning>The swarm refused this word selection. Paying again with the same words will repeat that refusal.</p>' : ""}
        <p data-late-result-warning>An earlier order can still deliver this door. If it arrives first, a paid retry buys no additional artwork.</p>
        <p>You pay the current order price of ${price} IMD, plus gas.</p>` +
        walletCommand(model, (approved ? "Retry order · " : "Approve retry · ") + price + " IMD", approved ? "retry" : "approve-retry", door.retryPriceExact) + "</div>";
    } else if (door.canRetry) {
      content += "<p>The order price is currently unavailable.</p>" + command("Refresh order price","refresh-chain");
    } else if (door.retryAt && live(model)) {
      content += `<p>The 48-hour wait ends ${utcDate.format(door.retryAt)} at ${utcClock.format(door.retryAt)} UTC. You can retry sooner if Intake closes the request without an answer.</p>`;
    }
  } else if (door.status === "delivered") {
    if (door.minted) content += live(model) ? "<p>This wallet has minted this door.</p>" : `<p>Your preview mint is in ${pageLink("my-doors", "My doors")}.</p>`;
    else if (model.nowMs() < door.closesAt && door.deliveredAt < door.closesAt) {
      content += `<p>One free mint per wallet until ${utcShortDate.format(door.closesAt)} at 00:00 UTC. Ethereum gas applies on the live calendar.</p>
        ${!model.wallet || door.canMint || needsNetwork(model) ? walletCommand(model, live(model) ? "Mint free" : "Mint free · preview", "mint") : ""}`;
    } else content += `<p>The mint window has closed. The artwork stays here.</p>`;
    if (ctx.deployment?.chainId === 1 && live(model)) {
      const openSea = model.nowMs() >= door.closesAt && /^[1-9]\d*$/.test(String(door.tokenId))
        ? `<a class="p-text-link" href="https://opensea.io/item/ethereum/${esc(ctx.deployment.contractAddress)}/${esc(door.tokenId)}" target="_blank" rel="noopener noreferrer">View on OpenSea</a>` : "";
      content += `<div class="p-record-links">${openSea}
        <a class="p-text-link" data-artwork-job hidden target="_blank" rel="noopener noreferrer">View job on IMD Explorer</a></div>`;
    }
  } else if (door.status === "refundable" || door.status === "closed") {
    content = model.deployedAt >= door.closesAt ? "<h2>Door closed</h2><p>This door’s date ended before the calendar went live.</p>" :
      "<h2>Door closed</h2><p>Contributions ended below the 0.50 IMD goal.</p>";
    if (door.reclaimed) content += `<p>You reclaimed ${imd(door.amountPaidExact ?? door.amountPaid)} IMD.${live(model) && !door.ownsContribution ? " The souvenir belongs to its current holder." : ' Your elfed souvenir is in ' + pageLink("my-doors", "My doors") + '.'}</p>`;
    else if (door.canRefund) content += `<p>Reclaim the exact contribution. The souvenir can still be held or transferred.</p>${walletCommand(model,"Reclaim " + imd(door.amountPaidExact ?? door.amountPaid) + " IMD", "reclaim")}`;
    else if (door.raised > 0) content += model.wallet ? `<p>This wallet has no outstanding refund for this door.</p>` : command(live(model) ? "Check my refund" : "Check my preview refund", "wallet");
  }
  if (door.contributed && !door.reclaimed) content += `<div class="p-owned"><strong>Your word was “${esc(door.myWord)}”.</strong>
    <p>${live(model) ? "View your holdings in " : "Your elfed souvenir is in "}${pageLink("my-doors", "My doors")}.</p></div>`;
  return `<section class="p-outcome">${content}</section>`;
}

function doorPage(ctx) {
  const door = ctx.model.door(ctx.route.day);
  const entry = ctx.doors.find(d => d.day === door.day);
  const draft = editorState(ctx.model, door.day, ctx.scenario);
  const layout = ctx.root.dataset.doorLayout;
  const title = heading("Door " + number(door.day), doorLocation(entry), layout);
  if (door.status === "delivered") return title +
    `<div class="p-screen p-door-content">${deliveredRecord(ctx, door, draft)}</div>`;
  return title + `<div class="p-screen p-door-content">${detailReadout(door, ctx.model)}
    ${door.status === "collecting" && !door.contributed ? contribution(ctx.model, door, draft, layout) : outcome(ctx, door)}
    ${transactionMessage(ctx,draft)}${feedback(draft.notice)}</div>`;
}

function listPage(ctx) {
  const compact = ctx.inline || ctx.popup;
  let funded = 0;
  const rows = [...ctx.doors].sort((a,b) => a.day - b.day).map(entry => {
    const d = ctx.model.door(entry.day);
    if (compact) {
      if (["delivered","funded","failed"].includes(d.status)) funded++;
      return `<li><a id="list-door-${d.day}" href="#door/${d.day}" data-status="${d.status}" aria-label="Door ${number(d.day)}, ${stateName(d)}">${number(d.day)}</a></li>`;
    }
    return `<li><a id="list-door-${d.day}" href="#door/${d.day}"><span class="p-list-day">Door ${number(d.day)}</span><span class="p-list-place">${esc(doorLocation(entry))}</span>
      <span class="p-list-state">${stateName(d)}</span></a></li>`;
  }).join("");
  if (compact) return heading("Door list", `01–24 Dec 2026 · ${funded} of 24 doors funded`, ctx.root.dataset.doorLayout) +
    `<nav class="p-screen p-door-content" aria-label="December doors"><ol class="p-door-list p-date-grid">${rows}</ol></nav>`;
  return heading("Door list", "1–24 December 2026 · UTC") +
    `<div class="p-screen p-other"><ol class="p-door-list" aria-label="December doors">${rows}</ol></div>`;
}

function holdingsPage(ctx) {
  let content;
  if (!ctx.model.wallet) {
    content = `<h2>Your souvenirs</h2><p>Connect a wallet to see its elfed words, free mints and available refunds.</p>${command(live(ctx.model) ? "Connect wallet" : "Connect preview wallet", "wallet")}`;
  } else {
    const holdings = ctx.model.holdings();
    if (!holdings.length) content = `<h2>No souvenirs yet</h2><p>Add a word while a door is collecting to receive an elfed souvenir. After delivery, each wallet can also mint the day’s artwork once.</p>${pageLink("list","Explore the doors","p-text-link")}`;
    else content = `<h2>Your souvenirs</h2><ul class="p-holdings">${holdings.map(item => {
      const d = ctx.model.door(item.day);
      const claim = item.kind === "claim";
      const ownPayment = !live(ctx.model) || claim || item.payer === ctx.model.wallet;
      const token = item.tokenId ? "Token #" + String(item.tokenId) : "";
      const meta = [];
      if (token && !claim) meta.push(token);
      if (ownPayment && item.kind !== "minted") {
        meta.push(imd(item.amountExact ?? item.amount ?? d.amountPaidExact) + " IMD");
        if (item.reclaimed) meta.push("reclaimed");
        else if (d.canRefund) meta.push("refund available");
      }
      const id = "holding-" + item.kind + "-" + item.day + (item.tokenId ? "-" + item.tokenId : "");
      const label = claim ? "Contribution · “" + item.word + "”" : item.kind === "elfed" ? "Elfed · “" + item.word + "”" : "Free mint";
      return `<li><a id="${esc(id)}" href="#door/${item.day}"><strong>Door ${number(item.day)}</strong>
        <span>${esc(label)}</span>${meta.length ? '<span class="p-holding-meta">' + esc(meta.join(" · ")) + '</span>' : ""}</a></li>`;
    }).join("")}</ul>`;
  }
  return heading("My doors") + `<div class="p-screen p-other p-prose">${content}${ctx.model.wallet ? transactionMessage(ctx) : ""}</div>`;
}

function howPage(ctx) {
  return heading("How it works") + `<div class="p-screen p-other p-prose p-rules">
    <section><h2>One day, one door</h2><p>Each door accepts words on its December date and closes at midnight UTC. Contributions start once the contract goes live. A late launch shortens that day’s window. Past dates stay closed.</p>
    <p>Anyone can explore the house. A wallet can add one word per door.</p></section>
    <section><h2>Add a word</h2><p>Choose 1–20 lowercase letters and contribute 0.10–0.50 IMD, up to the amount still needed. A smaller final remainder also counts. The prompt already includes <strong>pepe</strong>.</p>
    <p>Approve your exact amount, then confirm the payment. Your elfed souvenir carries your word as soon as that payment confirms.</p></section>
    <section><h2>Open the artwork</h2><p>At 0.50 IMD the door commissions its artwork. Door 6 opens with a St. Nicholas film and Door 24 closes Advent with a film. Both have original instrumental music. The other 22 doors are illustrations.</p>
    <p>When art arrives during its own day, each wallet can mint one free souvenir until midnight UTC. Ethereum gas applies. Later deliveries remain in the archive.</p></section>
    <section><h2>Refunds and retries</h2><p>If the day ends below 0.50 IMD, each contributor can reclaim their payment once and keep their souvenir. Anyone can pay for a retry when an order fails, when Intake completes it without an answer, or after 48 hours without delivery.</p>
    <p>A retry costs the full current order price, plus gas. An earlier order may still deliver the artwork first.</p></section>
    <section><h2>About the calendar</h2><p>Payments commission the IMD swarm. The NFTs are free souvenirs with no monetary value. The contract fixes payment and refund rules.</p>
    <p>The owner can set a door’s media once, including to deliver a failed or retryable order. Before setting its media, the owner can reopen a delivered door once.</p>
    <p>Once a door has been ordered, the owner can skip paid words for future orders while the artwork is being made, after a failure or after delivery. Every NFT keeps all the paid words.</p>
    <p>The owner can edit the three prompts until locking them permanently, and can transfer ownership in two steps. The new owner must accept.</p>
    <p>Find IMD and its official links at <a href="https://imd.fun/">imd.fun</a>.</p></section>
    ${live(ctx.model) ? '<section><h2>Calendar contract</h2><p>' + networkName(ctx.model) + '</p><p class="p-address">' + esc(ctx.deployment.contractAddress) + '</p></section>' : ''}
    <section class="p-examples"><h2>Try the preview</h2><p>Explore another point in the season using sample data. The preview wallet keeps contributions, mints and refunds in this browser.</p>
    <nav aria-label="Preview dates"><a href="?preview=eve#calendar">November 30 · unopened house</a>
    <a href="?preview=collecting#door/1">December 1 · add a word</a>
    <a href="?preview=day1#calendar">December 1 · Door 1 artwork delivered</a>
    <a href="?preview=archive#list">December 24 · artwork and refunds</a>
    <a href="?preview=today#calendar">Use today’s date</a>${live(ctx.model) ? '' : '<a href="./#calendar">Open the configured calendar</a>'}</nav></section>
  </div>`;
}

function walletPage(ctx) {
  const connected = !!ctx.model.wallet;
  if (live(ctx.model)) {
    const choices = ctx.wallets();
    const switchButton = needsNetwork(ctx.model) ? command("Switch to " + networkName(ctx.model),"switch-network") : "";
    const select = choices.length > 1 ? `<label class="p-wallet-choice">Wallet <select name="wallet-provider">${choices.map(w => '<option value="'+esc(w.id)+'">'+esc(w.name)+'</option>').join('')}</select></label>` : "";
    const pending = ctx.model.pending;
    const recovery = ctx.model.canDismissPending && pending?.account === ctx.model.wallet && !needsNetwork(ctx.model) ?
      `<details><summary>Review missing transaction</summary><p>Your wallet and the public reader could not find this hash. Check your wallet activity for a replacement or cancellation. The original can still be mined if it is broadcast later.</p><p class="p-address">${esc(pending.hash)}</p><button type="button" class="p-small-key" data-act="dismiss-pending" data-hash="${esc(pending.hash)}">I checked my wallet. Stop tracking this hash.</button></details>` : "";
    return heading("Wallet") + `<div class="p-screen p-other p-prose"><h2>${connected ? "Wallet connected" : "Connect a wallet"}</h2>
      ${connected ? '<p class="p-address">'+esc(ctx.model.wallet)+'</p><p>'+ (needsNetwork(ctx.model) ? 'Switch networks to use this calendar.' : 'Connected to ' + networkName(ctx.model) + '.')+'</p>'+switchButton+command("Disconnect wallet","disconnect")
        : choices.length ? '<p>Connect to add a word, mint artwork or claim a refund.</p>'+select+command("Connect wallet","connect") : '<p>Open this site in an Ethereum wallet browser or enable an Ethereum wallet extension.</p>'+command("Check for wallets","discover")}
      <button class="p-quiet" type="button" data-act="return-wallet">Return to previous page</button>${transactionMessage(ctx)}${recovery}${feedback(editorState(ctx.model,0,ctx.scenario).notice)}</div>`;
  }
  return heading("Preview wallet") + `<div class="p-screen p-other p-prose">
    <h2>${connected ? "Wallet connected" : "Connect a local wallet"}</h2>
    <p>Try contributions, souvenirs and refunds with a sample balance. Preview actions stay in this browser and spend no IMD or gas.</p>
    ${connected ? `<p class="p-address">${esc(ctx.model.wallet)}</p>` : ""}
    ${command(connected ? "Disconnect preview wallet" : "Use preview wallet", connected ? "disconnect" : "connect")}
    <button class="p-quiet" type="button" data-act="return-wallet">Return to previous page</button>${feedback()}
  </div>`;
}

function menuPage(ctx) {
  return heading("Menu") + `<nav class="p-screen p-other p-menu" aria-label="Site pages">${[
    ["calendar","Calendar"], ["list","Door list"], ["my-doors","My doors"], ["how","How it works"], ["wallet",live(ctx.model) ? "Wallet" : "Preview wallet"]
  ].map(([route, label]) => pageLink(route, label)).join("")}</nav>`;
}

function setFormCopy(ctx) {
  const form = ctx.root.querySelector(".p-contribution");
  if (!form) return;
  const input = form.elements.word, amount = form.elements.amount.value;
  const door = ctx.model.door(ctx.route.day);
  const stage = paymentStage(ctx.model, door, input.value, amount);
  form.dataset.nextAction = stage.action;
  form.querySelector('button[type="submit"]').disabled = stage.action === "price-blocked" || inProgress.has(ctx.model) || !!ctx.model.pending;
  const text = (selector, value) => { form.querySelector(selector).textContent = value; };
  text("[data-count]", `${input.value.length} / 20`);
  text("[data-step]", stage.step);
  text("[data-stage]", stage.stage);
  text("[data-submit-label]", stage.label);
  text("[data-next]", stage.help);
  const souvenir = input.value ? `“${input.value}”` : "your word";
  text("[data-souvenir]", `Your souvenir will carry ${souvenir} and the elfed trait when payment confirms.`);
}

function lockActions(ctx) {
  const inFlight = inProgress.has(ctx.model);
  const busy = inFlight || !!ctx.model.pending;
  for (const button of ctx.root.querySelectorAll('.p-contribution button[type="submit"]')) button.disabled = busy || button.form.dataset.nextAction === "price-blocked";
  for (const button of ctx.root.querySelectorAll('[data-act="reclaim"], [data-act="mint"], [data-act="approve-retry"], [data-act="retry"]')) button.disabled = busy;
  for (const button of ctx.root.querySelectorAll('[data-act="connect"], [data-act="disconnect"], [data-act="switch-network"], [data-act="dismiss-pending"]')) button.disabled = inFlight;
  for (const field of ctx.root.querySelectorAll('.p-contribution input')) field.disabled = busy;
}

async function transact(ctx, run, message, done) {
  const {model} = ctx;
  if (inProgress.has(model) || (model.pending && ctx.route.view !== "wallet")) return;
  const account = model.wallet;
  const priorHash = model.lastTransaction?.hash;
  const day = ctx.route.day || 0;
  inProgress.add(model);
  lockActions(ctx);
  let success = false;
  try {
    const result = await run();
    success = true;
    if (!day || !live(model) || model.wallet === account) editorState(model,day,ctx.scenario).notice = typeof message === "function" ? message(result) : message;
  } catch (error) {
    const denied = error.code === 4001 || error.code === "ACTION_REJECTED" || error.info?.error?.code === 4001;
    if (!day || !live(model) || model.wallet === account) editorState(model,day,ctx.scenario).notice = denied ?
      "Wallet request declined. You can review it and try again." : String(error.shortMessage || error.message || "The request failed. Try again.").slice(0,500);
  } finally {
    inProgress.delete(model);
    const latest = model.lastTransaction;
    if (day && latest?.hash && latest.hash !== priorHash && latest.day === day && latest.account === account) {
      editorState(model,day,ctx.scenario).receiptHash = latest.hash;
    }
    lockActions({root:ctx.root.ownerDocument,model});
    if (ctx.isCurrent()) {
      ctx.refresh();
      if (success && done) done();
    }
  }
}

function tryPayment(ctx, form) {
  const stage = paymentStage(ctx.model,ctx.model.door(ctx.route.day),form.elements.word.value,form.elements.amount.value);
  if (stage.action === "price-blocked") {
    setFormCopy(ctx);
    return;
  }
  if (!ctx.model.wallet) {
    ctx.openWallet();
    return;
  }
  const wordField = form.elements.word, amountField = form.elements.amount;
  const word = wordField.value, amount = amountField.value;
  if (needsNetwork(ctx.model)) {
    return transact(ctx, () => ctx.model.switchNetwork(), "Network switched. Review the contribution.");
  }
  const showError = (field, selector, message) => {
    field.setAttribute("aria-invalid", "true");
    form.querySelector(selector).textContent = message;
    field.focus();
  };
  if (word === "pepe") return showError(wordField, "[data-word-error]", "The prompt already includes pepe. Choose another word.");
  if (!/^[a-z]{1,20}$/.test(word)) return showError(wordField, "[data-word-error]", "Enter one word using 1–20 lowercase letters.");
  const d = ctx.model.door(ctx.route.day);
  const draft = editorState(ctx.model, d.day, ctx.scenario);
  if (d.status !== "collecting" || d.contributed) {
    draft.notice = "The door changed. Its current status is shown here.";
    ctx.refresh();
    return;
  }
  const remaining = d.remainingExact ?? String(d.remaining);
  try {
    if (imd(quoteAmount(amount, remaining)) !== imd(amount)) {
      draft.amount = remaining;
      draft.notice = `Only ${imd(remaining)} IMD remains. Review the exact payment again.`;
      ctx.refresh();
      return;
    }
  } catch (err) {
    return showError(amountField, "[data-amount-error]", err.message);
  }
  try {
    const currentAction = paymentStage(ctx.model, d, word, amount).action;
    if (form.dataset.nextAction !== currentAction) {
      setFormCopy(ctx);
      form.querySelector("[data-transaction-error]").textContent = "Your wallet approval changed. Review this step again.";
      return;
    }
    if (currentAction === "pay") return transact(ctx, () => ctx.model.contribute(d.day, word, amount),
      (live(ctx.model) ? "Payment confirmed." : "Preview payment confirmed.") + ` Your word “${word}” is saved.`);
    return transact(ctx, () => ctx.model.approve(d.day, word, amount),
      `${imd(amount)} IMD approved${live(ctx.model) ? "" : " in the preview wallet"}. Confirm the payment to add your word.`);
  } catch (err) {
    form.querySelector("[data-transaction-error]").textContent = err.message;
  }
}

export function renderPanel(ctx) {
  const {root, route, model} = ctx;
  const pages = {door: doorPage, list: listPage, "my-doors": holdingsPage, how: howPage, wallet: walletPage, menu: menuPage};
  const previousReview = route.view === "wallet" && root.querySelector('details[open] [data-act="dismiss-pending"]');
  const reviewFocus = previousReview && previousReview.closest("details").contains(root.ownerDocument.activeElement)
    ? root.ownerDocument.activeElement.tagName : null;
  root.dataset.panel = route.view;
  root.dataset.recordDay = route.day || "";
  if (route.view === "door" || route.view === "list") {
    root.dataset.doorLayout = ctx.inline ? "inline" : ctx.popup ? "popup" : "page";
  } else {
    delete root.dataset.doorLayout;
  }
  root.innerHTML = pages[route.view](ctx);
  if (previousReview) {
    const dismiss = root.querySelector('[data-act="dismiss-pending"]');
    if (dismiss?.dataset.hash === previousReview.dataset.hash) {
      const details = dismiss.closest("details");
      details.open = true;
      if (reviewFocus) (reviewFocus === "BUTTON" ? dismiss : details.querySelector("summary")).focus({preventScroll: true});
    }
  }
  if (ctx.popup && model.error) root.querySelector(".p-screen")?.insertAdjacentHTML("afterbegin",
    '<div class="p-wallet-progress" role="status">Showing the last confirmed Ethereum update. <button type="button" class="p-small-key" data-act="refresh-network">Retry connection</button></div>');
  const events = new root.ownerDocument.defaultView.AbortController();
  const options = {signal: events.signal};
  const jobLink = root.querySelector('[data-artwork-job]');
  let jobRetry;
  if (jobLink && ctx.artwork?.jobFor) {
    const door = model.door(route.day);
    // Ask again every 15 s while the door is open, up to 10 minutes: an ordered door's job appears when the Intake admits it
    // (review of job 177d135c: one retry left a later admission hidden until the door was reopened).
    const showJob = async tries => {
      const jobId = await ctx.artwork.jobFor(door);
      if (events.signal.aborted) return;
      if (jobId) {
        jobLink.href = "https://explorer.imd.fun/jobs/" + encodeURIComponent(jobId);
        jobLink.hidden = false;
      } else if (tries < 40) jobRetry = setTimeout(() => showJob(tries + 1), 15000);
    };
    showJob(1);
  }
  setFormCopy(ctx);
  lockActions(ctx);
  // Native Play works with a pointer or keyboard. Later plays respect the viewer's mute choice.
  root.addEventListener("play", event => {
    const film = event.target;
    if (film.tagName === "VIDEO" && !film.dataset.started) {
      film.dataset.started = "true";
      film.muted = false;
    }
  }, {capture:true,signal:events.signal});
  root.addEventListener("input", event => {
    const field = event.target, form = field.closest(".p-contribution");
    if (!form) return;
    const draft = editorState(model, route.day, ctx.scenario);
    draft.notice = "";
    root.querySelector("[data-feedback]").textContent = "";
    form.querySelector("[data-transaction-error]").textContent = "";
    if (field.name === "word") {
      draft.word = field.value;
      field.removeAttribute("aria-invalid");
      form.querySelector("[data-word-error]").textContent = "";
    } else {
      if (field.name === "slider") {
        const rounded = field.valueAsNumber.toFixed(3);
        const maximum = Number(field.max);
        form.elements.amount.value = field.valueAsNumber >= maximum || Number(rounded) >= maximum ? field.max : rounded;
      }
      if (field.name === "amount" && field.value && form.elements.slider) form.elements.slider.value = field.value;
      form.elements.amount.removeAttribute("aria-invalid");
      form.querySelector("[data-amount-error]").textContent = "";
      draft.amount = form.elements.amount.value;
    }
    setFormCopy(ctx);
  }, options);
  root.addEventListener("submit", event => {
    if (event.defaultPrevented || !event.target.matches(".p-contribution")) return;
    event.preventDefault();
    tryPayment(ctx, event.target);
  }, options);
  const dialog = root.querySelector(".p-art-dialog");
  const clearMedia = () => { if (dialog) dialog.querySelector("[data-large-art]").replaceChildren(); };
  dialog?.addEventListener("close", clearMedia, options);
  root.addEventListener("click", event => {
    const control = event.target.closest("[data-act]");
    if (!control || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const action = control.dataset.act;
    const status = root.querySelector("[data-feedback]");
    try {
      switch (action) {
        case "back": ctx.returnToCalendar(); break;
        case "close-door": ctx.closeDoor(); break;
        case "wallet": ctx.openWallet(); break;
        case "return-wallet": (ctx.returnFromWallet || ctx.returnToCalendar)(); break;
        case "discover":
          control.focus({preventScroll: true});
          window.dispatchEvent(new Event("eip6963:requestProvider"));
          if (ctx.wallets().length) {
            ctx.refresh(false);
            root.querySelector('[data-act="connect"]')?.focus({preventScroll: true});
          } else {
            status.textContent = "No wallet found. Enable an Ethereum wallet extension or open this site in your wallet browser, then check again.";
          }
          break;
        case "connect": {
          const selected = root.querySelector('[name="wallet-provider"]')?.value;
          const wallets = live(model) ? ctx.wallets() : [];
          const choice = wallets.find(wallet => wallet.id === selected) || wallets[0];
          transact(ctx, () => model.connect(choice?.provider), "", () => { if (!needsNetwork(model) && !model.pending) ctx.returnFromWallet(); });
          break;
        }
        case "disconnect": transact(ctx, () => model.disconnect(), "Wallet disconnected."); break;
        case "dismiss-pending": transact(ctx, () => model.dismissPending(control.dataset.hash), result =>
          result.status === "dismissed" ? "Tracking cleared for this hash. Review the door before taking another action." : "Your transaction status was updated."); break;
        case "switch-network":
          transact(ctx, () => model.switchNetwork(), "Network switched.", () => { if (route.view === "wallet" && !model.pending) ctx.returnFromWallet(); });
          break;
        case "mint":
        case "reclaim": {
          const day = route.day;
          const note = action === "mint" ? (live(model) ? "Souvenir minted." : "Preview souvenir minted.") : (live(model) ? "Your refund is confirmed." : "Your preview refund is complete.");
          transact(ctx, () => model[action](day),note);
          break;
        }
        case "refresh-chain": transact(ctx, () => model.refresh(),"Order price refreshed."); break;
        case "refresh-network": ctx.retryNetwork(); break;
        case "retry-art": ctx.artwork?.retry(route.day); break;
        case "approve-retry":
        case "retry": {
          const approved = action === "approve-retry";
          const price = control.dataset.price;
          transact(ctx, () => approved ? model.approveRetry(route.day,price) : model.retry(route.day,price),
            approved ? "Retry price approved. Confirm the new order in your wallet." : "New artwork order confirmed.");
          break;
        }
        case "enlarge":
          root.querySelector(".p-artwork video")?.pause();
          dialog.querySelector("[data-large-art]").innerHTML = mediaContent(displayArtwork(model.door(route.day).artwork,ctx.deployment), true);
          dialog.showModal();
          break;
        case "close-art": dialog.close(); break;
      }
    } catch (err) {
      if (status) status.textContent = err.message;
      else throw err;
    }
  }, options);
  return () => {
    events.abort();
    clearTimeout(jobRetry);
    if (dialog?.open) dialog.close();
    clearMedia();
  };
}
