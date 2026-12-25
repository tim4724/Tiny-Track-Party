// The little of MP4 the studio needs: every H.264 sample of a clip, in decode order, with its frame number, and the decoder's config.
export function demux(buf) {
  const v = new DataView(buf);
  const kids = (from, to) => {
    const out = {};
    for (let p = from; p + 8 <= to;) {
      let size = v.getUint32(p), head = 8;
      const type = String.fromCharCode(v.getUint8(p + 4), v.getUint8(p + 5), v.getUint8(p + 6), v.getUint8(p + 7));
      if (size === 1) { size = Number(v.getBigUint64(p + 8)); head = 16; }
      if (size === 0) size = to - p;
      if (size < head || p + size > to) throw new Error('broken mp4');
      (out[type] ||= []).push([p + head, p + size]);
      p += size;
    }
    return out;
  };
  const moov = kids(0, buf.byteLength).moov?.[0];
  if (!moov) throw new Error('mp4 without moov');
  for (const trak of kids(...moov).trak || []) {
    const mdia = kids(...kids(...trak).mdia[0]);
    const h = mdia.hdlr[0][0];
    if (v.getUint32(h + 8) !== 0x76696465) continue;          // 'vide'
    const stbl = kids(...kids(...mdia.minf[0]).stbl[0]);
    const entry = stbl.stsd[0][0] + 8;
    const codec = String.fromCharCode(...new Uint8Array(buf, entry + 4, 4));
    if (codec !== 'avc1') throw new Error(`clip is ${codec}, not H.264`);
    const avcC = kids(entry + 86, entry + v.getUint32(entry)).avcC[0];
    const description = new Uint8Array(buf, avcC[0], avcC[1] - avcC[0]);
    const hex = (n) => n.toString(16).padStart(2, '0');
    const table = (box) => { const p = box[0]; return { n: v.getUint32(p + 4), p: p + 8 }; };

    const dts = [];
    { const t = table(stbl.stts[0]); let at = 0; for (let i = 0; i < t.n; i++) for (let k = v.getUint32(t.p + i * 8); k; k--) { dts.push(at); at += v.getUint32(t.p + i * 8 + 4); } }
    const pts = [...dts];
    if (stbl.ctts) { const t = table(stbl.ctts[0]); let s = 0; for (let i = 0; i < t.n; i++) for (let k = v.getUint32(t.p + i * 8); k; k--) pts[s++] += v.getInt32(t.p + i * 8 + 4); }
    const sz = stbl.stsz[0][0], fixed = v.getUint32(sz + 4), count = v.getUint32(sz + 8);
    const size = (i) => fixed || v.getUint32(sz + 12 + i * 4);
    const keys = new Set();
    if (stbl.stss) { const t = table(stbl.stss[0]); for (let i = 0; i < t.n; i++) keys.add(v.getUint32(t.p + i * 4) - 1); }
    const co = table((stbl.stco || stbl.co64)[0]);
    const chunk = (i) => stbl.stco ? v.getUint32(co.p + i * 4) : Number(v.getBigUint64(co.p + i * 8));
    const sc = table(stbl.stsc[0]);
    const samples = [];
    for (let c = 0, r = 0; c < co.n; c++) {
      while (r + 1 < sc.n && v.getUint32(sc.p + (r + 1) * 12) - 1 <= c) r++;
      let at = chunk(c);
      for (let k = v.getUint32(sc.p + r * 12 + 4); k && samples.length < count; k--) {
        const i = samples.length;
        samples.push({ at, size: size(i), key: !stbl.stss || keys.has(i), pts: pts[i] });
        at += size(i);
      }
    }
    [...samples].sort((a, b) => a.pts - b.pts).forEach((s, i) => { s.frame = i; });
    return {
      frames: samples.length, samples,
      width: v.getUint16(entry + 32), height: v.getUint16(entry + 34),
      config: { codec: `avc1.${hex(description[1])}${hex(description[2])}${hex(description[3])}`, description }
    };
  }
  throw new Error('mp4 without a picture');
}
