# native/libttp-party/ — room state, framing, session policy

The party layer's **decisions**. The transport itself never crosses into C++ —
sockets and `RTCPeerConnection` stay in `partyplug/`.

## The session policy

`ttp/session.{h,cc}` behind `runtime/ttp_net.h` is the ROOM half of what the
display's net module used to do inline: the retained room snapshot and its players
projection, the URLs a room's identity is spelled into, the seat cap, what a
socket close means in each phase, the SET_CAR/SET_READY guards, the
phase-flip effects and host-promotion ready-clear, the self-heartbeat machine, the
cross-device claim, and post-reload reconciliation against the relay's peer list.

**It holds no room handle and mutates nothing** — every function is pure over
plain data, which is what lets the corpus replay with no room machine at all.

Returns are plain `Value` trees and their key order means nothing: the snapshot's
only caller frames it, and the frame encoder canonicalizes, so the composed order
has never reached a phone. One piece of configured state (the chooser payload) is
set once and stays opaque to the model.

**The chooser goes once per phone, not on every snapshot.** Its static keys
(cars, colors, tracks) are most of the room's bytes and never change while the
display runs, so the HELLO walk answers a phone with a CHOOSER message and the
snapshot carries only `chooserRev`, a digest of those keys. The phone's HELLO says
which revision it holds (none, on a fresh page), so a rename or a reconnect is not
sent it again, and the phone holds back any snapshot naming a revision it lacks,
re-asking with a HELLO (and again on each ping tick while it holds one, so an
ask the display never answered heals). That makes the revision the whole protocol: a display
reload that replaces its own socket (no `peer_joined`, so no re-HELLO) or a
catalogue configured late still reaches every phone. `progress` changes at
runtime and stays on the lobby snapshot.

**Version skew runs one way.** Phones load the controller from the site, the TV
apps ship their engine through the stores, so a phone is routinely newer than
the display it joins: a snapshot with no `chooserRev` is an older display's,
carries the content itself, and is routed at once. The reverse, a phone older
than its display, finds no chooser in the snapshot and draws an empty picker;
the site deploys ahead of any store build, so that only happens to a phone page
left open across a deploy.

**Deliberately did not cross:** the transport and its timers, the QR bitmap (the
URL composition is shared, the bitmap is three platform one-liners), the reconnect
card's DOM, and identity generation (no rules, just entropy). The random
pick's shuffle bag lives behind the room handle in the walk layer now — the
shell seeds it once with page entropy and the select-mode walk draws
internally. The mode pick's RULES crossed into that same walk layer
(`runtime/ttp_net.cc`): they read the configured chooser as their catalogue,
which this layer keeps opaque.

**The sequencing of these rules is C++ too** — the walk entry points in
`runtime/ttp_net.h` drive the live RoomFlow and answer effect lists — but it
lives in the ABI shim, not here: this library stays pure over plain data, which
is what keeps the frozen corpus replayable with no room machine at all.

**A rejoinToken is an integer or it is nothing.** `norm_index` accepts a JSON
number that is finite, integral and non-negative, and refuses every other shape,
so absent and null are the same answer and a client that sends the seat as a
string silently fails to claim. Untrusted phone input is type-checked here, never
coerced. This layer used to reproduce JS `Number(value)` instead, under which a
null read as 0 and every ordinary HELLO was a claim on seat 0; the corpus pins
the current answers.

## Liveness and disconnects

**Only the relay declares a socket gone.** A silent relay member keeps its
seat. After `peer_left`, a compatible controller that is still driving over
WebRTC gets a bounded chance to rejoin the same room on the same page. See
`controller_links.h` and the `DIRECT_*` entries in the protocol manifest.

Each display creates its receiver with `ttp_link_create_for_peer`. Only new
direct controls refresh the grace period's silence deadline. A room has one
timer for all its pending departures. A replacement page, a seat transfer
or a room change revokes the old channel before it can steer the new owner.
The transient page id and relay acknowledgement stay private to the room
handle, outside the roster and its retained snapshot. Older phones omit
`driveId` and take the ordinary immediate drop path.

**`peer_left` is also the only way a phone LEAVES.** The relay cannot tell a
back-out from a lost connection, and the game no longer tries to: there is no
LEAVE message (a user decision). In the lobby the seat is freed; anywhere else
it stays reserved, car and reconnect QR included, until the room is back in the
lobby — a whole cup included.

**A newcomer to a full room takes over a reserved seat** (`takeoverSeat`, a
user decision). Reserved seats count against the four-seat cap, but
Party-Sockets' cap counts LIVE sockets, so a dropped racer frees a socket the
relay will hand to anyone. That newcomer's HELLO takes the oldest reserved seat
— car, cell and cup points, through the same seat move as a `?claim=` — instead
of sitting seatless with no answer. A claim always wins. The original owner
coming back later finds the room full, which the relay tells them itself.

The HELLO walk moves the seat, car, field, points and stored standings
together before roster observers run. Auto-pause can end the race if it
finds a new roster with the old car IDs. The shell performs only the scene
and audio effects nested in `rekey-player`.

That is a decision with a known cost, not an oversight. The display used to run a
3 s silence window budgeted against the phone's 1 Hz ping, and it was given up
because two authorities disagreeing about the room is worse than one authority
being slow: Party-Sockets' cap counts LIVE SOCKETS, so a seat dropped here still
filled a relay slot and the reconnect QR offered for it was answered "Room is
full". What that costs is pinned by `tests/wire-compat.test.js` — the relay's
keepalive pings are answered inside the browser's network stack, so a locked or
backgrounded phone reads as PRESENT for as long as its socket survives. The phone
closing its own link on background (`controller/Net.js` `suspend()`) is what turns
a pocketed phone into a free seat; one killed without that `pagehide` holds its
seat until the relay's idle timeout closes the socket.

The display's self-heartbeat watches its own socket. It uses an in-flight
flag so a throttled background tab cannot misread its own starvation as a
dead link. The shell owns
only the interval and the calls the tick asks for.

**What the viewer sees of our own link is a rule here too** (`link_after_close`,
the `link` corpus op): the connection kit's retry budget stays platform code, but
its counters come into the close walk and out as the `set-link` effect, so every
shell draws the same overlay off the same answer — the kit's "Attempt N of M"
while it retries, then DISCONNECTED with a RECONNECT once the budget is spent,
and no button after a 4000 (rejoining under the same id would evict the other
display right back). The button is `ttp_net_reconnect_json`, which re-arms the
budget before it dials; before it existed the budget was one-shot, and a Wi-Fi
blip that outlasted ~13 s parked the display forever with nothing on screen. A
link that is down also reads as "every participant is gone" to the auto-pause
rule (through `ttp_net_link_down`), so a live race freezes instead of running
blind and thaws on the relay's created/joined — never on the raw socket open.
**Where the overlay stands** is `link_overlay` (`ttp_net_link_overlay`): it
interrupts a party, so the web's welcome board never shows it and an empty lobby
says "Loading…" on its join ticket while the kit retries.

**The abandoned-room policy** rides that same tick: ONE grace deadline, firing
once, on ONE question — **is any racer still connected?** Mid-race, every
participant gone; on the RESULTS board, no participant connected. Either way the
room returns to the lobby after the grace (a user decision). A dropped
racer keeps their seat, car and rejoin QR for that grace, and the lobby frees it.

**A late joiner counts for neither arm**, and does not shorten the wait. They
cannot drive the race or press New game, so a room that waited on "someone is
waiting" froze forever when nobody came, and a podium watched only by a newcomer
was stuck for good with no host. The results arm replaced a wall-clock failsafe
the shells armed off the end of a race, which yanked a party still talking off
its own podium: **a podium any racer is still watching waits for a human**,
however long it sits there.

The participant set is derived from the LIVE RACE through the session seam —
every seat holding a car, plus every dropped seat — so a shell passes a session
handle and **no car id is ever serialized out and handed back.**

What falls outside that set is exactly a connected, car-less seat, and one
definition stands behind the policy, the standings' joining rows and the display's
silent auto-pause.

**Syncing it is load-bearing:** the kit's own countdown snapshot would count a
DROPPED late joiner as waiting and list a ghost as a joining row. That unfiltered
kit semantics is pinned by the frozen corpus — adding a connected filter turns
`roomflow` red. **Fix the SET, never the C++.**

## A room the relay lost

**A live race outlives its room** (`move_to_fresh_room`, a user decision). A relay
restart can refuse a rejoin or explicitly close the room with 4001. Mid-game
the walk keeps the race, the cup and every seat, opens a fresh room and puts up a
new rejoin QR per seat. A lobby has nothing to move: its seats go and its own QR
shows the new code.

**A moved seat waits under an id the relay cannot hand out** (`MOVED_SEAT_BASE`).
Indices start from 1 again in the new room, so a seat left under its old one would
go to whichever phone joined first.

**A phone is known by the seat it held before**, not only by a claim: its HELLO
names its last room and index (`lastSeat`), which is what a join off the launcher's
nearby card or a typed code has to offer. A claim wins over it, and it wins over a
takeover.

Everyone has to notice and scan at once, so the abandoned-race grace starts
`MOVED_ROOM_HOLD_MS` late. And the display drops its shard pin once a redial of it
fails: a machine that is restarting refuses its pin for as long as it is gone,
while any other answers for the room code.

## Room teardown

Close code 4001 is terminal for that room. Phones discard both transports.
During a race the browser points the driver to the display's fresh QR.
An intentional party end returns to the lobby before closing the room.

**On the web, the display tab exiting IS the party ending.** `pagehide` shuts the
room down, including on a reload, which therefore boots into a fresh room. The
sessionStorage rejoin remains as CRASH recovery only: no pagehide means the room
survives and the reloaded display regathers the party.

**On a TV, leaving the screen is not.** Home and an app switch are routinely
accidental and routinely undone, so the TV shells run the background walk
(`ttp_net_on_background_json`, the rule is session.h's `keep_room_on_background`):
a room with a connected seat DETACHES — no `close_room`, room file kept, link set
down so a live race freezes — and the return redials it through the ordinary
connect, whose `joined` resyncs and thaws; a phone that left meanwhile is taken
as its `peer_left` would have been (seat reserved mid-game, freed in the lobby).
The relay's hostless grace is the only clock: nothing on a backgrounded TV can
time anything out, and phones wait on "waiting for the big screen" (which is
also what a joined phone makes of the relay's "Target peer not found" while slot
0 is vacant). An empty room ends as the web's does, because the relay deletes a
memberless room the moment our socket goes. A room that died while we were away
answers the rejoin with an error, and that party ends like a 4001 rather than
moving, since nobody was watching the race: forget, expire every seat, dial
fresh. Ending the party on purpose is the shell's own road (Android's BACK sends
`close_room` before the system takes the press). A process killed while away
regathers its phones into the lobby through the room file; the race lived in
memory and is not persisted.

## protocol.h

Carries the shared manifest, codegen-checked against `public/shared/protocol.js`
by the protocol corpus and its ctest, which also asserts the sim's steer expo
equals the manifest's. `ttp_protocol_manifest_json()` re-exports the whole thing
for shells that can read neither source — see `public/shared/CLAUDE.md` for the
rule itself.
