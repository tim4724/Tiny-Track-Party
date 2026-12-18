// Optional, linked vignettes for judging a menu from both ends of a couch.
// The host's picks are local. The filmed Riptide run has its own fixed roster.
const steps = [
  ['phone-name','Join'],['phone-lobby-host','Cars'],['phone-lobby-race','Cups'],
  ['tv-replay','Replay'],['phone-intermission','Standings'],['phone-cup-podium-settled','Podium']
];
const scenes=[
  ['phone-name','phone-name-connecting','phone-app-nudge','phone-app-offer'],
  ['phone-lobby-host','phone-settings-intro','phone-settings','phone-settings-buttons'],
  ['phone-lobby-race','phone-stars'],
  ['tv-replay'],
  ['phone-intermission','phone-leave-cup'],
  ['phone-cup-podium-settled','phone-feedback-form','phone-feedback-typing','phone-feedback-whats-sent','phone-feedback-off','phone-feedback-thanks','phone-feedback-sent']
];
const index=key=>scenes.findIndex(list=>list.includes(key));
const notes=[
  'Use the phone to join the room on the big screen.',
  'Choose a car and watch seat P1 on the big screen.',
  'Pick a cup and check the circuit order on the big screen.',
  'Recorded drive · The phone follows Mia’s steering and item availability.',
  'Mia won this race. Ava still leads on points.',
  'Mia finished second overall. The phone shows her cup total.'
];
function startingPoint(screen) {
  if(index(screen.key)>=0) return screen.key;
  if(screen.id==='lobby-empty') return 'phone-name';
  if(screen.id.startsWith('lobby-')) return 'phone-lobby-race';
  if(screen.id==='podium') return 'phone-cup-podium-settled';
  if(screen.id==='intermission'||screen.id==='tally') return 'phone-intermission';
  if(screen.chapter==='Drive'||screen.chapter==='Race') return 'tv-replay';
  return 'phone-lobby-host';
}
function companion(key,cup) {
  const lobby=cup===5?'tv-lobby-tour':cup>5?'tv-lobby-random':'tv-lobby-cup';
  return ['tv-lobby-empty',lobby,lobby,'phone-playing','tv-intermission','tv-podium'][index(key)];
}
module.exports={steps,notes,index,companion,startingPoint};
