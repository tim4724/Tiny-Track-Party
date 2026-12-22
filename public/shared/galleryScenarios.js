// The display gallery's scenario table — the ONE list of screens this game has.
//
// It was a `var` inside `public/gallery-display.js` until the screenshot gallery
// needed the same list from Node. Two hand-maintained copies of "what screens
// exist" is exactly the shape of thing that rots in one of them: the capture
// script would quietly stop shooting a screen the live gallery had grown, and
// the coverage check built on top would still be green. Both surfaces read this
// module — the live gallery loads an entry in its screen's card, the capture
// script photographs it — so there is no second list to pin.
//
// DEPENDENCY-FREE ES MODULE, on the same terms as shared/tracks.js and
// shared/protocol.js — Node imports it directly (scripts/capture-shots.mjs,
// tests/shots-manifest.test.js) and so does the browser, so it may not reach for
// a DOM or a package.
//
// `id` is the screenshot's filename stem and must be unique across the table;
// `key` is the TestHarness scenario the display page actually runs, and several
// entries deliberately share one (the lobby, many ways). An entry without one is
// either a `page` (a standalone web URL rather than a display-page scenario) or
// `tvOnly` (a screen the web deliberately does not have — the TV harnesses
// decide their own gaps by refusing an id, and this flag is the web's refusal).
//
// A CARD IS A SCREEN, NOT AN ENTRY. Both galleries draw one card per
// GALLERY_SCREENS row and put its entries on buttons: `variant` names the
// button, and entries sharing a variant are the same thing photographed at the
// player counts their `params.players` pin. The live card runs at any count. A screen's first entry is what its card opens on.
// `seatless` marks an entry the player count changes nothing about.

export const GALLERY_SCREENS = [
  { id: 'welcome', title: 'Welcome', section: 'Lobby' },
  { id: 'lobby', title: 'Lobby', section: 'Lobby' },
  { id: 'link', title: 'Display connection', section: 'Lobby' },
  { id: 'countdown', title: 'Countdown', section: 'Race' },
  { id: 'race', title: 'Race', section: 'Race' },
  { id: 'paused', title: 'Paused', section: 'Race' },
  { id: 'reconnect', title: 'Player reconnect', section: 'Race' },
  { id: 'finished', title: 'Player finished', section: 'Race' },
  { id: 'store', title: 'Store listing', section: 'Race' },
  { id: 'results', title: 'Results', section: 'Results' },
  { id: 'intermission', title: 'Cup intermission', section: 'Results' },
  { id: 'podium', title: 'Cup podium', section: 'Results' },
  { id: 'cup', title: 'Full cup, welcome to podium', section: 'Results' },
  { id: 'info', title: 'Info boards', section: 'Info' },
  { id: 'type-proof', title: 'Type proof', section: 'Info' }
];

export const GALLERY_SCENARIOS = [
  { id: 'welcome', key: 'welcome', seatless: true, screen: 'welcome', variant: 'Welcome board' },
  // EVERY card that shows a circuit names it (`track`), or each TV shows whatever
  // its previous launch left as the saved pick — a different biome per platform.
  {
    id: 'lobby-cup', key: 'lobby', screen: 'lobby', variant: 'Cup',
    hostVariant: true, animated: true, params: { picked: 'cup', track: 'tidepool' }
  },
  {
    id: 'lobby-tour', key: 'lobby', screen: 'lobby', variant: 'Tour',
    hostVariant: true, animated: true, params: { picked: 'tour', track: 'tidepool' }
  },
  {
    id: 'lobby-random', key: 'lobby', screen: 'lobby', variant: 'Random',
    hostVariant: true, animated: true, params: { picked: 'random', track: 'powder' }
  },
  // The lobby's other states. The TVs match on `id` and are handed only track,
  // players, seed and hold, so a param beyond those is decided per id in each TV
  // harness too. That holds for every card below.
  { id: 'lobby-track', key: 'lobby', screen: 'lobby', variant: 'Track', hostVariant: true, animated: true,
    params: { picked: 'track', track: 'cove' } },
  { id: 'lobby-endless', key: 'lobby', screen: 'lobby', variant: 'Endless', hostVariant: true, animated: true,
    params: { picked: 'endless', track: 'tidepool' } },
  { id: 'lobby-seats', key: 'lobby', screen: 'lobby', variant: 'Every seat state', animated: true,
    params: { players: 4, seats: 'mixed', picked: 'cup', track: 'tidepool' } },
  { id: 'lobby-duo', key: 'lobby', screen: 'lobby', variant: 'Second player hosts', animated: true,
    params: { players: 2, host: 1, picked: 'cup', track: 'powder' } },
  { id: 'lobby-joined', key: 'lobby', screen: 'lobby', variant: 'Nothing picked', hostVariant: true, animated: true,
    params: { players: 4, track: 'tidepool' } },
  { id: 'lobby-empty', key: 'lobby-empty', seatless: true, screen: 'lobby', variant: 'Waiting', animated: true,
    params: { track: 'tidepool' } },
  { id: 'lobby-loading', key: 'lobby-loading', seatless: true, screen: 'lobby', variant: 'Loading' },
  // MOTION IS THE SIM, and `animated` is the entry that declares it: a live
  // scene that would otherwise render forever, so the live gallery's preview
  // becomes a play/pause surface over window.__preview and idles on one held
  // frame until asked, and the capture script lets it run on past the start grid
  // before shooting.
  //
  // AN ENTRY WITHOUT IT IS A STILL, including every screen whose motion is DOM
  // (the welcome slap-in, the countdown banner, the results board's
  // race->standings turn). Those play once on arrival and are then over, and the
  // frame they settle into IS the card — which is also what the reference shots
  // hold and what a reduced-motion visitor sees on the first paint. There is no
  // replay surface: a card that offered one was a button whose only job was to
  // show an entrance a second time.
  // Held at race time 0: the grid, frozen, on every platform. A TV launch races
  // from GO, and its own GO clear one race-second later used to erase the banner
  // on a slow machine; a race that never steps never clears it.
  // `countdown-4p` is the store set's countdown as a gallery shot: the TVs'
  // store pictures are not re-shot with the rest.
  { id: 'countdown-1p', key: 'countdown', screen: 'countdown', variant: '3, 2, 1',
    params: { track: 'tidepool', players: 1, seed: 1 }, hold: { simMs: 0 } },
  { id: 'countdown-2p', key: 'countdown', screen: 'countdown', variant: '3, 2, 1',
    params: { track: 'tidepool', players: 2, seed: 1 }, hold: { simMs: 0 } },
  { id: 'countdown-3p', key: 'countdown', screen: 'countdown', variant: '3, 2, 1',
    params: { track: 'tidepool', players: 3, seed: 1 }, hold: { simMs: 0 } },
  { id: 'countdown-4p', key: 'countdown', screen: 'countdown', variant: '3, 2, 1',
    params: { track: 'powder', players: 4, seed: 1 }, hold: { simMs: 0 } },
  { id: 'countdown-final', key: 'countdown', screen: 'countdown', variant: 'Final race',
    params: { track: 'riptide', players: 4, seed: 1 }, hold: { simMs: 0 } },
  { id: 'countdown-go', key: 'countdown', screen: 'countdown', variant: 'GO',
    params: { track: 'tidepool', players: 4, seed: 1, beat: 'go' }, hold: { simMs: 0 } },
  { id: 'racing', key: 'racing', screen: 'race', variant: 'Race', animated: true,
    params: { track: 'tidepool', seed: 1 }, hold: { simMs: 5000 } },
  // The HUD per split. Ribbon crosses itself, so the map panel of a three-player
  // race has a crossing to draw.
  { id: 'race-1p', key: 'racing', screen: 'race', variant: 'Race', animated: true,
    params: { track: 'tidepool', players: 1, seed: 1 }, hold: { simMs: 21500 } },
  { id: 'race-2p', key: 'racing', screen: 'race', variant: 'Race', animated: true,
    params: { track: 'tidepool', players: 2, seed: 1 }, hold: { simMs: 21500 } },
  { id: 'race-3p', key: 'racing', screen: 'race', variant: 'Race', animated: true,
    params: { track: 'ribbon', players: 3, seed: 1 }, hold: { simMs: 15000 } },
  // Deck-decal check: hairpins force scrub skids and the pads sit on the racing
  // line, so one card shows every road-shader decal (contact shadows, boost
  // aura, rubber) accumulating under driving cars on a bendy road.
  {
    id: 'racing-sidewinder', key: 'racing', screen: 'race', variant: 'Deck decals',
    animated: true, params: { track: 'sidewinder', seed: 1 }, hold: { simMs: 5000 }
  },
  // THE ADAPTIVE SCALE, WATCHABLE — an instrument rather than a screen.
  //
  // Every other card on this page renders at `dpr` 0.5 (gallery-common.js caps
  // the preview so a grid of live scenes does not melt the machine), and a pinned
  // dpr switches the rule OFF. So the gallery already shows you the ladder's
  // bottom rung on every card, and none of them shows the rule doing anything.
  //
  // This one drops the pin: four cells, no `dpr`, so the band's ceiling is the
  // panel's own resolution and the operating point is decided from what the
  // frames actually cost (ttp/render_scale.h). A machine with the headroom to
  // hold four cells at its own resolution stays at native, and that is the
  // honest answer; anything else steps down and settles, with the readout in the
  // corner carrying the numbers it was judged on. Short of a weak television in
  // the room it is the only way to watch the mechanism work.
  //
  // The split IS the load, the scene being drawn once per cell, so four players
  // is where it has the most to do.
  //
  // LIVE ONLY, and not a gap in the capture. A shot is a still; this is a thing
  // that HAPPENS over several seconds, and a photograph of it is indistinguishable
  // from the Race card above at whatever rung the shutter happened to catch.
  {
    id: 'racing-adaptive', key: 'racing', screen: 'race', variant: 'Adaptive scale',
    animated: true, liveOnly: true, params: { players: 4, dpr: null }
  },
  // …AND THE SAME THING PROVOKED, because the card above only demonstrates the
  // mechanism on a machine that cannot hold four cells at its own resolution,
  // and a developer's laptop can. `supersample=3` raises the band's CEILING to
  // three times the layout size — NINE TIMES the fill, past the panel's own
  // resolution and past MAX_BUFFER_H — so the opening frames genuinely cost more
  // than any machine can afford and the rule genuinely rescues them.
  //
  // NOTHING IS FAKED, and that is the whole reason it is built this way. The
  // obvious alternatives — a fabricated GPU cost, a declared panel period the
  // box cannot feed — both demonstrate the rule on invented numbers, and its
  // entire contract is that a shell hands over measurements and does not invent
  // them. Here the pixels are real, so the cost, the missed frames and the
  // resize all are too.
  //
  // WHERE IT SETTLES IS THE ANSWER TO A REAL QUESTION: the rung this machine
  // holds four cells at. Watch it in the console — `[stage] scale …` is printed
  // on every move — or in the readout's buffer size.
  {
    id: 'racing-downscale', key: 'racing', screen: 'race', variant: 'Forced downscale',
    animated: true, liveOnly: true,
    params: { players: 4, dpr: null, supersample: 3 }
  },
  // THE STORE LISTING. `store: n` puts a card at position n of the App Store and
  // Play screenshot set: its shots are captured as STORE_SHOT (JPEG, the size
  // both stores take) instead of the gallery's WebP, and the screens gallery
  // zips them per platform. So the listing IS these gallery cards, and there is
  // no second set of store pictures to fall out of step with them.
  //
  // One race per cup, because five cups are five looks and a listing that shows
  // one of them sells a smaller game; the seat counts vary for the same reason.
  //
  // `hold` — WHICH RACE MOMENT the card is, frozen by the engine itself
  // (native/libttp-runtime/ttp/shot_hold.h, armed through ttp_shot_hold). A wall-
  // clock settle landed each platform at a different race time, and the chase
  // camera's distance depends on speed, so the same card came back with a
  // different camera per platform. Every capture passes the hold through
  // unchanged and shoots once the engine reports it held.
  //
  // Early moments are the start grid in grid order; the field strings out from
  // about fifteen seconds in.
  //
  // `seed` pins the race's item/wander seed on every platform (the TV launches
  // are otherwise random), and a held race steps in fixed increments, so a card
  // is the SAME race everywhere, not merely the same moment of one.
  { id: 'race-beach', key: 'racing', screen: 'store', variant: 'Beach', animated: true, store: 1,
    params: { track: 'tidepool', players: 4, seed: 1 }, hold: { simMs: 21500 } },
  { id: 'race-snow', key: 'racing', screen: 'store', variant: 'Snow', animated: true, store: 2,
    params: { track: 'glacier', players: 2, seed: 1 }, hold: { simMs: 29750 } },
  { id: 'race-backyard', key: 'racing', screen: 'store', variant: 'Backyard', animated: true, store: 3,
    params: { track: 'pretzel', players: 4, seed: 1 }, hold: { simMs: 63500 } },
  { id: 'race-canyon', key: 'racing', screen: 'store', variant: 'Canyon', animated: true, store: 4,
    params: { track: 'crag', players: 1, seed: 1 }, hold: { simMs: 48000 } },
  { id: 'race-playroom', key: 'racing', screen: 'store', variant: 'Playroom', animated: true, store: 5,
    params: { track: 'skyline', players: 4, seed: 1 }, hold: { simMs: 17750 } },
  // The item cards STAGE their item (ttp/shot_hold.h): `trailMs` before the
  // stop the engine hands a player `item` and uses it, trying again each step
  // until a player fits, so a sim change moves the picture around the item but
  // does not take the item out of it. The rocket flies
  // a few steps from a player with a car far enough ahead to fly at; the truck
  // grows on a player another player's cell can see. The burst of a hit fades
  // while the hold settles, so a strike is shot in flight.
  { id: 'rocket', key: 'racing', screen: 'store', variant: 'Rocket strike', animated: true, store: 6,
    params: { track: 'tangle', players: 4, seed: 1 },
    hold: { simMs: 35850, trailMs: 60, item: 'rocket' } },
  { id: 'countdown', key: 'countdown', screen: 'store', variant: 'Countdown', store: 7,
    params: { track: 'powder', seed: 1 }, hold: { simMs: 0 } },
  { id: 'monster', key: 'racing', screen: 'store', variant: 'Monster truck', animated: true, store: 8,
    params: { track: 'driftwood', players: 4, seed: 1 },
    hold: { simMs: 12000, trailMs: 1500, item: 'monster' } },
  // The same two moments as gallery shots, for the item slots (as `countdown-4p`).
  { id: 'hud-rocket', key: 'racing', screen: 'race', variant: 'Rocket slots', animated: true,
    params: { track: 'tangle', players: 4, seed: 1 },
    hold: { simMs: 35850, trailMs: 60, item: 'rocket' } },
  { id: 'hud-monster', key: 'racing', screen: 'race', variant: 'Monster truck slots', animated: true,
    params: { track: 'driftwood', players: 4, seed: 1 },
    hold: { simMs: 12000, trailMs: 1500, item: 'monster' } },
  // No bot holds the ITEM button, so the held banana is STAGED (ttp/shot_hold.h),
  // twice over. The live card runs the banana showcase: every few seconds the
  // player with the nearest car behind holds one, then drops it. A capture takes
  // `trailMs` instead: that long before the stop, the same player takes one with
  // the button down. The moment is late in the race because it is the one where
  // a car holds station about a length behind that player, which puts the
  // follower in the aim view rather than under its bottom edge. The lead is long
  // enough for the view to finish moving even in a software-rendered capture.
  { id: 'banana-aim', key: 'racing', screen: 'race', variant: 'Banana aim', animated: true,
    params: { track: 'tidepool', players: 2, seed: 1, showcase: 'banana' },
    hold: { simMs: 89000, trailMs: 3000 } },
  // The scripted-beat cards (pause, a dropped seat, a finisher) hold too, and the
  // beat runs AFTER the hold: a wall-clock delay put a slow TV's beat at the start
  // line with GO still up. The moments sit just under the web preview's own spin
  // (90 or 160 steps of 33 ms), so its fixed steps reach them.
  { id: 'paused', key: 'paused', screen: 'paused', variant: 'Paused', params: { track: 'tidepool', seed: 1 },
    hold: { simMs: 2900 } },
  { id: 'paused-1p', key: 'paused', screen: 'paused', variant: 'Paused',
    params: { track: 'tidepool', players: 1, seed: 1 }, hold: { simMs: 2900 } },
  { id: 'paused-3p', key: 'paused', screen: 'paused', variant: 'Paused',
    params: { track: 'tidepool', players: 3, seed: 1 }, hold: { simMs: 2900 } },
  // THE DISPLAY'S OWN LINK, over the empty lobby: the two states of the
  // connection overlay (the `set-link` effect). `reconnecting` is the kit's
  // counter mid-backoff; `disconnected` is the spent budget with the one
  // focusable control on the glass, which is the card that shows each
  // platform's focus ring.
  { id: 'reconnecting', key: 'reconnecting', seatless: true, screen: 'link', variant: 'Reconnecting', params: { track: 'tidepool' } },
  { id: 'disconnected', key: 'disconnected', seatless: true, screen: 'link', variant: 'Disconnected', params: { track: 'tidepool' } },
  // The reconnect QR is sized off the cell and capped for solo play. Two entries,
  // because a capture shoots every entry at four players unless the table pins
  // a count — the solo case is the other arm of the rule, and a column that
  // photographs only the split arm never shows it.
  { id: 'reconnect', key: 'reconnect', screen: 'reconnect', variant: 'Reconnect', params: { track: 'tidepool', seed: 1 },
    hold: { simMs: 2900 } },
  { id: 'reconnect-solo', key: 'reconnect', screen: 'reconnect', variant: 'Reconnect',
    params: { players: 1, track: 'tidepool', seed: 1 }, hold: { simMs: 2900 } },
  { id: 'reconnect-2p', key: 'reconnect', screen: 'reconnect', variant: 'Reconnect',
    params: { players: 2, track: 'tidepool', seed: 1 }, hold: { simMs: 2900 } },
  { id: 'reconnect-3p', key: 'reconnect', screen: 'reconnect', variant: 'Reconnect',
    params: { players: 3, track: 'tidepool', seed: 1 }, hold: { simMs: 2900 } },
  { id: 'finished', key: 'finished', screen: 'finished', variant: 'Finished', params: { track: 'tidepool', seed: 1 },
    hold: { simMs: 5200 } },
  { id: 'finished-1p', key: 'finished', screen: 'finished', variant: 'Finished',
    params: { track: 'tidepool', players: 1, seed: 1 }, hold: { simMs: 5200 } },
  { id: 'finished-3p', key: 'finished', screen: 'finished', variant: 'Finished',
    params: { track: 'tidepool', players: 3, seed: 1 }, hold: { simMs: 5200 } },
  // `settleMs` — WHICH MOMENT of a still card is the card. A capture waits this
  // long after the screen stands up before it shoots, and the three board cards
  // are the only ones that want a later one: a cup board is TWO PHASES, and its
  // second (the re-sort, the points counting up, the champion crowned) is the
  // thing the card is named after. Shot on arrival they photograph phase 1 — a
  // "Cup podium" card that has not yet crowned anybody. Per entry, not a rule
  // about stills, because the countdown wants the opposite: its banner settles
  // on the first frame and never turns.
  //
  // Allow for the opening race result and row entrances. Only intermissions
  // also tally points before the final frame. The podium keeps its confetti.
  { id: 'results', key: 'results', screen: 'results', variant: 'Results', settleMs: 1200, params: { track: 'tidepool', seed: 1 } },
  { id: 'intermission', key: 'intermission', screen: 'intermission', variant: 'Standings', settleMs: 5200,
    params: { track: 'tidepool', seed: 1 } },
  // LIVE ONLY: a SEQUENCE (finish, the board, the next launch), and any one frame
  // of it is a picture of whichever beat the shutter caught.
  { id: 'chain', key: 'chain', screen: 'cup', variant: 'Full cup', animated: true, liveOnly: true },
  { id: 'podium', key: 'podium', screen: 'podium', variant: 'Podium', settleMs: 5200, params: { track: 'tidepool', seed: 1 } },
  // A board carried by the CPU fill, and the race times a cup board opens on.
  { id: 'results-1p', key: 'results', screen: 'results', variant: 'Results', settleMs: 1200,
    params: { track: 'tidepool', players: 1, seed: 1 } },
  { id: 'intermission-1p', key: 'intermission', screen: 'intermission', variant: 'Standings', settleMs: 5200,
    params: { track: 'tidepool', players: 1, seed: 1 } },
  { id: 'podium-1p', key: 'podium', screen: 'podium', variant: 'Podium', settleMs: 5200,
    params: { track: 'tidepool', players: 1, seed: 1 } },
  { id: 'intermission-times', key: 'intermission', screen: 'intermission', variant: 'Race times', settleMs: 900,
    params: { track: 'tidepool', players: 4, seed: 1, phase: 'times' } },
  { id: 'final-times', key: 'podium', screen: 'podium', variant: 'Race times', settleMs: 900,
    params: { track: 'tidepool', players: 4, seed: 1, phase: 'times' } },
  // The states a race that went well never shows. `board` is the engine's own
  // fabrication kind (ttp/preview.h), and each card is named after its kind.
  { id: 'results-dnf', key: 'results', screen: 'results', variant: 'Two did not finish', settleMs: 1200,
    params: { track: 'tidepool', players: 4, seed: 1, board: 'results-dnf' } },
  { id: 'intermission-joiner', key: 'intermission', screen: 'intermission', variant: 'Late joiner', settleMs: 5200,
    params: { track: 'tidepool', players: 4, seed: 1, board: 'intermission-joiner' } },
  { id: 'intermission-endless', key: 'intermission', screen: 'intermission', variant: 'Endless', settleMs: 5200,
    params: { track: 'tidepool', players: 4, seed: 1, board: 'intermission-endless' } },
  { id: 'podium-crowded', key: 'podium', screen: 'podium', variant: 'Crowded', settleMs: 5200,
    params: { track: 'tidepool', players: 4, seed: 1, board: 'podium-crowded' } },
  { id: 'boot-cover', key: 'cover', seatless: true, screen: 'welcome', variant: 'Boot cover' },
  // THE INFO BRANCH: the two boards behind the lobby's ⓘ on both TVs. Neither
  // is a screen the WEB DISPLAY has. Its legal links sit in the welcome board's
  // footer, which the `welcome` card already carries, so `info` is `tvOnly`:
  // no web shot, and the web pane shows the gap — the same honest record the
  // TV panes give `welcome`. Its licenses are a PAGE of their own rather than
  // a board, so `licenses` names the URL the web camera opens instead of a
  // harness key. Neither runs the sim, and neither is a card on the LIVE
  // gallery, which mounts the display page and nothing else.
  { id: 'info', screen: 'info', variant: 'Info board', tvOnly: true },
  { id: 'licenses', screen: 'info', variant: 'Licenses', page: '/licenses.html' },
  { id: 'license-text', screen: 'info', variant: 'License text', tvOnly: true },
  // Not a screen: the type every screen is set in, to hold a TV's text metrics
  // against the browser's.
  { id: 'type-proof', screen: 'type-proof', variant: 'Type proof', page: '/gallery-type-proof.html' }
];

// THE PHONE'S SCREENS, on the same terms: `key` is the controller TestHarness's
// scenario, or the display's for `onDisplay` (the device chooser lives on that
// page but only ever renders phone-sized).
export const PHONE_SCREENS = [
  { id: 'landing', title: 'Opened on a phone', section: 'Join' },
  { id: 'name', title: 'Name', section: 'Join' },
  { id: 'conn', title: 'Connection problems', section: 'Join' },
  { id: 'lobby', title: 'Lobby', section: 'Lobby' },
  { id: 'stars', title: 'Cup stars', section: 'Lobby' },
  { id: 'settings', title: 'Settings', section: 'Lobby' },
  { id: 'driving', title: 'Driving', section: 'Race' },
  { id: 'paused', title: 'Paused', section: 'Race' },
  { id: 'results', title: 'Results', section: 'Race' },
  { id: 'feedback', title: 'Feedback', section: 'Race' }
];

export const PHONE_SCENARIOS = [
  { key: 'device-choice', screen: 'landing', variant: 'Device chooser', onDisplay: true },
  { key: 'app-offer', screen: 'landing', variant: 'App offer' },
  { key: 'name', screen: 'name', variant: 'Name input' },
  { key: 'app-nudge', screen: 'name', variant: 'App nudge' },
  { key: 'name-connecting', screen: 'name', variant: 'Connecting' },
  { key: 'lobby-host', screen: 'lobby', variant: 'Host: car' },
  { key: 'lobby-race', screen: 'lobby', variant: 'Host: race' },
  { key: 'lobby-race-waiting', screen: 'lobby', variant: 'Host: waiting to start' },
  { key: 'lobby-waiting', screen: 'lobby', variant: 'Guest' },
  { key: 'lobby-joining', screen: 'lobby', variant: 'Late joiner' },
  { key: 'stars', screen: 'stars', variant: 'Cup stars' },
  { key: 'settings', screen: 'settings', variant: 'Tilt' },
  { key: 'settings-buttons', screen: 'settings', variant: 'Buttons' },
  { key: 'settings-player', screen: 'settings', variant: 'Not host' },
  { key: 'settings-intro', screen: 'settings', variant: 'First run' },
  { key: 'motion-blocked', screen: 'settings', variant: 'Motion blocked' },
  { key: 'playing', screen: 'driving', variant: 'Tilt' },
  { key: 'playing-buttons', screen: 'driving', variant: 'Buttons' },
  { key: 'countdown', screen: 'driving', variant: 'Countdown' },
  { key: 'finished', screen: 'driving', variant: 'Finished' },
  { key: 'paused', screen: 'paused', variant: 'Host' },
  { key: 'paused-guest', screen: 'paused', variant: 'Guest' },
  { key: 'results', screen: 'results', variant: 'Single race' },
  { key: 'intermission', screen: 'results', variant: 'Cup intermission' },
  { key: 'leave-cup', screen: 'results', variant: 'End cup?' },
  { key: 'cup-podium', screen: 'results', variant: 'Cup last race' },
  { key: 'cup-podium-settled', screen: 'results', variant: 'Cup final' },
  { key: 'feedback-sent', screen: 'results', variant: 'Cup final, feedback sent' },
  { key: 'feedback-form', screen: 'feedback', variant: 'Form' },
  { key: 'feedback-typing', screen: 'feedback', variant: 'Typing' },
  { key: 'feedback-whats-sent', screen: 'feedback', variant: 'What\'s sent' },
  { key: 'feedback-leaving', screen: 'feedback', variant: 'Leaving mid-cup' },
  { key: 'feedback-thanks', screen: 'feedback', variant: 'Sent when leaving' },
  { key: 'conn-lost', screen: 'conn', variant: 'Connection lost' },
  { key: 'conn-screen-gone', screen: 'conn', variant: 'Big screen gone' },
  { key: 'conn-replaced', screen: 'conn', variant: 'Seat replaced' }
];

/** The cards: each screen with its entries grouped by variant, both in table
 *  order. A screen none of `scenarios` belongs to is left out. */
export function screenCards(screens, scenarios) {
  return screens.map((screen) => {
    const variants = new Map();
    for (const s of scenarios) {
      if (s.screen !== screen.id) continue;
      if (!variants.has(s.variant)) variants.set(s.variant, { label: s.variant, entries: [] });
      variants.get(s.variant).entries.push(s);
    }
    return { ...screen, variants: [...variants.values()] };
  }).filter((card) => card.variants.length);
}

/** A variant's entry at a player count: the one pinned to it, else the one that
 *  pins none, else the first. */
export function entryAt(variant, players) {
  return variant.entries.find((s) => s.params?.players === players)
    || variant.entries.find((s) => !s.params?.players)
    || variant.entries[0];
}

// The scenarios a CAMERA sees, which is every screen minus the instruments.
//
// Derived rather than hand-listed, and read by all three capture scripts, the
// screens gallery and the coverage gate — so `liveOnly` is one flag in one place
// instead of an exclusion each of them remembers separately. The live gallery
// (`gallery-display.js`) deliberately reads the FULL table: an instrument is
// still a card you can look at.
export const CAPTURED_SCENARIOS = GALLERY_SCENARIOS.filter((s) => !s.liveOnly);

// The platforms a shot can come from. `web` is the reference the others are read
// against, which is why it is first and why the manifest test requires it — every
// other column is allowed to be partial, because a screen a platform deliberately
// does not have (the welcome board on a TV) is a gap the gallery should SHOW.
//
// ONE COLUMN PER TV, whichever machine took the shot. A scenario keeps its most
// recent capture, from the physical box or the simulator/emulator alike, and each
// manifest row names the device and its `deviceKind` so the gallery can say which.
// Two columns per TV used to mean two photographs of every screen to keep fresh,
// and in practice one of them was always older than the other.
export const SHOT_PLATFORMS = ['web', 'tvos', 'androidtv'];

// What a `store` card is captured as: the one size and format both the App Store
// (tvOS) and Play (Android TV) accept, neither of which takes WebP.
export const STORE_SHOT = { w: 1920, h: 1080, ext: 'jpg' };

// The listing, in store order.
export const STORE_SCENARIOS = CAPTURED_SCENARIOS
  .filter((s) => s.store)
  .sort((a, b) => a.store - b.store);

// The display page's query string for a scenario — the CAPTURE script's URL
// builder. The live gallery builds its iframe URLs itself (displayURL
// in gallery-common.js, which layers preview-only dpr/host handling on top), so
// this is kept param-compatible with its `qs` rather than shared by it.
export function scenarioQuery(scenario, { players = 4, host = 0, viewAs = 0 } = {}) {
  const q = new URLSearchParams({ scenario: scenario.key, players: String(players) });
  if (scenario.hostVariant) q.set('host', String(host));
  if (viewAs) q.set('viewAs', String(viewAs));
  // SKIPPED WHEN ABSENT, exactly as gallery-common.js's `qs` does it. A param of
  // null means "leave it off" — the live-only scale card uses `dpr: null` for that — and
  // `String(null)` would put a literal `?dpr=null` on a capture URL instead.
  // Harmless only by accident today (that card is liveOnly, so it never
  // reaches here, and `parseFloat('null')` happens to be NaN), which is the kind of
  // correctness that stops holding the moment a card loses its flag.
  for (const [k, v] of Object.entries(scenario.params || {})) {
    if (v === null || v === undefined || v === '') continue;
    q.set(k, String(v));
  }
  if (scenario.hold) q.set('hold', JSON.stringify(scenario.hold));
  return q.toString();
}
