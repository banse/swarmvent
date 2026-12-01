import {doorLocation} from './navigation.mjs';
import {displayArtwork} from './media.mjs';

const stateNames = {
  upcoming: 'Closed until its date', collecting: 'Collecting', funded: 'The swarm is making the artwork',
  delivered: 'Artwork delivered', refundable: 'Closed below the goal', closed: 'Closed', failed: 'Artwork order failed',
};

export function mountFacade(container, map, openDoor) {
  const controls = document.createDocumentFragment();
  for (const door of map.shutters) {
    const [left, top, right, bottom] = door.leafBox;
    const width = right - left, height = bottom - top;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'advent-door';
    button.id = 'door-' + door.day;
    button.dataset.day = door.day;
    button.tabIndex = -1;
    Object.assign(button.style, {
      left: left / map.width * 100 + '%', top: top / map.height * 100 + '%',
      width: width / map.width * 100 + '%', height: height / map.height * 100 + '%',
    });
    button.style.setProperty('--leaf-size', map.width / width * 100 + '% ' + map.height / height * 100 + '%');
    button.style.setProperty('--leaf-position', left / (map.width - width) * 100 + '% ' + top / (map.height - height) * 100 + '%');
    button.innerHTML = '<span class="door-recess" aria-hidden="true"><span class="door-words"></span><img class="door-art" alt="" hidden><span class="door-date"></span><span class="door-leaf"></span></span><span class="refund-ribbon" aria-hidden="true" hidden></span>';
    button.querySelector('.door-date').textContent = String(door.day).padStart(2, '0');
    button.addEventListener('click', () => openDoor(door.day, button));
    controls.append(button);
  }
  container.replaceChildren(controls);

  const buttons = Array.from(container.children);
  const columns = Math.max(...map.shutters.map(door => door.column));
  const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
  container.addEventListener('keydown', event => {
    const current = buttons.indexOf(event.target);
    if (current === -1) return;
    let next;
    if (Object.hasOwn(offsets, event.key)) next = current + offsets[event.key];
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    else return;
    event.preventDefault();
    if (buttons[next]) buttons[next].focus({preventScroll: true});
  });
  container.addEventListener('focusin', event => {
    for (const button of buttons) button.tabIndex = button === event.target ? 0 : -1;
  });
}

export function updateFacade(main, doors, model, selected, desktop, deployment) {
  let funded = 0;
  const hasDoorFocus = main.querySelector('#doors').contains(document.activeElement);
  for (const door of doors) {
    const state = model.door(door.day);
    const art = displayArtwork(state.artwork,deployment);
    const button = main.querySelector('#door-' + door.day);
    const fullyOpen = ['funded','delivered','failed'].includes(state.status);
    const fraction = fullyOpen ? 1 : state.status === 'collecting' ? Math.min(1, state.raised / 0.5) : 0;
    if (fullyOpen) funded++;
    button.dataset.status = state.status;
    button.classList.toggle('is-ajar', fraction > 0);
    button.classList.toggle('has-art', Boolean(art?.thumbnail || art?.video));
    button.classList.toggle('is-selected', door.day === selected);
    button.style.setProperty('--closed-share', String(1 - fraction));
    button.setAttribute('aria-pressed', String(door.day === selected));
    button.setAttribute('aria-controls', desktop ? 'door-popup' : 'inline-panel');
    if (desktop) button.setAttribute('aria-haspopup', 'dialog');
    else button.removeAttribute('aria-haspopup');
    if (!hasDoorFocus) button.tabIndex = door.day === selected ? 0 : -1;
    const ribbon = button.querySelector('.refund-ribbon');
    ribbon.hidden = state.status !== 'refundable';
    const refund = state.allRefunded || state.reclaimed ? 'Returned' : 'Refund available';
    if (!ribbon.hidden) ribbon.textContent = refund;
    const reopened = state.status === 'failed' && state.failureReason === 'reopened';
    const description = reopened ? 'Reopened by the owner' : stateNames[state.status];
    const label = 'Door ' + door.day + ', ' + doorLocation(door) + '. ' + description + '.' + (ribbon.hidden ? '' : ' ' + refund + '.');
    button.setAttribute('aria-label', label);
    button.title = label;

    const picture = button.querySelector('.door-art');
    const src = art?.thumbnail;
    picture.hidden = !src;
    if (src && picture.getAttribute('src') !== src) picture.src = src;
    if (!src) picture.removeAttribute('src');
    const words = button.querySelector('.door-words');
    let caption = '';
    if (reopened) caption = 'Reopened';
    if (!src && state.status === 'delivered') caption = art?.video ? 'Film' : 'Delivered';
    words.classList.toggle('frame-caption',Boolean(caption));
    words.textContent = caption || (fraction > 0 && !src ? state.words.join(' ') : '');
  }
  for (const count of main.querySelectorAll('.open-count')) count.textContent = funded + ' of 24 doors funded';
  for (const list of main.querySelectorAll('[data-house-list]')) {
    list.setAttribute('aria-controls', desktop ? 'door-popup' : 'inline-panel');
    if (desktop) list.setAttribute('aria-haspopup', 'dialog');
    else list.removeAttribute('aria-haspopup');
  }
}
