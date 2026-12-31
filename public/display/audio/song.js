// A song is DECODED WHOLE and played from memory, never through an <audio>
// element. macOS puts every playing element on its Now Playing panel, and that
// panel's redraw holds up the whole screen: the lobby's song giving way to the
// race's cost the countdown and the first seconds after GO up to half a second.
// The price is memory: a few minutes of stereo floats per song held.
import { assetUrl } from '../../shared/assetUrl.js';

// `file` is the catalogue's canonical site path.
export async function loadSong(ctx, file, signal) {
  const res = await fetch(assetUrl(file), { signal });
  if (!res.ok) throw new Error(file + ': ' + res.status);
  return ctx.decodeAudioData(await res.arrayBuffer());
}
