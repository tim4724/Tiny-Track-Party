// What was chosen, for people and for the next machine.
import { makePlan, songById } from './timeline.js';
const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
export const code = (state) => 'TTP1.' + b64(JSON.stringify(state));
export function readCode(line) {
  const m = /TTP1\.([A-Za-z0-9+/=]+)/.exec(line);
  if (!m) throw new Error('No TTP1 line in there.');
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0))));
}
export function choiceText(data, state) {
  const plan = makePlan(data, state), song = songById(data, state.song), cut = data.cuts.find((c) => c.id === state.cut);
  const lines = [`My trailer: ${plan.seconds.toFixed(1)} s, music "${song?.title || 'none'}"${cut ? `, started from "${cut.name}"` : ''}`];
  const db = (n) => `${n > 0 ? '+' : ''}${n} dB`;
  if (state.mix.music || state.mix.game) lines.push(`Sound: music ${db(state.mix.music)}, game ${db(state.mix.game)}`);
  plan.segs.forEach((s, i) => {
    const slot = data.slots.find((x) => x.id === s.slot), clip = data.clips.find((c) => c.id === s.clip);
    lines.push(`${i + 1}. ${slot.title}: ${clip.name} (${clip.id}, ${clip.by}), ${(s.n / plan.fps).toFixed(1)} s${clip.titles.length && state.noText.includes(slot.id) ? ', text off' : ''}`);
  });
  const out = data.slots.filter((s) => !plan.segs.some((g) => g.slot === s.id));
  if (out.length) lines.push('Left out: ' + out.map((s) => s.title).join(', '));
  for (const s of data.slots) if (state.notes?.[s.id]) lines.push(`Note on "${s.title}": ${state.notes[s.id]}`);
  if (state.note) lines.push('Note on the whole film: ' + state.note);
  return lines.join('\n');
}
