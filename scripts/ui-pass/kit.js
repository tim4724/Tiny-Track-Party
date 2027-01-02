// Local artwork and shared primitives. Player colours are independent of car paint.
const data = window.catalogue;
const {media, colors, cups, cars, random} = data;
const names = data.boards.results.order.map(row=>row.name);
const stars = data.boards.progress.cups.map(c=>c.stars);
const choices = [...cups.map(c => c.name), 'World Tour', random + ' Races', 'Endless Run'];
const esc = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const repeat = (n, fn) => Array.from({length:n}, (_,i)=>fn(i)).join('');
const image = (name,cls='',alt='') => `<img draggable="false" alt="${esc(alt)}" class="${cls}" src="${media[name]}">`;
const toy = (i,art,reverse=false) => {
  const asset = art==='model'||art==='platform' ? 'grid-car'+i+(reverse?'-right':'') :
    art==='drawn' ? 'flat-car'+i+(reverse && i===0 ? 'Reverse' : '') : 'car'+i;
  return `<span class="toy">${image(asset,'',cars[i])}</span>`;
};
const island = (i,art) => image((art==='platform'?'platform':art==='drawn'?'flat-cup':'cup')+i,'island',cups[i].name);

const {icon,logo} = require('./identity');
function markRow(n, total=3) {
  return `<span class="stars" aria-label="${n} of ${total} stars">${repeat(total,i=>icon('star',i<n?'earned':'missing'))}</span>`;
}
function circuit(track) {
  return `<svg class="circuit" viewBox="${track.viewBox}" aria-label="${track.name}" role="img"><path d="${track.d}" fill="none" stroke="currentColor" stroke-width="16" stroke-linejoin="round"/><circle cx="${track.start.x}" cy="${track.start.y}" r="16" fill="var(--red)" stroke="#fff" stroke-width="6"/></svg>`;
}
function btn(click,content,cls='',label='',attrs='') {
  return `<button type="button" class="${cls}" data-do="${click}" ${label?`aria-label="${esc(label)}"`:''} ${attrs}>${content}</button>`;
}
const circle = (click,pic,label,attrs='') => btn(click,icon(pic),'circle',label,attrs);
const action = (click,content,cls='',attrs='') => btn(click,content,'action '+cls,'',attrs);
const anchor = (href,content) => `<a rel="noopener noreferrer" target="_blank" href="${esc(href)}">${content}</a>`;
function legal() {
  const site='https://paperballoon.games/en/';
  return `<nav class="links">${anchor('https://github.com/tim4724/Tiny-Track-Party','Developed by Tim')}${btn('tv-licenses','Licenses')}${anchor(site+'privacy','Privacy')}${anchor(site+'legal-notice','Legal notice')}</nav>`;
}
function confetti(count=35) {
  return `<div class="confetti" aria-hidden="true">${repeat(count,i => `<i style="left:${(i*71)%99}%;top:${(i*47)%97}%;transform:rotate(${i*103}deg)"></i>`)}</div>`;
}
function face(i) {
  const mouth = ['M7 17Q12 10 17 17','M8 16q4-3 8 0','M8 15h8','M7 14q5 6 10 0','M6.5 13q5.5 11 11 0Z'][i];
  return `<svg viewBox="0 0 24 24" class="face" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10.6"/><path d="M8.3 8.6v1m7.4-1v1" stroke-width="2.6"/><path d="${mouth}" fill="${i===4?'currentColor':'none'}"/></svg>`;
}
module.exports = {data,media,cups,cars,colors,names,stars,choices,esc,repeat,image,toy,island,icon,logo,markRow,circuit,btn,circle,action,anchor,legal,confetti,face};
