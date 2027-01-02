# public/shared/ — the contracts both ends read

Imported by the display AND the controller, and some of it by Node. Modules Node
imports via dynamic `import()` must stay **dependency-free** so they load in both.

**This is where shared code goes, and the reason is structural:**
`public/display/` is what the tvOS and Android shells REPLACE, so nothing the
controller needs may live there. A controller importing from `display/` silently
couples the phone to a directory two other platforms delete.

## protocol.js is the manifest

It holds the relay/STUN URLs and the message vocabulary — game-side config,
injected into the partyplug kit at construction, since the kit reads no game
globals.

It is also **the manifest for every number two layers share**: the car tables, the
tilt→steer contract split across the sim and the phone and the wire gate, the
presence contract split across the phone's ping and the display's canary, and
whatever arrives later. Read the file for the current set; the point is the rule,
not the list.

Two worked examples of why things land here. The phone's ping cadence and the
window the phone judges a missing PONG against are one design, and those two
numbers used to live in two files with a prose comment between them. The display's
own heartbeat message was a bare literal inside its net module, so a TV shell
reimplementing that canary had nothing to copy.

The LIVENESS block also describes how long a direct driver can keep racing
after `peer_left`. A timeout must never drop a seat while the relay still
counts it as a live socket. See `native/libttp-party/CLAUDE.md`.

**Nothing may re-declare a manifest number silently, and a new shared number is
added HERE first.**

`tests/config-drift.test.js` pins the phone and display modules to it, re-runs the
input gate's dead-band derivation, checks the presence windows still describe one
design, and reads the steer expo back out of the shipped wasm.

**The third source, and the only one.** A shell that can read neither file calls
`ttp_protocol_manifest_json()`. A Kotlin/JNI shell can include no C++ header and
import no ES module, so without it every TV shell would hand-copy the car tables
and the tilt numbers — the exact drift this rule exists to stop. The web
deliberately does not call it, protocol.js being the authored source and already
on the page.

`config-drift` deep-equals that export against the WHOLE of protocol.js, which is
**the one assertion in the tree that catches a constant added to protocol.js and
forgotten everywhere else.**

## Transport wiring

Game events flow over the WebSocket relay. Input uses an answering WebRTC
DataChannel and falls back to the relay if that path stalls. Numbered relay
controls get a cumulative receipt on the existing pong. Keep every extension
optional so a new phone still works with a store-installed TV app. Only
displays advertising `rtcGrace` can keep a direct channel through a lost
relay socket.

**The lobby roster is not a fanout.** The display publishes it as the relay's
retained host snapshot, pushed live to controllers and replayed to each (re)joiner
right after they join.

## Words are data too

`locales/` holds every sentence of the web display, the phone and both TV apps, one
table per language, `en.js` the reference. `i18n.js` looks them up in a browser, and
`scripts/shell-strings.mjs` bakes them to `strings.json` for the TVs' `Copy` tables.
No sentence is typed anywhere else: the markup's English is the page's copy of
`en.js`, and `tests/i18n.test.js` holds the two together along with every key,
placeholder and plural form.

- Write each language as its own players would say it: short, warm, informal (du, tu,
  tú, ты), never word for word. A button gets the shortest thing that reads right.
- Names stay English: the game, tracks, cars, skins, AI drivers. Cups are translated,
  by their English name as the key, because the wire and the engine carry that.
- A name inside a sentence is an element of its own, so its key is split around the
  placeholder (`around`). Never glue a sentence together from pieces: word order
  differs.
- Look at every language before shipping a change: `?lang=ru` on any page, or the
  galleries' Language menu. German, French and Russian run longest.
  `/gallery-translations.html` has every string in every language side by side.

`lang.js` picks the language before the first paint, and is a classic script because
a module would be too late. Node has no page and always reads English.

A new language is its table, its import in `i18n.js`, its code in `lang.js` and in
`CFBundleLocalizations` (`shells/tvos/project.yml`), and a pair of store badges.

## Design tokens are DATA as well as CSS

`theme.css`'s `:root` stays the authored source; `scripts/gen-design-tokens.mjs`
bakes it to `design-tokens.json` — typed, aliases resolved — for the TV shells that
need a second implementation of the sticker look.
`tests/design-tokens.test.js` proves the bake faithful via an independent scrape
and enforces two rules the CSS can only state in prose: the button sink must be
less than its drop, and chrome roles must resolve to chrome colours only.

**Pit Pass is the file's `pitPass` key**: the `.pit-pass` scope's tokens, the
colours its rules spell inline (named, each with the selector it was read from),
the livery washes resolved per car colour, and the few numbers a shell shares.
`tokens` stays exactly `:root`. Retyping a selector the generator names fails the
bake loudly: point its `ROLES` table at the new one. A TV screen draws from
`Tokens.pit` and spells no colour itself (`tests/pit-pass-tokens.test.js`).

The theme itself, and which colours are vetoed, is in the root `CLAUDE.md`.

## Attribution is data, and it derives

`credits.js` is every third-party thing that SHIPS, and `/licenses.html` renders
it. Two rules make the page unable to lie. The songs are not listed: they come
out of the live music catalogue, so a change to the picks cannot leave one
uncredited. And a license's OBLIGATION — whether the credit is the license
condition (CC-BY), whether the license text has to ship, or whether nothing is
owed — is looked up from the license id, never typed per entry, so nothing can
claim a lighter duty than it is under. Adding a dependency under a license the
table has not seen fails `tests/credits.test.js` rather than rendering blank.

Where a license needs its text to travel with the build, the entry's `notice`
points at a copy this site SERVES, and that copy is what the license chip links;
a link upstream does not discharge it. So `notice` belongs on exactly the
entries whose license demands one, both ways round — one on a CC0 entry sends a
reader to a file nothing obliged us to ship, and used to make two works under
the same license show different links. The two vendored C libraries' notices are
copies under `public/assets/licenses/`, held byte-equal to `native/vendor/` by
the same test.

**The page rots by the build moving under it, not by anyone editing it**, so
each entry's `covers` names what it accounts for in the tree and the census in
`tests/credits.test.js` reads both directions: a `covers` path that is gone
means the credit outlived the thing it describes, and a third-party surface no
`covers` names means something ships uncredited. Surfaces are discovered from
what the tree already maintains for its own reasons — an asset arrives with its
license file, vendored C sits in `native/vendor/`, vendored browser JS is what
eslint refuses to lint, npm runtime deps ship with the server — never from a
second list that could rot in its own right. Anything baked in from a PINNED
upstream (Filament and the third-party code it compiles in, Emscripten and the
musl inside the wasm) has no path here and is undiscoverable by construction,
so its notices are DERIVED instead: `scripts/gen-upstream-licenses.mjs` reads
them out of the pinned checkouts, the web build runs it, and the same test
diffs the served copies wherever the checkouts exist
(`assets/licenses/SOURCES.md`). What only a TV app embeds is credited by its
`gen-legal.mjs`, and WebRTC's own libraries by `scripts/gen-webrtc-licenses.mjs`.

The page groups by TYPE, and `SECTION_ORDER` is the list of types there are —
so an entry in a section missing from it would be dropped off the page in
silence. Add the section there when you add the entry; the same test catches it.

## The schematic codec

`schematicCodec.js` is the pack/unpack pair, **shared because the PHONE unpacks** —
phones stay on the JS controller on all three TV platforms, so that half is
permanent browser code with no native twin.

The projection half is retired. The bake is native now:
`scripts/gen-track-schematics.js` reads it out of the wasm and reproduces the
committed `trackSchematics.js` BYTE-IDENTICALLY, which is why the historical key
order is respelled on the Node side. The same run writes the engine's copy
(`native/libttp-track/generated/track_maps.h`, packed forms included), which is
what every DISPLAY draws and the phones' chooser carries; `trackSchematics.js`
survives for the phone's no-relay preview, which has no wasm to ask.

## The join QR

`qr.js` encodes the join URL **in the browser** — there is no server endpoint and
no C++ encoder, and why is the QR-encoder item in `docs/native-port/shells.md`'s
"What every shell owes" list. It owns the encoding
policy the other shells reimplement, so its EC level and quiet zone are asserted
structurally rather than left to prose.

`qrcode-generator.js` under it is vendored verbatim, hence lint-ignored: leave
upstream's style alone and keep its MIT notice, which is how that licence ships.

## biomes.js and the track descriptors

`biomes.js` is the browser's whole edge of the native palette; what may be added to
it is in `native/libttp-runtime/CLAUDE.md`.

`tracks.js` / `devTracks.js` are authored DESCRIPTORS and JS by design,
codegen'd into the wasm. Nothing on the display page imports `tracks.js` any more —
the shipped catalogue is read back out of the wasm.
