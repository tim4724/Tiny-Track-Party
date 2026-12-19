import { assetUrl } from './shared/assetUrl.js';
import { CAROUSEL_SIZE, SHELF_FRAMES } from './shared/artworkManifest.js';
import { CUPS, TRACK_LIST } from './shared/tracks.js';
import { trackImage, trophyImage } from './shared/pitPass.js';
import { zipStored } from './gallery-zip.js';

const artUrl = (file) => assetUrl(`/assets/artwork/${file}`);
const previewUrl = (id) => `/api/artwork-preview/${id}.jpg`;
const cupByTrack = new Map(TRACK_LIST.flatMap(({ id, name, cup }) => [[id, cup], [name, cup]]));
const brandSources = new Set(SHELF_FRAMES.map(({ source }) => source));
const $ = (id) => document.getElementById(id);
const images = $('artwork-images');
const queue = $('artwork-candidates');
const save = $('save-gallery');
const editor = $('artwork-editor');

let saved = [];
let selected = [];
let published = new Map();
const drafts = new Map();
const candidates = new Set();
let activePreviews = new Map();
let editing = false;
let saving = false;

function element(tag, text) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
}

function status(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}

async function json(url, payload) {
  const response = await fetch(url, payload === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  if (!response.ok) {
    const reason = await response.json().catch(() => ({}));
    throw new Error(reason.error || `Request failed (${response.status}).`);
  }
  return response.json();
}

function useGallery(gallery) {
  published = new Map(gallery.screenshots.map((item) => [item.id, item]));
  saved = gallery.selected;
  selected = [...saved];
}

function button(label, click, ariaLabel) {
  const node = element('button', label);
  node.type = 'button';
  node.className = 'ctrl';
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  node.addEventListener('click', click);
  return node;
}

function changeSelection(next, restoreFocus) {
  selected = next;
  render();
  if (restoreFocus) document.getElementById(restoreFocus)?.focus();
}

function showCandidates(items, previews = new Map()) {
  candidates.clear();
  activePreviews = previews;
  for (const item of items) {
    drafts.set(item.id, item);
    candidates.add(item.id);
  }
}

function shot(item, isCandidate) {
  const { id, title, subtitle } = item;
  const card = element('figure');
  card.className = 'artwork-shot';
  const link = element('a');
  link.href = published.has(id) ? artUrl(`${id}.jpg`) : `/api/artwork-candidate/${id}.jpg`;
  link.target = '_blank';
  link.rel = 'noopener';
  const prepared = isCandidate && activePreviews.get(id);
  const image = prepared || element('img');
  if (!prepared) {
    image.loading = 'lazy';
    image.src = published.has(id) ? link.href : previewUrl(id);
  }
  image.alt = title;
  image.width = CAROUSEL_SIZE.w * CAROUSEL_SIZE.scale;
  image.height = CAROUSEL_SIZE.h * CAROUSEL_SIZE.scale;
  link.append(image);
  const caption = element('figcaption');
  caption.append(element('strong', title), element('small', subtitle));
  if (editing) {
    const actions = element('div');
    actions.className = 'shot-actions';
    const picked = selected.includes(id);
    if (isCandidate) card.classList.toggle('is-picked', picked);
    if (picked && brandSources.has(id)) {
      actions.append(element('small', 'Used in brand assets'));
    } else if (isCandidate) {
      const choose = button(picked ? 'In gallery' : 'Add to gallery', () => {
        const next = picked ? selected.filter((pick) => pick !== id) : [...selected, id];
        changeSelection(next, choose.id);
      }, `${picked ? 'Remove' : 'Add'} ${title} ${picked ? 'from' : 'to'} gallery`);
      choose.id = `choose-${id}`;
      choose.setAttribute('aria-pressed', picked);
      actions.append(choose);
    } else {
      const remove = button('Remove', () => {
        candidates.add(id);
        changeSelection(selected.filter((pick) => pick !== id), `choose-${id}`);
      }, `Remove ${title} from gallery`);
      actions.append(remove);
    }
    caption.append(actions);
  }
  card.append(link, caption);
  return card;
}

function empty(text) {
  const node = element('p', text);
  node.className = 'artwork-empty';
  return node;
}

function item(id) {
  return published.get(id) || drafts.get(id);
}

function renderSelection() {
  const cups = CUPS.map(({ id, name }) => [id, { name: name.replace(/ Cup$/, ''), cards: [] }]);
  const groups = new Map([...cups, ['other', { name: 'Other', cards: [] }]]);
  for (const id of selected) {
    const entry = item(id);
    // Early captures stored the track only in the caption.
    const cup = cupByTrack.get(entry.framing?.track) ?? cupByTrack.get(entry.subtitle?.split(' · ')[0]);
    groups.get(cup ?? 'other').cards.push(shot(entry, false));
  }
  const content = document.createDocumentFragment();
  for (const { name, cards } of groups.values()) {
    if (!cards.length) continue;
    const section = element('section');
    section.className = 'artwork-biome';
    const grid = element('div');
    grid.className = 'artwork-grid';
    grid.append(...cards);
    section.append(element(editing ? 'h4' : 'h3', name), grid);
    content.append(section);
  }
  if (!selected.length) content.append(empty('No screenshots selected.'));
  images.replaceChildren(content);
}

function renderCandidates() {
  queue.replaceChildren(...[...candidates].map((id) => shot(item(id), true)));
  if (!candidates.size) queue.append(empty('The first batch will appear here.'));
}

function render() {
  renderSelection();
  if (editing) renderCandidates();
  save.disabled = saving || JSON.stringify(saved) === JSON.stringify(selected);
}

async function setupEditor() {
  const { candidates: initial, randomCount } = await json('/api/artwork-editor');
  const modes = [
    { id: 'random', button: $('generate-random'), label: `Next ${randomCount} random screenshots`, name: 'random shots' },
    { id: 'gaps', button: $('generate-gaps'), label: 'Find new shots', name: 'new shots' }
  ];
  showCandidates(initial);
  editing = true;
  editor.hidden = false;
  $('selection-actions').hidden = false;
  $('selected-title').hidden = false;
  render();

  let swapping = false;
  function updateCaptureControls() {
    for (const mode of modes) {
      mode.button.textContent = mode.error ? `Retry ${mode.name}` : mode.label;
      mode.button.disabled = swapping || (!mode.ready && !mode.error);
    }
    const failed = modes.find((mode) => mode.error);
    const waiting = modes.filter((mode) => mode.preparing).map((mode) => mode.name);
    const message = failed ? failed.error : waiting.length ? `Preparing ${waiting.join(' and ')}…` : '';
    status('capture-status', message, Boolean(failed));
  }

  async function prepare(mode) {
    mode.preparing = true;
    mode.error = null;
    updateCaptureControls();
    try {
      const { screenshots } = await json('/api/artwork-prepare', { mode: mode.id });
      // Keep the decoded previews themselves for the swap. Each card still
      // links to its full-size capture.
      const previews = await Promise.all(screenshots.map(async ({ id }) => {
        const image = new Image();
        image.src = previewUrl(id);
        await image.decode();
        return [id, image];
      }));
      mode.ready = { screenshots, previews: new Map(previews) };
    } catch (error) {
      mode.error = error.message;
    } finally {
      mode.preparing = false;
      updateCaptureControls();
    }
  }

  for (const mode of modes) {
    mode.button.addEventListener('click', async () => {
      if (!mode.ready) {
        await prepare(mode);
        return;
      }
      const { screenshots, previews } = mode.ready;
      const previous = [...candidates].map(item);
      const previousPreviews = activePreviews;
      mode.ready = null;
      swapping = true;
      updateCaptureControls();
      showCandidates(screenshots, previews);
      renderCandidates();

      try {
        await json('/api/artwork-next', { id: screenshots[0].id, mode: mode.id });
      } catch (error) {
        showCandidates(previous, previousPreviews);
        renderCandidates();
        mode.error = error.message;
      } finally {
        swapping = false;
        updateCaptureControls();
      }
      if (!mode.error) await prepare(mode);
    });
    prepare(mode);
  }

  save.addEventListener('click', async () => {
    const submitted = [...selected];
    saving = true;
    save.disabled = true;
    status('save-status', 'Saving…');
    try {
      const gallery = await json('/api/artwork-save', { selected: submitted, basedOn: saved });
      const pending = selected;
      useGallery(gallery);
      selected = pending;
      status('save-status', `Saved ${saved.length} screenshots.`);
    } catch (error) {
      status('save-status', error.message, true);
    } finally {
      saving = false;
      render();
    }
  });
}

async function loadGameplay() {
  try {
    useGallery(await json(artUrl('gallery.json')));
    render();
  } catch (error) {
    images.replaceChildren(empty(`Could not load artwork. ${error.message}`));
    return;
  } finally {
    images.setAttribute('aria-busy', 'false');
  }
  if (['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
    // A static build served locally still has only the viewing controls.
    await setupEditor().catch(() => {});
  }
}

function renderTracks() {
  const files = [];
  for (const cup of CUPS) {
    const section = element('section');
    section.append(element('h3', cup.name));
    const grid = element('div');
    for (const { id, name } of TRACK_LIST.filter(track => track.cup === cup.id)) {
      const image = trackImage(id);
      image.loading = 'lazy';
      const link = element('a');
      link.href = image.src;
      link.target = '_blank';
      link.rel = 'noopener';
      link.append(image, element('span', name));
      grid.append(link);
      files.push({ name: cup.id + '/' + id + '.webp', url: image.src });
    }
    section.append(grid);
    $('track-cups').append(section);
  }
  const download = $('download-tracks');
  download.addEventListener('click', async () => {
    download.disabled = true;
    status('download-status', 'Preparing artwork…');
    try {
      const entries = await Promise.all(files.map(async ({ name, url }) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error('Could not download ' + name);
        return { name, data: new Uint8Array(await response.arrayBuffer()) };
      }));
      const link = element('a');
      link.href = URL.createObjectURL(zipStored(entries));
      link.download = 'tiny-track-artwork.zip';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      status('download-status', '');
    } catch (error) {
      status('download-status', error.message, true);
    } finally {
      download.disabled = false;
    }
  });
}

function trophyLink(id, name) {
  const link = element('a');
  const image = trophyImage(id);
  link.href = image.src;
  link.target = '_blank';
  link.rel = 'noopener';
  link.setAttribute('aria-label', `Open ${name} trophy SVG`);
  link.append(image);
  return link;
}

function renderTrophies() {
  const dialog = $('trophy-preview');
  const screen = $('trophy-screen');
  const track = $('trophy-track');
  const players = $('trophy-players');
  const place = $('trophy-place');
  const frame = element('iframe');
  function preview() {
    // Drop the previous browsing context so changing tracks doesn't add
    // history entries between artwork tabs.
    frame.remove();
    place.hidden = screen.value !== 'podium';
    const params = new URLSearchParams({ scenario: screen.value, track: track.value, players: players.value });
    if (screen.value === 'countdown') {
      params.set('countdown', '0');
      params.set('hud', '0');
    } else if (screen.value === 'podium') params.set('place', place.value);
    else params.set('picked', 'cup');
    frame.title = screen.selectedOptions[0].textContent;
    frame.src = '/?' + params;
    dialog.append(frame);
  }
  function open(view, id) {
    screen.value = view;
    track.value = id;
    dialog.showModal();
    preview();
  }
  dialog.addEventListener('change', preview);
  dialog.addEventListener('close', () => frame.remove());
  $('trophy-lobby').addEventListener('click', () => open('lobby', track.value));
  for (const cup of CUPS) {
    const group = element('optgroup');
    group.label = cup.name;
    for (const { id, name } of TRACK_LIST.filter(t => t.cup === cup.id)) {
      group.append(new Option(name, id));
    }
    track.append(group);
    const card = element('section');
    const link = trophyLink(cup.id, cup.name);
    card.append(element('h3', cup.name), link,
      button('View podium', () => open('podium', cup.tracks[0]), `View podium for ${cup.name}`),
      button('View finish line', () => open('countdown', cup.tracks[0]), `View finish line for ${cup.name}`));
    $('trophy-cups').append(card);
  }
  $('trophy-shared').prepend(trophyLink('tour', 'World Tour and Random'));
}

// Keep the editor mounted when switching views so unsaved picks survive.
let gameplayLoaded = false;
function showArtwork() {
  const view = ['#tracks', '#trophies', '#podiums'].includes(location.hash) ? location.hash : '#gameplay';
  $('podium-artwork').hidden = view !== '#podiums';
  if (view === '#podiums') {
    import('./gallery-podium.js').catch(error => status('podium-status', error.message, true));
  } else $('podium-detail').close();
  $('track-artwork').hidden = view !== '#tracks';
  $('trophy-artwork').hidden = view !== '#trophies';
  $('gameplay-artwork').hidden = view !== '#gameplay';
  if (view !== '#trophies') $('trophy-preview').close();
  for (const link of document.querySelectorAll('.artwork-nav a')) {
    if (link.hash === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (view === '#tracks' && !$('track-cups').childElementCount) renderTracks();
  if (view === '#trophies' && !$('trophy-cups').childElementCount) renderTrophies();
  if (view === '#gameplay' && !gameplayLoaded) {
    gameplayLoaded = true;
    loadGameplay();
  }
}

window.addEventListener('hashchange', showArtwork);
showArtwork();
