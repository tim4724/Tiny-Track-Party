// The review follows the journey from couch to phone and back. A build checks
// these against both harness galleries, including states with no live race.
const screens = [];
function group(device, chapter, rows) {
  for (const [id, title, note] of rows) {
    const portrait = ['device-choice','rotate','portrait-offer'].includes(id);
    screens.push({key:device+'-'+id, id, device, chapter, title, note, portrait});
  }
}
const tv = (chapter, list) => group('tv', chapter, list);
const phone = (chapter, list) => group('phone', chapter, list);

tv('Start', [
  ['welcome','Title screen','Start a party or watch the game’s trailer.'],
  ['lobby-empty','Scan to join','The first person to scan hosts. Tap the ticket to preview joining.'],
  ['lobby-cup','Beach Cup lobby','Match each driver to a car, a number and a readiness mark.'],
  ['lobby-duo','Snow Cup lobby','Two open seats and the second driver hosting.'],
  ['lobby-tour','World Tour lobby','One race per unlocked cup. The Playroom needs one more star.'],
  ['lobby-random','Random lobby','Four mystery circuits, drawn from the unlocked cups.'],
  ['lobby-loading','Opening a room','Keep the join ticket in place until the code is available.'],
  ['cover','Startup cover','The mark holds the screen while the first frame loads.'],
  ['trailer','Trailer','The existing game trailer plays on demand.'],
]);
phone('Join', [
  ['device-choice','Phone landing','Help someone who opened the big-screen link on a phone.'],
  ['portrait-offer','App offer · portrait','The app and browser paths both stay in reach.'],
  ['rotate','Rotate phone','Show how to hold the phone before asking for a name.'],
  ['app-offer','App offer · landscape','The browser path is always available.'],
  ['name','Join race','Enter a name to preview the first drive.'],
  ['app-nudge','Join in the browser','After choosing the browser, the app moves below the join button.'],
  ['name-connecting','Joining','Lock the name and show that the seat request is in progress.'],
]);
phone('Get ready', [
  ['settings-intro','How to drive','Switch steering modes to see how braking and drifting change.'],
  ['lobby-host','Choose a car','Pick a car, a color and a skin. The ratings come from the game’s car picker.'],
  ['lobby-race','Choose a race','Pick a cup or a random run. Tap the stars to see unlocks.'],
  ['lobby-race-waiting','Host waiting','Name the missing driver next to the disabled start button.'],
  ['guest-pick','Guest choosing','Guests pick their car and signal when they’re ready.'],
  ['lobby-waiting','Guest ready','Ready locks the car. Tap again to change it.'],
  ['lobby-joining','Late join','Choose a car while the current race finishes.'],
  ['stars','Cup stars','Explain the three awards and the next unlock in one place.'],
]);
tv('Race', [
  ['countdown','Starting grid','Each player gets the same start signal. Tap to step through the lights.'],
  ['replay','Race replay · 4 players','Play or scrub the same Riptide race with each HUD.'],
  ['new-riptide','Riptide · 4 players','Four sight lines stay clear, with the player colour carried across from the phone.'],
  ['new-powder','Powder · 2 players','Move the instruments into the empty side margins of the stacked views.'],
  ['new-ribbon','Ribbon · 3 players','Give the spare quadrant to a shared circuit map and the three drivers.'],
  ['new-crag','Crag · 1 player','Use the wider corners for a solo race.'],
  ['new-skyline','Skyline · 4 players','Check contrast against the bright orange track.'],
  ['rocket','Rocket in flight','Keep held items legible beside fast-moving effects.'],
  ['monster','Monster truck','Keep name tags clear of the enlarged car.'],
  ['banana-aim','Looking back','The rear view keeps the same instruments while the driver aims.'],
  ['race-tools','Display controls','Keep sound, fullscreen and pause away from the top-right driver’s position.'],
  ['paused','Pause menu','The frozen race remains visible behind the two actions.'],
  ['reconnect','Reclaim a seat','Only the disconnected player gets a new ticket.'],
  ['reconnect-solo','Reclaim a solo seat','Scale the rejoin code to the entire picture.'],
  ['finished','One driver finished','Let the winner celebrate while the other three keep driving.'],
]);
phone('Drive', [
  ['countdown','Grid · empty item','The countdown lives on the TV. The phone is ready before the start.'],
  ['playing','Tilt steering','Try the pads. The item lights up when available, while the TV shows which one.'],
  ['playing-buttons','Button steering','Press a side to steer. Hold both sides to brake.'],
  ['playing-blocked','Tilt interrupted','Recover motion access without hiding the driving pads.'],
  ['paused','Host pause','Only the host can send everyone back to the lobby.'],
  ['paused-guest','Guest pause','A guest can resume or leave their own seat.'],
]);
tv('Finish', [
  ['results','Race results','Finish times, CPU drivers and the next arrival share one board.'],
  ['tally','Points earned','Show how race times turn into cup points before the standings update.'],
  ['intermission','Cup standings','Highlight the next circuit and keep the points in view.'],
  ['podium','Cup podium','Give the top three a podium and keep all eight finishers on screen.'],
]);
phone('Your finish', [
  ['finished','Across the line','Show the personal time while other cars finish.'],
  ['results','Race results','The phone shows your result. Everyone can read the field on the TV.'],
  ['guest-results','Guest results','The guest sees who can start another game.'],
  ['intermission','Between races','Advance now or leave the cup through a confirmation.'],
  ['guest-intermission','Guest between races','Name the next circuit while waiting for the host.'],
  ['leave-cup','End a cup','Explain what everyone will lose before leaving.'],
  ['cup-podium','Last race','Keep the race finish visible until the TV has revealed the cup.'],
  ['cup-podium-settled','Cup final','The cup result replaces the race time. Tap a face to preview feedback.'],
]);
phone('Options', [
  ['settings','Tilt settings','The host can change sound for the whole room.'],
  ['settings-buttons','Button settings','TV graphics appear only on supported displays.'],
  ['settings-player','Guest settings','The host’s TV choices are visible and locked.'],
  ['settings-unsupported','No tilt sensor','Use button steering on a device without motion input.'],
  ['motion-request','Motion access','Explain what tilt needs before the system prompt.'],
  ['motion-blocked','Motion blocked','Separate the reload step from the fallback instructions.'],
]);
phone('Feedback', [
  ['feedback-form','Rate a cup','Only the fun rating is required. This preview never sends feedback.'],
  ['feedback-typing','Write a comment','Keep the character count and Done in view while typing.'],
  ['feedback-whats-sent','Included stats','Review the sample data before sharing it.'],
  ['feedback-off','Stats excluded','Make the opt-out visible in the summary too.'],
  ['feedback-thanks','Thank you','Preview the acknowledgement without a network request.'],
  ['feedback-sent','After feedback','Keep the cup result in place after rating.'],
  ['feedback-leaving','Leaving early','Skipping takes this player out of the game.'],
]);
phone('Connection', [
  ['conn-retrying','Reconnecting','Show progress while the controller retries.'],
  ['conn-lost','Connection lost','Offer the QR code as a second way to reclaim the seat.'],
  ['conn-screen-gone','Waiting for the TV','The display can still come back.'],
  ['conn-replaced','Seat in use','Explain where control moved.'],
  ['conn-full','Full room','Retry as soon as a seat opens.'],
  ['conn-closed','Room closed','Point to a fresh QR code when a retry cannot work.'],
]);
tv('Support', [
  ['reconnecting','Reconnecting','Report the retry count without interrupting it.'],
  ['disconnected','Disconnected','Give the remote one obvious way to recover.'],
  ['info','TV information','Keep the legal links scannable from the couch.'],
  ['licenses','Credits & licenses','Choose a category to inspect the game’s actual credits.'],
  ['notice','License text','Keep the title and back control visible while scrolling through a notice.'],
]);
tv('More circuits', [
  ['racing','Tidepool · first straight','Check the player tags against a tightly packed field.'],
  ['racing-sidewinder','Sidewinder · 4 players','Test the HUD against dark canyon scenery.'],
  ['race-beach','Tidepool · 4 players','Check legibility against white sand and open sky.'],
  ['race-snow','Glacier · 2 players','Check the side margins against a bright snow scene.'],
  ['race-backyard','Pretzel · 4 players','Check contrast against grass and the blue sky.'],
  ['race-canyon','Crag · sunset','Check the instruments against low light.'],
  ['race-playroom','Skyline · banked turn','The camera tips through the turn while the instruments stay level.'],
]);

const highlights = [
  ['tv-welcome','Title'], ['tv-lobby-cup','Lobby'], ['phone-lobby-host','Cars'],
  ['phone-lobby-race','Cups'], ['phone-settings','Settings'], ['tv-rocket','Items'], ['tv-replay','Replay'], ['phone-playing','Controls'],
  ['tv-podium','Podium'], ['phone-cup-podium-settled','Final']
];
module.exports = {screens, highlights};
