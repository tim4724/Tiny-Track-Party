// Input stays in the active preview. The confirmation is another local screen.
const {icon,face,esc,btn,circle,action,confetti} = require('./kit');
const questions={
  liked:['What did you like?','A track, a car, a moment…'],
  disliked:['What got in the way?','Please leave out personal details.']
};
const moods=['Not fun','Meh','Okay','Fun','Great fun'];
function faces(rating=0) {
  return `<div class="moods">${moods.map((label,i)=>
    btn((rating===null?'rating:':'answer:rating:')+(i+1),face(i),'',label,`aria-pressed="${Number(rating)===i+1}"`)).join('')}</div>`;
}
function ask(ctx) {
  const thanks=ctx.id==='feedback-sent';
  return `<div class="ask">${thanks?`<span class="sent-mark">${icon('check')}</span><h3>Thanks for the feedback!</h3>`:
    `<h3>How much fun was that?</h3>${faces(null)}`}</div>`;
}
function form(ctx) {
  const s=ctx.state;
  const options=(label,key,values)=>`<div class="questions"><h3>${label}</h3>
    <div>${values.map(v=>btn('answer:'+key+':'+v,v,'','',`aria-pressed="${v===s[key]}"`)).join('')}</div></div>`;
  return `<div class="feedback">
   <h2 class="headline">${s.leaving?'How was Tiny Track Party?':'How was the Beach Cup?'}</h2>
   <div class="responses">
     <section>
      <div class="questions"><h3>Fun</h3>${faces(s.rating)}</div>
      ${options('Controls','controls',['Awkward','Okay','Great'])}
      ${options('Bots','bots',['Too easy','Just right','Too hard'])}
     </section>
     <section class="written">${Object.entries(questions).map(([field,[title,hint]])=>
    btn('write:'+field,`<strong>${title}</strong><span>${esc(s[field].trim()||hint)}</span>`,'response')).join('')}</section>
   </div>
   <div class="feedback-foot">
     ${btn('stats',`<i>${s.stats?icon('check'):''}</i>Include race stats`,'opt-in','',`aria-pressed="${s.stats}"`)}
     ${btn('details','What’s sent?','text-link')}
     ${action('dismiss',s.leaving?'Skip':'Back','ghost')}
     ${action('thanks','Send'+icon('arrow'),'',s.rating?'':'disabled')}
   </div>
  </div>`;
}
function statsPage(ctx) {
  const {stats,car,buttons}=ctx.state;
  const info=[['Steering',buttons?'Buttons':'Tilt'],['Connection','Direct · 10–20 ms'],['Server region','Germany'],
    ['Car',require('./kit').cars[car]],['Four races','2nd, 1st, 4th, 3rd, plus all places and winning times'],['Device','Phone']];
  return `<div class="stat-sheet">
    <div>${circle('form','back','Back to feedback')}<h2 class="headline">Race stats</h2>
      <span class="pill">${stats?'Included':'Excluded'}</span>
    </div>
    <dl>${info.map(([key,val])=>`<div><dt>${key}</dt><dd>${val}</dd></div>`).join('')}</dl>
    <p>${icon('lock')}${stats?'No player names or room code are included.':'Race stats are off. None of these details will be sent.'}</p>
  </div>`;
}
function feedback(ctx) {
  const {id, state:s}=ctx;
  if (id==='feedback-thanks') return `<div class="thanks">${confetti(32)}
    <div class="sent-mark">${icon('check')}</div><h2 class="headline">Thanks!</h2>
    <p>Your feedback helps us improve the game.</p>${action('done','Done')}</div>`;
  if (id==='feedback-whats-sent'||id==='feedback-off') return statsPage(ctx);
  if (id==='feedback-typing') {
    const [label,hint]=questions[s.field];
    return `<div class="editor">
       <div><h2 class="headline">${label}</h2>
       <span class="characters">${s[s.field].length} / 300</span>${action('form','Done'+icon('check'))}</div>
       <textarea data-input="${s.field}" aria-label="${label}" placeholder="${hint}" maxlength="300">${esc(s[s.field])}</textarea>
    </div>`;
  }
  return form(ctx);
}
module.exports={feedback,ask};
