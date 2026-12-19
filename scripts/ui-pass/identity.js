const icons = {
  back:'M19 12H5m7-7-7 7 7 7',
  arrow:'M4 12h16m-7-7 7 7-7 7',
  right:'M8.5 4.5 16 12l-7.5 7.5',
  left:'M15.5 4.5 8 12l7.5 7.5',
  check:'m4 12 5 5L20 6',
  close:'m5 5 14 14M19 5 5 19',
  plus:'M4 12h16M12 4v16',
  minus:'M5 12h14',
  next:'m4 5 7 7-7 7m9-14 7 7-7 7',
  prev:'m20 5-7 7 7 7m-9-14-7 7 7 7',
  compare:'M4 4h16q1 0 1 1v14q0 1-1 1H4q-1 0-1-1V5q0-1 1-1ZM12 4v16',
  expand:'M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6',
  collapse:'M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  tv:'M4 3.5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2v-10q0-2 2-2ZM9 21h6m-3 0v-3.5',
  phone:'M5 5h14q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3ZM5.5 10v4',
  devices:'M6 17H2V4h18v5M5 20h1m5-9h10q1 0 1 1v7q0 1-1 1H11q-1 0-1-1v-7q0-1 1-1Zm2 4v1',
  alert:'M12 3 1.8 20h20.4L12 3Zm0 6v4.5m0 3.3v.1',
  wifi:'M2 8q10-8 20 0M5 12q7-6 14 0m-11 4q4-3 8 0m-4 3.4v.4',
  offline:'M2 2l20 20M2 8q2-1.6 4-2.2m5.1-1.5Q17 4 22 8M5 12q3-2.5 5-2.4m6.8.8L19 12M8 16q3-2.4 6.7-.85M12 20v.2',
  repeat:'M20 6v6h-6M4 18v-6h6M5 8a8 8 0 0 1 14.5.8L20 12M4 12l.7 3.4A8 8 0 0 0 19 16',
  lock:'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2zm1 0V7a5 5 0 0 1 10 0v3m-5 5v1.5',
  sound:'M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6m3-9q6 6 0 12',
  mute:'M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6',
  exit:'M12 4H4v16h8M9 12h13m-5-5 5 5-5 5',
  share:'M8 7l4-4 4 4m-4-4v12M6 10H4v11h16V10h-2',
  mail:'M2 5h20v14H2zm1 1 9 7 9-7',
  info:'M12 2a10 10 0 1 0 .01 0M12 11v5m0-9v.1',
  settings:'M9.6 2h4.8l.5 2.7 2.3 1.4 2.6-.9 2.2 4-2 1.8v2.3l2 1.8-2.3 4-2.6-1-2.1 1.3-.6 2.6H9.6L9 19.4l-2.3-1.3-2.5 1-2.3-4L4 13.3V11L2 9.2l2.2-4 2.6.9 2.3-1.4Z M12 8.6a3.4 3.4 0 1 0 .01 0',
  clock:'M12 5a8.6 8.6 0 1 0 .01 0M9 2h6m-3 0v3m5.9 2.2 2-2M12 9v5l3 1.5',
  globe:'M12 2a10 10 0 1 0 .01 0M2.2 12h19.6M12 2q-9 10 0 20 9-10 0-20',
  shuffle:'M3 6h2q3 0 5 4m4 5q2 3 4 3h3m-3-3 3 3-3 3M3 18h2q4 0 7-6t6-6h3m-3-3 3 3-3 3',
  endless:'M12 12C9 8 8 7 6 7C.6 7 .6 17 6 17C8 17 9 16 12 12S16 7 18 7C23.4 7 23.4 17 18 17C16 17 15 16 12 12Z',
  scan:'M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M7 7h3v3H7zm7 0h3v3h-3zm-7 7h3v3H7zm7 0v3h3',
  crown:'M3 7l5 4 4-7 4 7 5-4-2 10H5zm3 13h12',
  cup:'M6.5 3h11v6q0 6-5.5 6t-5.5-6ZM6 5H2q0 7 5.5 7M18 5h4q0 7-5.5 7M12 15v5m-4 1h8',
  wheel:'M12 2a10 10 0 1 0 .01 0M3 10h5l4 2 4-2h5m-9 2v9m-3-9a3 3 0 1 0 6 0',
  brake:'M12 5a7 7 0 1 0 .01 0M4 5q-6 7 0 14M20 5q6 7 0 14M12 9v3m0 3v.1',
  cube:'M12 2l9 5v10l-9 5-9-5V7zm-9 5 9 5 9-5m-9 5v10',
  signal:'M4 18v-2m5 2v-6m5 6V8m5 10V4',
  route:'M4 5h12a3.5 3.5 0 0 1 0 7H8a3.5 3.5 0 0 0 0 7h12M16 16l4 3-4 3',
  turn:'M2 10V4h6M2 4l5 5M17 15l5 5m0-6v6h-6M8 3h8v8H8z'
};
const fills = {
  play:'M6 4.5q0-1.9 1.7-.9l13 7.5q1.6 1 0 2l-13 7.5q-1.7 1-1.7-.9Z',
  pause:'M5 4h5v16H5zm9 0h5v16h-5z',
  star:'m12 1.4 3.26 6.69 7.4 1.02-5.35 5.17 1.31 7.35-6.62-3.5-6.62 3.5 1.31-7.35-5.35-5.17 7.4-1.02Z',
  bolt:'M14 1 3.8 14.2h7.25L9.7 23l10.5-13h-7.4z',
  flag:'M2 2h2v20H2zM5 3h5v4H5zm5 4h5v4h-5zm5-4h5v4h-5zm0 8h5v4h-5zM5 11h5v4H5z',
  dash:'M4 5h5L4 19H0zm7 0h5l-5 14H6zm7 0h5l-5 14h-5z'
};
function icon(name, cls='') {
  if (!icons[name] && !fills[name]) throw Error('Unknown glyph '+name);
  return `<svg class="ico ico-${name} ${cls}" viewBox="0 0 24 24" fill="${fills[name]?'currentColor':'none'}" stroke="currentColor" stroke-width="${fills[name]?1:2.25}" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icons[name]||fills[name]}"/></svg>`;
}

// A two-line, angled block wordmark with the same letterforms at every size.
const letters = {
  T:[52,'M0 0H52V17H35V64H17V17H0Z'],
  I:[18,'M0 0H18V64H0Z'],
  N:[54,'M0 0H17L37 33V0H54V64H37L17 32V64H0Z'],
  Y:[56,'M0 0H19L28 23 38 0H56L37 39V64H19V39Z'],
  R:[52,'M0 0H31Q51 0 51 18V25Q51 37 40 41L53 64H33L22 44H18V64H0ZM18 15V29H28Q33 29 33 24V20Q33 15 28 15Z'],
  A:[58,'M0 64 18 0H40L58 64H39L37 54H21L19 64ZM24 40H34L29 17Z'],
  C:[51,'M51 23H33V20Q33 15 28 15H23Q18 15 18 21V43Q18 49 23 49H28Q33 49 33 44V41H51V46Q51 64 32 64H19Q0 64 0 45V19Q0 0 19 0H32Q51 0 51 18Z'],
  K:[55,'M0 0H18V24L34 0H54L34 30 55 64H34L22 43 18 48V64H0Z'],
  P:[51,'M0 0H31Q51 0 51 18V27Q51 46 31 46H18V64H0ZM18 15V31H27Q33 31 33 26V20Q33 15 27 15Z'],
  '!':[18,'M0 0H18L16 43H2ZM1 49H17V64H1Z']
};
function word(s,x,y,size,hs=1,space=4) {
  let offset=0;
  const paths=Array.from(s).map(c=>{
    if (c===' ') {offset+=13; return '';}
    const [w,d]=letters[c];
    const path=`<path transform="translate(${offset},0)" d="${d}"/>`;
    offset+=w+space;
    return path;
  }).join('');
  return `<g transform="translate(${x},${y}) scale(${size*hs},${size})">${paths}</g>`;
}
function logo(night, small=false) {
  const shape = night
    ? `<g transform="translate(26 7) skewX(-10)">
      <g fill="#f8fcff">${word('TINY TRACK',10,0,1.04,.98,5)}</g>
      <g fill="#4ef6e1">${word('PARTY!',37,75,1.55,.93,5)}
        <path d="M22 96H-2v10h24zm0 19h-41v10h41zm0 19h-31v10h31zM500 96h26v10h-26zm0 19h36v10h-36zm0 19h22v10h-22z"/></g></g>`
    : `<g transform="translate(43 15) skewX(-11)" stroke-width="2.1" stroke-linejoin="round">
      <g class="logo-ink" fill="#162745" stroke="#162745">${word('TINY TRACK',0,0,1,1.02,4)}</g>
      <g class="logo-red" fill="#f33c29" stroke="#f33c29">${word('PARTY!',0,74,1.78,.902,4)}</g></g>`;
  return `<svg class="mark${small?' compact':''}" viewBox="${night?'-22 0 581 189':'0 0 551 217'}" fill-rule="evenodd" role="img" aria-label="Tiny Track Party!">${shape}</svg>`;
}
module.exports = { icon, logo };
