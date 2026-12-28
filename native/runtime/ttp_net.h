/* ttp_net.h — the SESSION-POLICY half of the party C ABI: every room decision
 * the display owns that is not a socket, a timer, a storage key or a canvas.
 * Sibling of ttp_party.h (RoomFlow + relay framing + fastlane), ttp_ui.h (the
 * screens) and ttp_runtime.h (the sim), same conventions (ttp_abi.h), with no
 * exception.
 *
 * WHAT IS BEHIND IT. libttp-party/ttp/session.{h,cc} — the retained room
 * snapshot and its `players` projection, the four URLs a room's identity is
 * spelled into, the seat defaults and the room-full cap, what a dropped socket
 * means in each phase, the SET_CAR / SET_READY guards, the phase-flip effects,
 * the self-heartbeat state machine, the cross-device seat claim and the
 * post-reload reconciliation. Pure functions of plain data, replayed step for
 * step against tests/fixtures/session-corpus.jsonl (recorded off
 * public/display/sessionModel.js while it was live) by partytest/
 * session_check.cc on every leg. This header is only how a SHELL reaches them —
 * and it reaches them AS THE CHOREOGRAPHY WALKS below: one entry point per
 * inbound trigger, sequencing the fine-grained rules against the live room in
 * C++. The one-rule spellings the walks superseded are gone from the ABI; the
 * corpus replays the rules directly in session_check.
 *
 * WHY THIS IS NOT ttp_party.h. ttp_party.h wraps the room MACHINE (RoomFlow
 * handles) and two stateless kits beside it (framing, fastlane). This layer is
 * the POLICY over that machine: what an inbound trigger means, in order.
 *
 * KEY ORDER IS NOT A CONTRACT, and this header used to claim otherwise — the
 * claim being that the retained LOBBY_UPDATE inside ttp_net_lobby_frame is the
 * message every phone parses, so its key order was shipped bytes. The frame
 * encoder canonicalizes, so the model order stopped at framing and never
 * reached a phone. Returned JSON is canonical, like every other ABI's.
 *
 * WHAT STAYS WITH THE SHELL, deliberately: the WebSocket and RTCPeerConnection,
 * sessionStorage, setInterval/setTimeout, the QR module bitmap (decision D3 —
 * the URL composition is shared, the bitmap is three platform one-liners), the
 * reconnect card's DOM, and the slot-0 bearer secret (no rules, just entropy).
 * The random pick's shuffle bag moved BEHIND THE ROOM (2026-07-31): the shell
 * seeds it once with page entropy and the walks own every draw.
 *
 * A rejoinToken IS AN INTEGER OR IT IS NOTHING. The normalizer inside the hello
 * walk takes a finite, integral, non-negative JSON NUMBER and refuses every
 * other shape, so absent and null are the same answer and a client spelling the
 * seat as a string silently claims nothing — see session.h.
 */
#ifndef TTP_NET_H
#define TTP_NET_H

#include "ttp_abi.h"

#ifdef __cplusplus
extern "C" {
#endif

/* ---- the chooser ---------------------------------------------------------- */

/* The display-authoritative content the dumb controller renders from:
 *   {"cars":     [{"id","name","stats":{...}}, ...],
 *    "colors":   ["#rrggbb", ...],                   the livery palette
 *    "tracks":   [{"id","name","cup",...,"svg"}, ...] the reduced schematics —
 *                                                    ttp_ui_chooser_tracks_json
 *    "progress": {...}}                              the couch's stars/locks
 *
 * The first three go to each phone ONCE, as the CHOOSER the HELLO walk answers
 * with (static while the display runs); the snapshot carries only their
 * revision, so a phone holding another one asks again. `progress` changes at
 * runtime and rides the lobby snapshot itself.
 *
 * OPAQUE: this layer never looks inside it, which is what lets the conformance
 * corpus carry a synthetic one. Set once at boot for the same reason
 * ttp_ui_configure is — it is authored data that changes when the game ships,
 * not while it runs, and re-sending ~4 KB of it on every rename would be parse
 * for nothing. Returns 1 when the text parsed. A later call replaces it
 * wholesale (and the next snapshot's revision tells the phones); unset, the
 * keys simply do not appear. */
TTP_ABI int ttp_net_configure(const char* chooserJson);

/* ---- the retained room snapshot ------------------------------------------- */

/* THE ROOM'S ONE OUTBOUND MESSAGE — the retained host snapshot the relay
 * pushes live to every controller and replays right after `joined` — COMPOSED
 * AND FRAMED WITHOUT LEAVING C++. Hand over the two handles and the fields
 * only the game knows; get back the exact set_state frame text to put on the
 * socket.
 *
 *   roomHandle     a ttp_room_create handle — supplies the roster, the effective
 *                  host and the room phase
 *   sessionHandle  a ttp_session_begin handle, or 0 for no live race — supplies
 *                  every seat's inRace, read off the Game itself
 *   fieldsJson     {"paused":bool,"soundOn":bool} — the two LATCHES only the
 *                  game layer knows. Neither the PICK nor the STANDINGS BOARD
 *                  is among them: the frame reads both off the room handle
 *                  (see the stored pick section below and ttp_room.h), so a
 *                  `pick` or `standings` key passed here is dead.
 *                  tests/shell-parity.test.js pins this list across the shells.
 *   ->             {"data":{...the LOBBY_UPDATE...},"type":"set_state"}
 *
 * The snapshot composer + ttp_framing_encode_set_state are the two halves
 * this folds together; they used to reach each other THROUGH THE SHELL: C++
 * serialized the snapshot, JS parsed it, JS re-serialized it, C++ parsed it
 * back, and every shell owed the round trip. The roster went the same way —
 * pulled out of the room as JSON only to be handed straight back. Nothing about
 * a seat is serialized out now; the roster and each seat's inRace are read
 * through ttp_room.h.
 *
 * The frame is canonical, exactly as ttp_framing_encode_set_state's is — the
 * snapshot's model key order never survived framing and never has. */
TTP_ABI const char* ttp_net_lobby_frame(int roomHandle, int sessionHandle,
                                        const char* fieldsJson);

/* ---- URLs ------------------------------------------------------------------ */

/* base + '/' + room, with the INSTANCE in the FRAGMENT so the relay-shard pin
 * never reaches a request log. The room code is not encoded (the relay's
 * alphabet needs no escaping and the phones already parse these bytes). NULL or
 * "" for no instance.
 *
 * `platform` is this shell's Paper Balloon `pbp` value ("web", "tvos", "androidtv");
 * the URL is the only place a display declares which box it is, so every shell
 * passes its own and none invents a value. NULL or "" declares nothing. */
TTP_ABI const char* ttp_net_join_url(const char* base, const char* room, const char* instance,
                                     const char* platform);

/* Where the display's socket dials to rejoin `room` (session.h's dial_url): its
 * shard, or by the code alone for NULL or "" instance. */
TTP_ABI const char* ttp_net_dial_url(const char* relay, const char* room, const char* instance);

/* That URL with ?claim=<peerIndex> spliced in BEFORE the fragment, so the shard
 * pin survives — scanning it lands a fresh device on the room with the token
 * that reclaims this exact seat. */
TTP_ABI const char* ttp_net_claim_url(const char* url, double peerIndex);

/* The controller-URL template to register with the relay on room create; the
 * relay fills {room}/{instance} for anyone holding only the room code (native TV
 * shells via GET /room/:code, controllers in `joined`). Same `platform` the QR
 * carries — the contract requires the two to match.
 * Returns "" for REGISTER NONE — the relay accepts only absolute https
 * templates and rejects the whole create on an invalid one, so a plain-http
 * origin must send no template at all, which is a different thing from sending
 * an empty one. */
TTP_ABI const char* ttp_net_controller_url_template(const char* base, const char* platform);


/* ---- seats ----------------------------------------------------------------- */

/* The display-name cap, applied to a HELLO's `name` — trim, then cut to 16
 * UTF-16 code UNITS. Takes the RAW JSON value, not a string, because this is
 * untrusted peer input and JS stringifies rather than rejecting: a number, a
 * bool and an array all have a defined spelling, and a shell using its own
 * language's "describe" would clamp a different string than the phone sent.
 *
 * `public/shared/names.js` stays the AUTHORED source (both browser pages import
 * it, and the phone half is permanent JS). This is the mirror every native
 * shell reads instead of restating the arithmetic — the same relationship
 * protocol.h has with protocol.js, and `tests/name-cap.test.js` is the one
 * place that can see both. It shipped as a hand-copy in the tvOS shell with a
 * comment predicting that a third shell would type it a third time. */
TTP_ABI const char* ttp_net_clean_name(const char* valueJson);


/* The dropped-seat card payload, {peerIndex,name,colorIndex,url}. The DIFF over
 * this set is the UI model's (ttp_ui_reconnect_diff_json); the SET is here. */
TTP_ABI const char* ttp_net_reconnect_card_json(const char* seatJson, const char* url);

/* ---- controller messages --------------------------------------------------- */

/* The verdict on a GAME message (what a `game-message` effect hands the
 * coordinator): "start-race" | "series-next" | "set-sound" | "set-frame-rate" |
 * "pause" | "resume" | "return-to-lobby" | "control" | "none" — with the
 * authorization inside.
 * START_GAME must come from the host AND every other racer must be ready (the
 * same readiness gate the lobby's Start button shows); SERIES_NEXT, SET_SOUND,
 * SET_FRAME_RATE and RETURN_TO_LOBBY (New game) are host-only — the host as
 * elected NOW, so a racer promoted mid-race holds them; pause/resume are any
 * player's; CONTROL needs a live race. A shell dispatches on the verdict and
 * re-derives none of the gates — the if-chain this replaces existed in two
 * shells with the gates spelled twice.
 *
 * "set-sound" carries the display's MUTE, which is one state with two
 * flippers: this message and whatever switch the platform's own chrome has.
 * A shell that drops the verdict leaves the host phone's Sound row showing a
 * setting it cannot change — see the `soundOn` field on the lobby frame.
 *
 * "set-frame-rate" carries the host's Performance/Quality choice ({half}): perform it
 * with ttp_display_scale_half_rate, persist it, republish. The lobby frame's
 * `frameRate` echoes it, and is composed here off the render-scale controller
 * rather than supplied by the shell — it is absent wherever the display holds
 * the anchor, which is what hides the phone's row there.
 *
 * A shell MAY keep CONTROL on its own short-circuit ahead of this call (the
 * web does): CONTROL is the relay-fallback INPUT path, sensor-rate when the
 * fastlane is down, and adding a crossing there was measured and refuted —
 * the verdict exists for the button-press messages. */
TTP_ABI const char* ttp_net_controller_action(int roomHandle, int sessionHandle,
                                              const char* fromJson, const char* type);

/* ===========================================================================
 * THE CHOREOGRAPHY WALKS — one entry point per inbound trigger.
 * ===========================================================================
 *
 * The fine-grained rules used to be exported one by one, leaving the
 * sequencing to the shell — which is exactly where the first TV shell's launch
 * bugs lived: the same walk hand-written twice, once per platform. These entry
 * points are that walk, once. Each takes the ttp_room_create handle (and the session handle where a
 * step reads race state), performs every ROOM MUTATION internally through the
 * live machine, and answers an ORDERED effect list of platform ops:
 *
 *   {"effects":[{"op":"...", ...}, ...]}
 *
 * A shell walks the array in index order and performs each op against its
 * socket, timers, storage and callbacks. It may not reorder, batch or skip,
 * and an op it cannot perform is a missing capability that must THROW — the
 * same contract as ttp_race.h's lists, stated there at length.
 *
 * EVENTS STILL DRAIN FIRST. Room mutations queue rosterchange/hostchange/
 * playerleave on the handle as ever; a shell drains ttp_room_events_json (and
 * re-fires its listeners) BEFORE performing the effects, which reproduces the
 * old inline order (the announce a mutation used to fire mid-walk lands before
 * the walk's own trailing sends).
 *
 * PER-ROOM NET STATE lives behind the room handle: the room code, the shard
 * instance, the in-room flag and the self-heartbeat's in-flight pair. The
 * shell mirrors code/instance only to compose URLs and dial sockets, and only
 * ever writes its mirror while performing `save-room` / `forget-room`.
 *
 * The effect vocabulary (op -> payload -> what the shell does):
 *   clear-create-timer                       cancel the created/joined watchdog
 *   arm-create-watchdog {delayMs}            (re)arm it; on expiry call
 *                                            ttp_net_create_timeout_json
 *   join-room {room}                         relay join
 *   create-room {maxClients}                 relay create (+ the shell's own
 *                                            controller-URL template)
 *   pin-instance {room,instance|null}        redial there from now on
 *                                            (ttp_net_dial_url; null: by code)
 *   save-room {room,instance|null}           adopt + persist the room identity
 *   forget-room                              drop + unpersist it
 *   room-ready {room,instance|null}          the onRoomReady callback
 *   start-liveness                           arm the 1 Hz liveness interval
 *   reset-reconnect-count                    the connection's attempt counter
 *   connect-fresh {keep?}                    tear down and dial a fresh room.
 *                                            keep: the race moves there with its
 *                                            seats, so leave it standing. Absent,
 *                                            the party is over
 *   fail-attempt                             count a failed connect attempt
 *   reconnect                                force an immediate reconnect
 *   send-to {to,data}                        relay unicast, data verbatim
 *   publish                                  republish the retained snapshot
 *   announce                                 publish + the roster-changed
 *                                            callback (count + host)
 *   close-fastlane {peerIndex}               close that peer's RTC link
 *   check-direct {delayMs}                   replace the room's one-shot
 *                                            ttp_net_check_direct_json timer
 *   show-reconnect {seat}                    raise the seat's reconnect card
 *                                            ({peerIndex,name,colorIndex}; the
 *                                            shell adds the claim URL — D3)
 *   clear-reconnect {peerIndex}              drop that seat's card
 *   rekey-player {oldId,newId,effects}       perform the nested race effects
 *                                            (the seat and car already moved)
 *   player-renamed {peerIndex,name}          the onPlayerRenamed callback
 *   welcome-item {peerIndex}                 relight the rejoiner's held ITEM
 *                                            (emitted only when the live race
 *                                            holds their car — the predicate
 *                                            the shell used to own)
 *   game-message                             hand the triggering message to the
 *                                            game layer (the shell still holds
 *                                            from/data — nothing re-crosses)
 *   race-abandoned                           the onRaceAbandoned callback
 *   track-change {trackId}                   the onTrackChange callback
 *   clear-pick                               drop the stored pick. Same op the
 *                                            race walk's endParty emits; the
 *                                            net walk emits it when
 *                                            lobby_pick_clears (the last
 *                                            controller left the lobby).
 *   render-lobby-pick                        re-read the race card. Follows
 *                                            clear-pick, so the card is gone
 *                                            and the catalogue tour resumes.
 *   set-link {state,attempt,max,button}      the display's OWN link, for the
 *                                            connection overlay: "connected"
 *                                            (no overlay) | "reconnecting"
 *                                            ("Attempt N of M"; attempt 0 is
 *                                            heading-only) | "disconnected"
 *                                            (button => a RECONNECT control
 *                                            that calls ttp_net_reconnect_json).
 *                                            The shell also re-asks the
 *                                            auto-pause rule here: a link that
 *                                            is down freezes a live race
 *                                            (ttp_net_link_down below).
 *   detach-socket                            close every peer's RTC link, stop
 *                                            the timers and close the socket
 *                                            WITHOUT close_room, keeping the
 *                                            room file: the return dials the
 *                                            same room and joins slot 0
 *   shutdown                                 the shell's party-ending teardown
 *                                            (close_room, then the socket)
 *
 * NO clear-standings. The results board is room-retained (ttp_room.h), so the
 * statechange walk drops it with a store and lets its own `publish` carry the
 * change — three shells each holding a mirror to null out is exactly what the
 * retained slot removed. The session PLAN still carries the flag: it is
 * session::StateChangePlan's rule and the frozen session corpus pins it. */

/* The walks' effect vocabulary, as a JSON array of op keys in a stable order —
 * the table above as data. A shell walks it at boot and asserts its performer
 * switch covers every op, so a missing arm is a startup failure instead of a
 * silently dropped step mid-party. abi_check pins every op a walk can emit to
 * this list. */
TTP_ABI const char* ttp_net_effect_ops_json(void);

/* Adopt a room identity restored from the shell's storage, before the first
 * dial — what makes the reopened socket JOIN instead of CREATE. */
TTP_ABI void ttp_net_restore_room(int roomHandle, const char* code, const char* instance);

/* Socket open: join-vs-create plus the created/joined watchdog. */
TTP_ABI const char* ttp_net_on_open_json(int roomHandle);

/* The watchdog expired. fail-attempt unless an answer landed meanwhile. */
TTP_ABI const char* ttp_net_create_timeout_json(int roomHandle);

/* A relay protocol frame: created / joined (the roster reconciled against the
 * relay's peers: a seat it lost while we were away goes as its peer_left would
 * have taken it) / peer_joined / peer_left / error. A join refused while
 * holding a room code ("Room not found", "Room is full") moves a live race into
 * a fresh room with its seats reserved, or ends the party like a closed room:
 * forget it, expire every seat, dial fresh (session.h's move_to_fresh_room).
 * `sessionHandle` is the live race the moved cars are in; 0 between races. */
TTP_ABI const char* ttp_net_on_protocol_json(int roomHandle, int sessionHandle, const char* type,
                                             const char* msgJson, double nowMs);

/* The socket closed. roomClosed is the close-outcome meta's flag (our own
 * close_room echoing back, or the relay tearing the room down): terminal for
 * the ROOM but not the display. An unexpected closure with a live session
 * moves the race to a fresh room. An intentional party end has torn down
 * the race and passes zero. The reconnect BACKOFF is
 * not here: it lives in the connection kit (PartyConnection), which stays
 * platform code by design — which is why the kit's OWN counters come in as
 * arguments: `replaced` is the meta's 4000 flag, `attempt`/`maxAttempts` the
 * close outcome's closeAttempt/closeMax. From those the walk answers what the
 * viewer sees (`set-link`, the rule is session.h's link_after_close). */
TTP_ABI const char* ttp_net_on_close_json(int roomHandle, int roomClosed, int replaced,
                                          double attempt, double maxAttempts, int sessionHandle);

/* A direct driver's grace timer fired. Expire any seat whose direct channel
 * stopped delivering controls, or whose relay retry period ran out. */
TTP_ABI const char* ttp_net_check_direct_json(int roomHandle, double nowMs);

/* A TV shell left the screen (Home, an app switch — tvOS `.background`,
 * Android `onStop`). Whether the room is KEPT is session.h's
 * keep_room_on_background: with a connected seat the answer is detach-socket
 * and the `set-link` a plain close shows (the link-down auto-pause freezes a
 * live race before the first frame back); with none it is `shutdown`, the
 * party ending as it always did. Coming back
 * needs no walk of its own: a kept room is redialled through the ordinary
 * connect, whose open walk joins it and whose joined walk resyncs and thaws —
 * and a room that died meanwhile answers the join with an error, which ends
 * the party below. The web never calls this: pagehide is the party ending. */
TTP_ABI const char* ttp_net_on_background_json(int roomHandle);

/* 1 while the display should hold its screen awake (session.h's
 * keep_screen_awake over this room's roster): Android's FLAG_KEEP_SCREEN_ON,
 * tvOS's isIdleTimerDisabled, the web's Screen Wake Lock. A shell re-asks on
 * every roster movement and changes its platform state only on a change. */
TTP_ABI int ttp_net_keep_awake(int roomHandle);

/* 1 while the connection overlay stands over `screen` ("welcome"|"lobby"|"race"):
 * session.h's link_overlay over this room's link and roster. A shell asks while
 * performing `set-link` and again on every screen change and roster movement. */
TTP_ABI int ttp_net_link_overlay(int roomHandle, const char* screen);

/* The overlay's RECONNECT button. Answers effects only from the gave-up state
 * (`set-link` disconnected WITH a button): reset the kit's attempt counter so
 * the full budget runs again, raise the heading-only reconnecting overlay,
 * dial. Anything else answers nothing — a stray press must not drop a healthy
 * socket. */
TTP_ABI const char* ttp_net_reconnect_json(int roomHandle);

/* A relay message. Routes slot-0 echoes (the heartbeat closes its loop here),
 * lifts a dropped seat back, and walks the peer switch: hello (cross-device claim,
 * seating, rename-vs-first-hello, welcome), leave, set_car, set_ready,
 * select_mode, ping (the PONG is composed here), default -> game-message.
 * `isSignal` is the shell's "the fastlane consumed this as an RTC signal" —
 * the walk then stops after the liveness stamp, exactly where the old shell
 * returned. `sessionHandle` supplies the seat's in-race answer (SET_CAR's
 * lock, the welcome-item predicate) off the live Game; 0 between races.
 * A random mode pick draws from the ROOM'S OWN shuffle bag (seeded once by
 * ttp_net_init_pick) and completes in this walk — no shell owns a draw
 * protocol. The pick itself is STORED STATE behind the room handle
 * (ttp_net_init_pick / ttp_net_pick_json below) — no walk takes it as an
 * argument and no shell mirrors it. */
TTP_ABI const char* ttp_net_on_peer_message_json(int roomHandle, int sessionHandle,
                                                 const char* fromJson, const char* msgJson,
                                                 int isSignal, double nowMs);


/* The game-layer track swap that keeps mode/cup as they are (a cup advancing,
 * a lobby re-draw). Same catalogue-membership and same-pick gates as the mode
 * pick, same store/publish/track-change tail. */
TTP_ABI const char* ttp_net_set_track_json(int roomHandle, const char* trackId);

/* ---- the stored pick -------------------------------------------------------
 * The lobby pick ({mode,cupId,randomRaces,trackId}) lives behind the room
 * handle: the walks above are its only writers, the lobby frame reads it on
 * every publish, and a shell that wants it (the start gate, the cup slot)
 * asks — it keeps no mirror, which is a copy two shells already carried.
 *
 * init_pick is the constructor rule that used to live in DisplayNet: a
 * default track preselects mode "track"; hasBag stamps whether this room has
 * a shuffle bag at all (a bagless test surface refuses random outright), and
 * bagSeed is the shell's page entropy — the ONE random thing a shell still
 * supplies for the pick machinery, handed over once. The bag itself (deck,
 * cursor, the walk-the-whole-catalogue rule) lives behind the room handle
 * and only walks draw from it. clear_pick is End party's fresh-room reset
 * (hasBag and the bag survive — the shell's capability did not change).
 * Fields answer with EXPLICIT nulls, exactly as the mirror spelled them. */
TTP_ABI void ttp_net_init_pick(int roomHandle, const char* defaultTrackIdOrNull, int hasBag,
                               double bagSeed);
TTP_ABI void ttp_net_clear_pick(int roomHandle);
TTP_ABI const char* ttp_net_pick_json(int roomHandle);

/* The 1 Hz liveness tick: the self-heartbeat state machine (in-flight pair
 * internal — it also resets under created/joined, BEFORE the shell's timer
 * guard can matter, so a heartbeat left in flight by a dropped socket cannot
 * survive into the fresh connection), then the active-order re-sync and the
 * abandoned-race deadline, in that order on the one clock reading. It also
 * answers `publish` when the frame-rate offer (ttp_net_lobby_frame) has moved
 * since the last frame, since nothing else in the room moves with it.
 *
 * IT DROPS NO SEAT. Presence is the relay's answer — peer_joined to peer_left
 * — so this tick watches exactly one socket, our own. The detector it used to
 * carry is gone; native/libttp-party/CLAUDE.md has why, and what it cost.
 *
 * THE EDGE A NEW SHELL HITS: the walk always re-syncs the active order off
 * sessionHandle — 0 WIPES the participant set (the sync is the set's
 * definition, not a refinement), so a room with no live race never answers
 * "every participant is gone", which is exactly what the abandoned-race
 * policy wants. */
TTP_ABI const char* ttp_net_liveness_json(int roomHandle, int sessionHandle, double nowMs);

/* Traffic outside the message path (fastlane input): lift a dropped seat back
 * to connected — the SINGLE writer that lifts disconnection;
 * ttp_net_on_peer_message_json runs this same walk internally. It records no
 * clock: nothing expires, so `nowMs` is carried for the shells' convenience
 * and spent by nothing. */
TTP_ABI const char* ttp_net_on_seen_json(int roomHandle, const char* peerIdJson, double nowMs);

/* The drained hostchange event's body, taking the event's own hostPeerIndex:
 * clear the promoted host's ready flag (their footer button is "Start race",
 * so it could never be cleared — and it would keep their car pick locked
 * forever), then announce. */
TTP_ABI const char* ttp_net_host_change_apply_json(int roomHandle, const char* hostPeerIdJson);

/* The drained statechange event's body: free disconnected seats on LOBBY, drop
 * the room's retained standings board, publish. Only the publish is a shell's
 * to perform. `nowMs` is spent by nothing — the race-start re-stamp it fed
 * belonged to the silence sweep that no longer exists. */
TTP_ABI const char* ttp_net_state_change_apply_json(int roomHandle, const char* to,
                                                    double nowMs);

#ifdef __cplusplus
}

/* THE SEAM (C++ only, no ABI): is the display's own link anything but
 * connected? Read by the auto-pause gather (ttp_live_auto_pause_decision): a
 * link that is down means every participant is unreachable, so a live race
 * freezes exactly as it does when every seat has dropped, and thaws on the
 * relay's created/joined. A shell never reads this — it re-asks the auto-pause
 * rule while performing `set-link`. */
bool ttp_net_link_down(int roomHandle);
#endif

#endif /* TTP_NET_H */
