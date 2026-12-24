import { CUPS } from './shared/tracks.js';
import { lobbyMusic } from './display/audio/lobbyMusic.js';

export function cupPreview(audio, stopAll) {
  const controls = document.getElementById('cup-buttons');
  const status = document.getElementById('cup-status');
  let player;
  for (const cup of CUPS) {
    const demo = { ...cup, tracks: [cup.tracks[1]] };
    const button = document.createElement('button');
    button.className = 'ctrl';
    button.textContent = cup.name;
    button.setAttribute('aria-pressed', 'false');
    controls.appendChild(button);
    button.addEventListener('click', () => {
      if (!player) {
        stopAll();
        const { ctx, master } = audio();
        player = lobbyMusic(ctx, master, text => { status.textContent = text; });
      }
      for (const other of controls.children) other.setAttribute('aria-pressed', String(other === button));
      player.select(demo);
    });
  }
  return () => {
    player?.stop();
    player = null;
    for (const button of controls.children) button.setAttribute('aria-pressed', 'false');
    status.textContent = '';
  };
}
