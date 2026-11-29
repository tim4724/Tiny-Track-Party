const stage = document.querySelector('#comet-stage');
const controls = document.querySelector('#model-controls');
const home = document.querySelector('#all-models');
const loading = document.querySelector('#loading-models');
const deadline = performance.now() + 30000;

function select(button) {
  for (const option of controls.querySelectorAll('button')) {
    option.setAttribute('aria-pressed', String(option === button));
  }
}

function mount() {
  const bench = stage.contentWindow?.__comets;
  if (!bench) {
    if (performance.now() < deadline) setTimeout(mount, 60);
    else loading.textContent = 'The Comet showroom could not load.';
    return;
  }
  home.disabled = false;
  home.addEventListener('click', () => {
    bench.home();
    select(home);
  });
  for (const { name, variant } of bench.models) {
    const button = document.createElement('button');
    button.className = 'btn btn--ghost';
    button.textContent = name;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => {
      bench.focus(variant);
      select(button);
    });
    controls.append(button);
  }
  loading.hidden = true;
}

mount();
