// A song is DECODED and played from memory, never through an <audio> element.
// macOS puts every playing element on its Now Playing panel, and that panel's
// redraw holds up the whole screen: the lobby's song giving way to the race's
// cost the countdown and the first seconds after GO up to half a second. The
// price is memory: a few minutes of stereo floats per song held.
//
// It does not have to be whole to start. The head of an MP3 decodes to exactly
// the samples the whole file starts with, so the head plays while the rest loads
// and the whole takes over from it unheard.
import { assetUrl } from '../../shared/assetUrl.js';

const HEAD_BYTES = 256 * 1024;   // 16 s or more of every song
// Sources start this far ahead: a time already past when the audio thread gets
// to it starts late, and the takeover would no longer line up.
const LEAD = 0.05;

async function download(file, signal, onHead) {
  const res = await fetch(assetUrl(file), { signal });
  if (!res.ok) throw new Error(file + ': ' + res.status);
  const reader = res.body.getReader();
  const parts = [];
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(parts).arrayBuffer();
    parts.push(value);
    if (size < HEAD_BYTES && size + value.length >= HEAD_BYTES) onHead(new Blob(parts).slice(0, HEAD_BYTES).arrayBuffer());
    size += value.length;
  }
}

export class Song {
  // `file` is the catalogue's canonical site path. The download starts at once;
  // `downloaded` rejects if it fails or the song is stopped first.
  constructor(ctx, file) {
    this.ctx = ctx;
    this.file = file;
    this._loading = new AbortController();
    this._head = new Promise((resolve) => {
      this.downloaded = download(file, this._loading.signal, resolve);
    });
    this.downloaded.catch(() => {});
    this.decoded = null;      // the whole's decode, once asked for; rejects if there will be no more than the head
    this._ready = null;
    this._buffer = null;      // the head, then the whole
    this._whole = false;
    this._src = null;
    this._playing = false;
    this._at = 0;             // where a pause stopped it
    this._startedAt = 0;      // the audio clock at the song's second 0
  }

  // Resolves as soon as there is something to play.
  decode() {
    if (this._ready) return this._ready;
    const head = this._head.then((bytes) => this.ctx.decodeAudioData(bytes))
      .then((buffer) => { this._buffer ??= buffer; });
    const whole = this.decoded = this.downloaded.then((bytes) => this.ctx.decodeAudioData(bytes))
      .then((buffer) => {
        this._buffer = buffer;
        this._whole = true;
        if (this._src) this._takeOver();
      });
    whole.catch(() => {});
    this._ready = Promise.race([head.catch(() => whole), whole]);
    this._ready.catch(() => {});
    return this._ready;
  }

  play(dest, loop) {
    this._dest = dest;
    this._loop = loop;
    this.resume();
  }
  resume() {
    if (this._playing) return;
    this._playing = true;
    this.decode().then(() => {
      if (!this._playing || this._src) return;
      const when = this.ctx.currentTime + LEAD;
      this._startedAt = when - this._at;
      this._start(when);
    }, () => {});
  }
  pause() {
    this._playing = false;
    if (!this._src) return;
    this._src.stop();
    this._src = null;
    this._at = Math.max(0, this.ctx.currentTime - this._startedAt);
    const { duration } = this._buffer;
    this._at = this._whole ? this._at % duration : Math.min(this._at, duration);
  }
  stop() {
    this.pause();
    this._loading.abort();
  }

  _start(when) {
    const src = this._src = this.ctx.createBufferSource();
    src.buffer = this._buffer;
    src.loop = this._loop && this._whole;
    src.connect(this._dest);
    src.start(when, when - this._startedAt);
  }
  _takeOver() {
    const { sampleRate, currentTime } = this.ctx;
    // A head that ran out has been silent since: go on from where it ended.
    const silent = currentTime + LEAD - this._startedAt - this._src.buffer.duration;
    if (silent > 0) this._startedAt += silent;
    const played = Math.ceil((currentTime + LEAD - this._startedAt) * sampleRate) / sampleRate;
    const when = this._startedAt + Math.max(0, played);
    this._src.stop(when);
    this._start(when);
  }
}
