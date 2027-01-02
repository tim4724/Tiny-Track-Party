// The galleries' navigation: the one list of their pages, in the groups the bar
// shows. A classic script at the top of each page's <body>, so the bar is there
// on the first paint.
(() => {
  const GROUPS = {
    Screens: [
      ['Display', '/gallery.html'],
      ['Phone', '/gallery-controller.html'],
      ['Web vs TVs', '/gallery-shots.html'],
      ['Translations', '/gallery-translations.html']
    ],
    World: [
      // A track's card opens its stage, which has no tab of its own.
      ['Tracks', '/gallery-tracks.html', '/gallery-landmarks.html'],
      ['Pads and puddles', '/gallery-pads.html'],
      ['Cars', '/gallery-cars.html'],
      ['Models', '/gallery-assets.html'],
      ['Strip dust', '/gallery-dust.html']
    ],
    // The first three are views of one page, which keeps its unsaved picks while
    // you switch: each needs its hash, or the link would reload it.
    Artwork: [
      ['Gameplay', '/gallery-artwork.html#gameplay'],
      ['Track artwork', '/gallery-artwork.html#tracks'],
      ['Trophies', '/gallery-artwork.html#trophies'],
      ['Brand assets', '/gallery-brand.html'],
      ['Trailer', '/gallery-trailer.html']
    ],
    Sound: [
      ['Effects', '/gallery-sounds.html'],
      ['Music', '/gallery-music.html']
    ]
  };

  const pages = Object.values(GROUPS).flat();
  const here = () => (pages.find(([, href]) => href === location.pathname + location.hash)
    || pages.find(([, ...hrefs]) => hrefs.some((href) => href.split('#')[0] === location.pathname)))[1];
  const group = Object.keys(GROUPS).find((name) => GROUPS[name].some(([, href]) => href === here()));

  function row(label, links) {
    const nav = document.createElement('nav');
    nav.setAttribute('aria-label', label);
    for (const [text, href] of links) {
      const a = document.createElement('a');
      a.textContent = text;
      a.href = href;
      nav.append(a);
    }
    return nav;
  }

  const bar = document.createElement('div');
  bar.className = 'gallery-nav';
  const groups = row('Gallery', Object.entries(GROUPS).map(([name, links]) => [name, links[0][1]]));
  const tabs = row(group, GROUPS[group]);
  bar.append(groups, tabs);
  document.currentScript.after(bar);

  for (const a of groups.children) if (a.textContent === group) a.setAttribute('aria-current', 'true');
  function mark() {
    const at = here();
    for (const a of tabs.children) {
      if (a.getAttribute('href') === at) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  }
  mark();
  addEventListener('hashchange', mark);
})();
