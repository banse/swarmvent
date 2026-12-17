import { createCalendar } from './calendar.mjs';
import { mountFacade, updateFacade } from './facade.mjs';
import { countdown, readRoute, utcDate, utcStamp } from './navigation.mjs';
import { renderPanel } from './panels.mjs';
import { explicitPreview, validateDeployment } from './deployment.mjs';
import { createArtworkStore } from './artwork-store.mjs';
import { discoverWallets } from './wallets.mjs';

const main = document.getElementById('main-content');
const popup = document.getElementById('door-popup');
const popupPanel = popup.firstElementChild;
const desktop = matchMedia(document.getElementById('desktop-layout').media);
const calendarLayout = document.createElement('template');
calendarLayout.content.append(...Array.from(main.childNodes, node => node.cloneNode(true)));
let model, deployment, artwork, map;
let wallets = () => [];
let route;
let selected;
let followToday = true;
let inlineDismissed = false;
let cleanupPage, cleanupInline, cleanupPopup;
let dayKey, tickTimer;
let panelDigest, scheduled = false, pollTimer, polling = false;
const liveNotice = document.getElementById('network-notice');

function isDetail(page) {
  return page?.view === 'door' || page?.houseList === true;
}

function underlyingPage() {
  if (!isDetail(route)) return route;
  return {view: desktop.matches && route.opener ? route.opener.view : 'calendar'};
}

function navigate(hash, state = null, replace = false) {
  if (replace) history.replaceState(state, '', hash);
  else if (location.hash !== hash) history.pushState(state, '', hash);
  render(true);
}

function openDoor(day, control) {
  const replacing = isDetail(route);
  let opener = replacing ? route.opener : {view: route.view, id: control.id};
  if (replacing && !route.houseList && control.classList.contains('advent-door') && opener?.view === 'calendar') {
    opener = {view: 'calendar', id: control.id};
  }
  navigate('#door/' + day, {doorOpener: opener}, replacing);
}

function openHouseList(control) {
  const opener = {view: 'calendar', id: control.id};
  if (route.view === 'door' && route.opener?.view !== 'calendar') {
    navigate('#list', {houseList: true, doorOpener: route.opener}, true);
  } else {
    navigate('#list', {houseList: true, doorOpener: opener}, isDetail(route));
  }
}

function closeDetail() {
  if (!desktop.matches) inlineDismissed = true;
  if (!isDetail(route)) {
    refresh();
    document.getElementById('door-' + selected)?.focus({preventScroll: true});
  } else if (route.opener) {
    history.back();
  } else {
    navigate('#calendar', null, true);
  }
}

function openWallet() {
  navigate('#wallet', {walletReturn: true});
}

function panel(root, page, layout) {
  const isCurrent = () => root.isConnected && !root.hidden && root.dataset.panel === page.view &&
    (!page.day || Number(root.dataset.recordDay) === page.day) && (root !== popupPanel || popup.open);
  return renderPanel({
    root, route: page, model, doors: map.shutters, scenario: model.scenario, deployment, artwork, wallets, isCurrent,
    popup: layout === 'popup', inline: layout === 'inline', closeDoor: closeDetail, openWallet,
    refresh: (focusNotice = true) => {
      if (!isCurrent()) return;
      refresh();
      const notice = root.querySelector('[data-feedback]');
      if (focusNotice && notice?.textContent && (page.view !== 'door' || selected === page.day)) notice.focus({preventScroll: true});
    },
    retryNetwork: poll,
    returnFromWallet: () => history.state?.walletReturn ? history.back() : navigate('#calendar'),
    returnToCalendar: () => navigate('#calendar'),
  });
}

function updateNavigation(page) {
  const wallet = document.getElementById('wallet-nav');
  const address = model.wallet;
  wallet.textContent = address ? address.slice(0,4) + '…' + address.slice(-4) : 'Connect';
  wallet.classList.toggle('is-connected', Boolean(address));
  const label = model.scenario === 'live' ? 'wallet' : 'preview wallet';
  wallet.setAttribute('aria-label', (address ? 'Manage ' : 'Connect ') + label);
  for (const link of document.querySelectorAll('.primary-nav a')) {
    if (link.hash === '#' + page.view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function renderCalendar() {
  if (main.dataset.panel !== 'calendar') {
    main.className = 'station calendar-station';
    main.dataset.panel = 'calendar';
    delete main.dataset.doorLayout;
    main.replaceChildren(calendarLayout.content.cloneNode(true));
    mountFacade(main.querySelector('#doors'), map, openDoor);
  }
  updateFacade(main, map.shutters, model, selected, desktop.matches, deployment);

  const reader = main.querySelector('#inline-panel');
  const rest = main.querySelector('#inline-rest');
  reader.hidden = desktop.matches || (inlineDismissed && !isDetail(route));
  rest.hidden = desktop.matches || !reader.hidden;
  if (!reader.hidden) {
    cleanupInline = panel(reader, isDetail(route) ? route : {view: 'door', day: selected}, 'inline');
  } else {
    reader.replaceChildren();
    if (!rest.hidden) {
      const link = rest.querySelector('#view-door');
      const record = model.door(selected);
      link.href = '#door/' + selected;
      link.firstElementChild.textContent = record.artwork ? (record.isVideo ? 'View film' : 'View artwork') : 'View Door ' + String(selected).padStart(2, '0');
    }
  }
}

function refresh() {
  const page = underlyingPage();
  const showPopup = desktop.matches && isDetail(route);
  cleanupPopup?.();
  cleanupPopup = undefined;
  cleanupInline?.();
  cleanupInline = undefined;
  if (!showPopup && popup.open) {
    popup.close();
    popupPanel.replaceChildren();
  }
  updateNavigation(page);
  if (page.view === 'calendar') {
    cleanupPage?.();
    cleanupPage = undefined;
    renderCalendar();
  } else if (!showPopup || main.dataset.panel !== page.view) {
    cleanupPage?.();
    main.className = 'station panel-station';
    cleanupPage = panel(main, page, 'page');
  }
  if (showPopup) {
    cleanupPopup = panel(popupPanel, route, 'popup');
    if (!popup.open) popup.showModal();
  }
  const heading = showPopup ? popupPanel.querySelector('h1') : isDetail(route) ? main.querySelector('#door-inline-title') : main.querySelector('h1');
  document.title = route.view === 'calendar' ? 'Swarmvent Calendar' : (heading?.textContent || 'Calendar') + ' · Swarmvent Calendar';
  if (model.scenario === 'live') panelDigest = liveDigest();
}

function liveDigest() {
  const day = route.day || selected;
  const inline = main.querySelector('#inline-panel:not([hidden])');
  const view = isDetail(route) ? route.view : inline?.dataset.panel || route.view;
  let content;
  if (view === 'door') content = [model.door(day), artwork.status(day), model.allowance()];
  if (view === 'list') content = map.shutters.map(d => model.door(d.day).status);
  if (view === 'my-doors') content = model.holdings();
  if (view === 'wallet') content = [wallets().map(w => w.id),model.canDismissPending];
  return JSON.stringify([view,day,model.wallet,model.walletChainId,model.pending,model.lastTransaction,model.error,content],
    (_, value) => typeof value === 'bigint' ? String(value) : value);
}

function scheduleLiveUpdate(event = {}) {
  if (event.reason === 'error') showNetworkError(event.error);
  else if (event.reason === 'data' && !model?.error) liveNotice.hidden = true;
  if (scheduled || !route || model?.scenario !== 'live') return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    if (followToday) selected = model.today();
    updateNavigation(underlyingPage());
    if (main.dataset.panel === 'calendar') updateFacade(main,map.shutters,model,selected,desktop.matches,deployment);
    updateClock();
    if (liveDigest() === panelDigest) return;
    const lightbox = document.querySelector('.p-art-dialog:modal');
    if (lightbox) {
      const media = model.door(route.day || selected).artwork;
      const current = lightbox.querySelector('img, video source')?.getAttribute('src');
      if (current && (current === media?.image || current === media?.video)) return;
    }
    const active = document.activeElement;
    const field = active.closest('.p-contribution') && active.name;
    const position = active.type === 'text' ? [active.selectionStart,active.selectionEnd] : null;
    const action = active.dataset.act === 'discover' && route.view === 'wallet' && wallets().length
      ? 'connect' : active.dataset.act;
    const hadPanelFocus = active.closest('.panel-station');
    refresh();
    if (!hadPanelFocus) return;
    const root = popup.open ? popupPanel : main;
    const next = field ? Array.from(root.querySelectorAll('input')).find(el => el.name === field && el.type !== 'hidden') :
      action && Array.from(root.querySelectorAll('[data-act]')).find(el => el.dataset.act === action && !el.disabled);
    if (next) {
      next.focus({preventScroll:true});
      if (position) next.setSelectionRange(...position);
    } else if (popup.open && !popup.contains(document.activeElement)) popupPanel.querySelector('h1')?.focus({preventScroll:true});
  });
}

function restoreOpener(previous) {
  let target = previous.opener && document.getElementById(previous.opener.id);
  if (!target?.getClientRects().length && previous.opener?.view === 'calendar' && ['calendar-list', 'phone-list'].includes(previous.opener.id)) {
    target = Array.from(main.querySelectorAll('[data-house-list]')).find(link => link.getClientRects().length);
  }
  if (!target?.getClientRects().length && route.view === 'calendar') target = document.getElementById('door-' + (previous.day || selected));
  target?.focus({preventScroll: true});
  return Boolean(target);
}

function render(focus = false) {
  const previous = route;
  route = readRoute(location.hash);
  route.houseList = route.view === 'list' && history.state?.houseList === true;
  if (isDetail(route)) {
    route.opener = history.state?.doorOpener;
    inlineDismissed = false;
    if (route.view === 'door') {
      selected = route.day;
      followToday = false;
    }
  }
  refresh();
  updateClock();
  if (!focus) return;
  if (isDetail(route)) {
    const title = document.getElementById(desktop.matches ? 'door-popup-title' : 'door-inline-title');
    title?.focus({preventScroll: true});
    return;
  }
  if (isDetail(previous) && route.view === (previous.opener?.view || 'calendar') && restoreOpener(previous)) return;
  window.scrollTo({top: 0, behavior: 'instant'});
  main.focus({preventScroll: true});
}

function keepTabInPopup(event) {
  if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey || event.target.closest('dialog') !== popup) return;
  const controls = Array.from(popupPanel.querySelectorAll('a[href], button:enabled, input:enabled, video[controls], [tabindex="0"]'))
    .filter(node => node.tabIndex >= 0 && node.getClientRects().length && node.closest('dialog') === popup);
  const first = controls[0], last = controls.at(-1);
  const edge = event.shiftKey ? first : last;
  const pastEdge = event.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  if (edge && (event.target === edge || (edge.compareDocumentPosition(event.target) & pastEdge))) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

function outsidePopup(event) {
  if (event.target !== popup) return false;
  const box = popup.getBoundingClientRect();
  return event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom;
}

function updateClock() {
  const now = model.nowMs();
  const time = document.getElementById('site-time');
  time.textContent = utcStamp(now);
  time.dateTime = new Date(now).toISOString();
  for (const node of document.querySelectorAll('[data-countdown]')) node.textContent = countdown(Number(node.dataset.countdown), now);
  const today = model.door(model.today());
  let summary = '';
  if (now < today.opensAt) {
    summary = 'Door 01 starts collecting in ' + countdown(today.opensAt, now);
  } else if (model.scenario === 'live') {
    summary = now >= today.closesAt ? 'Advent archive' :
      'Door ' + String(today.day).padStart(2,'0') + ' · ' + today.raisedExact + ' IMD · ' + countdown(today.closesAt,now) + ' left';
  }
  for (const el of main.querySelectorAll('.live-today')) {
    el.hidden = !summary;
    el.textContent = summary;
  }
}

function tick() {
  clearTimeout(tickTimer);
  if (document.hidden) return;
  const now = model.nowMs();
  const date = utcDate(now);
  if (dayKey && date !== dayKey) {
    if (followToday) selected = model.today();
    refresh();
  }
  dayKey = date;
  updateClock();
  tickTimer = setTimeout(tick, 60025 - (now % 60000));
}

function switchLayout() {
  const focused = document.activeElement;
  const fieldName = ['word', 'amount', 'slider'].includes(focused.name) ? focused.name : null;
  refresh();
  if (isDetail(route)) {
    const reader = desktop.matches ? popupPanel : document.getElementById('inline-panel');
    const field = fieldName && reader.querySelector('[name="' + fieldName + '"]:not([type="hidden"])');
    (field || reader.querySelector('h1, h2'))?.focus({preventScroll: true});
  } else if (desktop.matches && focused.closest('#inline-reader')) {
    main.querySelector('#door-' + selected)?.focus({preventScroll: true});
  }
}

function syncStorage(event) {
  const prefix = 'swarmvent:preview:v1:' + model.scenario + ':';
  if (event.key && !event.key.startsWith(prefix)) return;
  const key = event.key?.slice(prefix.length);
  if (key === 'actionTime') return;
  const reader = popup.open ? popupPanel : main.querySelector('#inline-panel:not([hidden])');
  if (reader?.dataset.panel === 'door' && key) {
    const day = route.day || selected;
    const affected = key === 'connected' || key.endsWith('-' + day) || (key === 'approval' && reader.querySelector('.p-contribution'));
    if (!affected) {
      if (main.dataset.panel === 'calendar') updateFacade(main, map.shutters, model, selected, desktop.matches, deployment);
      return;
    }
  }
  refresh();
}

async function json(path) {
  const response = await fetch(path,{cache:'no-cache'});
  if (!response.ok) throw Error('Could not load ' + path + '.');
  return response.json();
}

function showNetworkError() {
  liveNotice.querySelector('span').textContent = 'Ethereum data is temporarily unavailable. Showing the last confirmed update.';
  liveNotice.hidden = false;
}

async function poll() {
  clearTimeout(pollTimer);
  if (document.hidden || polling) return;
  polling = true;
  try {
    await model.refresh();
    liveNotice.hidden = true;
    scheduleLiveUpdate();
  } catch { showNetworkError(); }
  finally {
    polling = false;
    if (!document.hidden) pollTimer = setTimeout(poll,15000);
  }
}

async function loadModel() {
  const preview = explicitPreview(location.search);
  if (preview) return createCalendar({scenario:preview});
  deployment = validateDeployment(await json('./deployment.json'),location.origin);
  if (!deployment.contractAddress) return createCalendar();
  const mode = document.getElementById('site-mode');
  mode.textContent = deployment.chainId === 1 ? 'Ethereum mainnet' : 'Local Ethereum rehearsal';
  mode.title = 'Calendar and contract details';
  // assets/history.json: the event history up to its block, shipped with the site (scripts/history-snapshot.mjs). The page
  // reads only later blocks; a missing or stale file costs a full read, never a wrong calendar (chain.mjs checks it).
  const [{createChainCalendar},{createMediaResolver,createArtworkJobResolver},abi,history] = await Promise.all([
    import('./chain.mjs'),import('./media.mjs'),json('./assets/swarmvent-abi.json'),json('./assets/history.json').catch(() => null),
  ]);
  wallets = discoverWallets(window,scheduleLiveUpdate);
  artwork = createArtworkStore(createMediaResolver(deployment),scheduleLiveUpdate,createArtworkJobResolver(deployment));
  return createChainCalendar({config:deployment,abi,history,artworkFor:artwork.artworkFor,onChange:scheduleLiveUpdate});
}

async function start() {
  main.setAttribute('aria-busy','true');
  for (const button of main.querySelectorAll('[data-house-list]')) button.disabled = true;
  [map, model] = await Promise.all([json('./assets/doors.json'),loadModel()]);
  main.removeAttribute('aria-busy');
  selected = model.today();
  map.shutters.sort((a, b) => a.row - b.row || a.column - b.column);
  if (model.scenario === 'live') {
    liveNotice.querySelector('button').addEventListener('click',poll);
    document.addEventListener('visibilitychange',poll);
    document.addEventListener('close',event => { if (event.target.matches('.p-art-dialog')) scheduleLiveUpdate(); },true);
    document.addEventListener('error',event => {
      const source = event.target;
      if (!(source instanceof Element) || !source.matches('img.door-art, .p-artwork img, .p-artwork source, .p-artwork video, .p-art-dialog img, .p-art-dialog source, .p-art-dialog video')) return;
      const day = Number(source.closest('[data-day]')?.dataset.day || route?.day || selected);
      const url = source.getAttribute('src') || source.currentSrc || source.querySelector('source')?.getAttribute('src');
      artwork.failed(day,url);
    },true);
    pollTimer = setTimeout(poll,15000);
  }
  window.addEventListener('hashchange', () => render(true));
  desktop.addEventListener('change', switchLayout);
  popup.addEventListener('cancel', event => {
    if (event.target !== popup) return;
    event.preventDefault();
    closeDetail();
  });
  popup.addEventListener('keydown', keepTabInPopup);
  let backdropPress = false;
  popup.addEventListener('pointerdown', event => { backdropPress = event.button === 0 && outsidePopup(event); });
  popup.addEventListener('pointercancel', () => { backdropPress = false; });
  popup.addEventListener('click', event => {
    if (backdropPress && outsidePopup(event)) closeDetail();
    backdropPress = false;
  });
  document.addEventListener('visibilitychange', tick);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !desktop.matches && main.querySelector('#inline-panel:not([hidden])') && !document.querySelector('dialog:modal')) {
      event.preventDefault();
      closeDetail();
    }
  });
  if (model.scenario !== 'live') {
    const mode = document.getElementById('site-mode');
    mode.textContent = 'Local preview';
    mode.title = 'See the available calendar previews';
    window.addEventListener('storage', syncStorage);
  }
  document.querySelector('.skip').addEventListener('click', event => { event.preventDefault(); main.focus(); });
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const control = event.target.closest('[data-house-list], a[href]');
    if (!control) return;
    const href = control.getAttribute('href');
    if (control.hasAttribute('data-house-list')) {
      event.preventDefault();
      openHouseList(control);
    } else if (href?.startsWith('#door/')) {
      const destination = readRoute(href);
      if (destination.view !== 'door') return;
      event.preventDefault();
      openDoor(destination.day, control);
    } else if (href === '#wallet') {
      event.preventDefault();
      openWallet();
    }
  });
  render();
  tick();
}

start().catch(error => {
  console.error('Calendar startup failed', error);
  main.removeAttribute('aria-busy');
  const message = document.createElement('p');
  message.className = 'load-error';
  message.setAttribute('role', 'alert');
  message.append('The calendar could not load. ' + error.message + ' ');
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Try again';
  reload.addEventListener('click', () => location.reload());
  message.append(reload);
  main.replaceChildren(message);
});
