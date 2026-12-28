// The mutations the two wire-suite gate-the-gate harnesses apply — DATA, so a
// test can read them without running a build.
//
// scripts/wire-mutate.mjs patches C++ and rebuilds the wasm (minutes, needs
// emsdk); scripts/wire-mutate-js.mjs patches the JS producers (seconds). Both are
// run on demand, never on a PR, which is exactly how four of these quietly went
// dead: `_publishLobby` composed the LOBBY_UPDATE snapshot in JS until the room
// policy moved to C++, and after that the four `display/*` anchors matched
// nothing. The harness reported ANCHOR MISSING — to nobody, because nobody ran
// it. tests/wire-mutation-anchors.test.js now reads THIS file on every `npm test`
// and fails when an anchor or an expected test title stops existing.
//
// Each entry:
//   name    stable id (`--only=` matches a substring)
//   kind    the class of defect being simulated
//   file    repo-relative path to patch
//   find    the anchor — must appear EXACTLY ONCE in that file
//   replace what it becomes
//   expect  a substring of the title of the test that MUST go red

// ---------------------------------------------------------------------------
// C++ — one per class the brief calls out: a renamed field, a reformatted
// number, an optional flipped to null, a reordered array — plus one that
// silently misroutes, because that is the failure mode a shell port actually
// produces.
//
// The ROSTER block covers the same classes on the object the phone actually
// lives off. Every field of LOBBY_UPDATE is now authored on the FAR side of the
// boundary — RoomFlow serialises the player rows, ttp::session::lobby_snapshot
// composes the object around them — so the retype/drop/reorder classes live
// here, and what is left on the JS side is the shell's own plumbing (below).
// They were all silent until tests/wire-compat.test.js stopped deep-equalling a
// literal it had just written and started driving the real producer.
// ---------------------------------------------------------------------------
export const CPP_MUTATIONS = [
  {
    // A key typo at the seam. copyKey copies by NAME, so misnaming a field does
    // not error — it produces a snapshot with the key ABSENT, and every phone
    // loses the host (no Start button, anywhere).
    //
    // THIS PAIR AND THE NEXT USED TO BE JS MUTATIONS against Net.js, back when
    // the shell gathered the roster and the host and handed them to the session
    // model. ttp_net_lobby_frame gathers them in C++ now, so the hazard moved
    // here with the code — same break, same assertion, one language over. A
    // mutation whose anchor vanishes is a DEAD gate, which is what
    // tests/wire-mutation-anchors.test.js exists to notice.
    name: 'display/lobby-key-typo',
    kind: 'misname a key the frame builder hands the session model',
    file: 'native/runtime/ttp_net.cc',
    find: '  input.set("hostPeerIndex", ttp_room_host_value(roomHandle));',
    replace: '  input.set("host", ttp_room_host_value(roomHandle));',
    expect: 'the LOBBY_UPDATE the display AUTHORS survives the round trip',
  },
  {
    // The frame builder chooses the ORDER the seats are published in (the model
    // projects the rows it is handed, one for one), and join order is what the
    // lobby and every phone read the roster in.
    //
    // It used to be able to misalign the parallel inRace array too. It cannot
    // any more, and that is a property worth keeping: inRace is derived FROM
    // this very roster Value, so a caller that reorders gets its flags reordered
    // with it. Reversing here is now purely an ORDER break, which is the half
    // that can still go wrong.
    name: 'display/roster-order-reversed',
    kind: 'publish the roster in a different order than the model was told',
    file: 'native/runtime/ttp_net.cc',
    find: '  Value roster = ttp_room_roster_value(roomHandle);',
    // Spelled with only what the file already includes, so the mutation never
    // drags a header in behind it.
    replace: '  Value roster = Value::Arr();\n'
      + '  { Value r_ = ttp_room_roster_value(roomHandle);\n'
      + '    for (size_t i_ = r_.arr.size(); i_ > 0; i_--) roster.push(r_.arr[i_ - 1]); }',
    expect: 'the LOBBY_UPDATE the display AUTHORS survives the round trip',
  },
  {
    name: 'framing/renamed-field',
    kind: 'change a field name in the C++ encoder',
    file: 'native/libttp-party/ttp/relay_framing.cc',
    find: '  m.set("to", to);',
    replace: '  m.set("peer", to);',
    expect: 'every C++ outbound encoder produces bytes the relay accepts',
  },
  {
    name: 'serializer/number-formatting',
    kind: "change a number's formatting",
    file: 'native/libttp-json/ttp/jsonnum.cc',
    find: 'EcmaScriptConverter().ToShortest(v, &sb);',
    replace: 'EcmaScriptConverter().ToPrecision(v, 17, &sb);',
    expect: 'numbers cross the boundary in shortest form, both directions',
  },
  {
    name: 'fastlane/ack-t-null',
    kind: 'flip an optional to null',
    file: 'native/libttp-party/ttp/fastlane.cc',
    find: '  ack.set("t", t ? *t : Value());',
    replace: '  ack.set("t", t ? *t : Value::Null());',
    expect: 'the ack DROPS `t` when the data packet had none',
  },
  {
    name: 'fastlane/ring-order-reversed',
    kind: 'reorder an array',
    file: 'native/libttp-party/ttp/fastlane.cc',
    find: '  for (const RingEntry& e : ring_) h.push(e.ev);',
    replace: '  for (auto it = ring_.rbegin(); it != ring_.rend(); ++it) h.push(it->ev);',
    // Found the suite's one blind spot on the first run: the display is the
    // RECEIVING side, so nothing exercised the C++ Link as a SENDER and reversing
    // this turned no test red. tests/wire-fastlane.test.js now decodes a
    // C++-authored packet with the real JS receiver, which is what bites here.
    expect: 'a C++-SENT packet decodes in the real JS receiver',
  },
  {
    name: 'framing/misrouted-from',
    kind: 'read the wrong key on the inbound path',
    file: 'native/libttp-party/ttp/relay_framing.cc',
    find: '    if (const Value* f = field(frame, "from")) in.from = *f;',
    replace: '    if (const Value* f = field(frame, "index")) in.from = *f;',
    expect: 'the kit and C++ classify every prod relay frame identically',
  },

  // ---- the roster the phone reads (LOBBY_UPDATE) ---------------------------
  {
    name: 'roomflow/peerindex-stringified',
    kind: 'retype a roster field the phone matches with ===',
    file: 'native/libttp-party/ttp/room_flow.cc',
    find: '  o.set("peerIndex", peerIndex.toValue());',
    replace: '  o.set("peerIndex", Value::Str(peerIndex.key()));',
    expect: 'the LOBBY_UPDATE the display AUTHORS survives the round trip',
  },
  {
    name: 'roomflow/connected-bool-to-num',
    kind: 'retype a boolean to 0/1',
    file: 'native/libttp-party/ttp/room_flow.cc',
    find: '  o.set("connected", Value::Bool(connected));',
    replace: '  o.set("connected", Value::Num(connected ? 1 : 0));',
    expect: 'the LOBBY_UPDATE the display AUTHORS survives the round trip',
  },
  {
    name: 'roomflow/roster-fields-dropped',
    kind: 'drop the opaque game fields (name/colorIndex/carIndex/ready)',
    file: 'native/libttp-party/ttp/room_flow.cc',
    find: '  for (const auto& kv : fields) o.set(kv.first, kv.second);',
    replace: '  for (const auto& kv : fields) { (void)kv; }',
    expect: 'the LOBBY_UPDATE the display AUTHORS survives the round trip',
  },
  {
    name: 'roomflow/roster-order-reversed',
    kind: 'reorder the roster',
    file: 'native/libttp-party/ttp/room_flow.cc',
    find: `Value RoomFlow::listValue() const {
  std::vector<const Player*> arr;
  for (const auto& p : players_) arr.push_back(&p);
  std::stable_sort(arr.begin(), arr.end(),
                   [](const Player* a, const Player* b) { return a->joinedAt < b->joinedAt; });`,
    replace: `Value RoomFlow::listValue() const {
  std::vector<const Player*> arr;
  for (const auto& p : players_) arr.push_back(&p);
  std::stable_sort(arr.begin(), arr.end(),
                   [](const Player* a, const Player* b) { return a->joinedAt > b->joinedAt; });`,
    expect: 'the LOBBY_UPDATE the display AUTHORS survives the round trip',
  },
  {
    // The snapshot is COMPOSED in C++ now (ttp::session::lobby_snapshot), so the
    // object the phone parses is authored on the far side of the boundary. The
    // roster row is the part the phone matches ITSELF against — it reads
    // `inRace` by name to decide whether to drop into the race or wait for the
    // next one — and nothing but this suite has both parsers in one process.
    name: 'session/roster-row-loses-inrace',
    kind: 'drop a field the phone routes itself on',
    file: 'native/libttp-party/ttp/session.cc',
    find: '    row.set("inRace", Value::Bool(truthy(flag)));',
    replace: '    (void) flag;',
    expect: 'the LOBBY_UPDATE the display AUTHORS survives the round trip',
  },
  {
    // The chooser payload the dumb controller renders from, sent once per phone.
    // A CHOOSER that loses `cars` leaves every phone, the mid-race late joiner
    // included, with nothing to pick from.
    name: 'session/chooser-drops-cars',
    file: 'native/libttp-party/ttp/session.cc',
    kind: 'drop a key the phone renders from',
    find: 'const char* const kChooserKeys[] = {"cars", "colors", "skins", "tracks"};',
    replace: 'const char* const kChooserKeys[] = {"colors", "skins", "tracks"};',
    expect: 'the CHOOSER goes once per phone',
  },
  {
    // The HELLO walk is the CHOOSER's only sender. Answering nobody leaves every
    // phone holding a snapshot it may never route.
    name: 'net/hello-sends-no-chooser',
    file: 'native/runtime/ttp_net.cc',
    kind: 'silently skip a reply',
    find: '      if (!strictEquals(orUndef(mfind(msg, "chooserRev")), Value::Num(g_chooserRev))) {',
    replace: '      if (false) {',
    expect: 'the CHOOSER goes once per phone',
  },
  {
    name: 'roomflow/state-renamed',
    kind: 'rename a phase string the phone compares against protocol.js',
    file: 'native/libttp-party/ttp/room_flow.cc',
    find: '    case State::RESULTS: return "results";',
    replace: '    case State::RESULTS: return "result";',
    expect: 'the LOBBY_UPDATE the display AUTHORS survives the round trip',
  },
  {
    name: 'serializer/tab-unescaped',
    kind: 'emit a raw control byte instead of an escape',
    file: 'native/libttp-json/ttp/canonical.cc',
    find: "      case '\\t': o += \"\\\\t\"; break;",
    replace: "      case '\\t': o += '\\t'; break;",
    // Invalid JSON on the wire: prod answers "Invalid JSON" and the roster stops
    // updating for the whole room. Only reachable through a NAME, which is the one
    // free-text field on the wire.
    expect: 'a control character in a name stays ESCAPED all the way round',
  },
  {
    name: 'fastlane/ack-prune-off-by-one',
    kind: 'move a boundary in the sender-side ring prune',
    file: 'native/libttp-party/ttp/fastlane.cc',
    find: '    while (keepLen > 0 && ring_[keepLen - 1].es <= pa->num) keepLen--;',
    replace: '    while (keepLen > 0 && ring_[keepLen - 1].es <  pa->num) keepLen--;',
    // The other half of "nothing in the browser runs the C++ Link as a SENDER":
    // the ring-order fix covered sendDataPacket, handleAck was still uncovered, so
    // a fully-acked event resent forever at 20 Hz with the suite green.
    expect: 'a C++ SENDER stops resending what the ack covered',
  },

  // ---- the choreography walks (ttp_net.cc's second section) ----------------
  // THESE FOUR USED TO BE JS MUTATIONS against Net.js. The peer switch moved
  // into the wasm with the walk layer, so the hazards moved here with the code
  // — same break, same assertion, one language over (the second time this file
  // has followed a move across the boundary; see the ROSTER block above).
  {
    // Storing a mutation without republishing it. The room is RIGHT and every
    // phone is stale — the classic shell bug, and invisible to anything that
    // only reads the display's own state.
    name: 'net/ready-not-republished',
    kind: 'store a roster change without publishing it',
    file: 'native/runtime/ttp_net.cc',
    find: '        flow->setField(from, "ready", Value::Bool(want));\n'
      + '        flow->setField(from, "helloDue", Value());\n'
      + '        pushOp(effects, "announce");',
    replace: '        flow->setField(from, "ready", Value::Bool(want));\n'
      + '        flow->setField(from, "helloDue", Value());',
    expect: 'the LOBBY_UPDATE the display AUTHORS survives the round trip',
  },
  {
    name: 'net/name-clamp-dropped',
    kind: 'stop re-clamping an untrusted HELLO name',
    file: 'native/runtime/ttp_net.cc',
    find: '        const std::string name = ns::clean_name_json(canonical_stringify(*nameV));',
    replace: '        const std::string name = nameV->type == Value::STR '
      + '? nameV->str : canonical_stringify(*nameV);',
    expect: 'an emoji name is the ONE place C++ loses data',
  },
  {
    // The seat-EXISTED test is the whole of what tells a rename from a first
    // hello, and getting it wrong is silent in both directions: without it every
    // join raises a rename (and a shell that repaints a race surface on the
    // signal does it for a player who has no car), and the test that would notice
    // is the one asserting the signal stays quiet on a join.
    name: 'net/rename-fires-on-join',
    kind: 'let a first HELLO count as a rename',
    file: 'native/runtime/ttp_net.cc',
    find: '        const bool renamed =\n'
      + '            seated && !(cur && cur->type == Value::STR && cur->str == name);',
    replace: '        const bool renamed =\n'
      + '            !(cur && cur->type == Value::STR && cur->str == name);',
    expect: 'a live rename republishes the roster AND raises the rename signal',
  },
  {
    // The PONG is a SEND the walk layer now composes (it was a JS object
    // literal in Net.js). The phone ignores a PONG whose `t` is missing (typeof
    // check), so a dropped echo reads as "no signal" — the RTT chip just dies.
    name: 'net/pong-drops-t',
    kind: 'drop the echoed field a new C++-composed send carries',
    file: 'native/runtime/ttp_net.cc',
    find: '      if (const Value* tv = mfind(msg, "t")) data.set("t", *tv);',
    replace: '      if (const Value* tv = mfind(msg, "t")) { (void)tv; }',
    expect: "the C++-composed PONG closes the phone's RTT loop",
  },
  {
    name: 'net/pong-drops-ack',
    kind: 'lose the per-controller relay receipt',
    file: 'native/runtime/ttp_net.cc',
    find: 'data.set("ack", Value::Num(link->relaySeq));',
    replace: '(void)link;',
    expect: 'each pong acknowledges only its own driver',
  },
  {
    // The self-heartbeat is the walk layer's other new SEND. A respelled type
    // never routes back as 'self-heartbeat', the in-flight flag never clears,
    // and the display force-reconnects a healthy socket once the dead window
    // elapses — all silent until a real party's display starts flapping.
    name: 'net/heartbeat-respelled',
    kind: 'respell a C++-composed frame type against the manifest',
    file: 'native/runtime/ttp_net.cc',
    find: '    data.set("type", Value::Str(protocol::msg("HEARTBEAT")));',
    replace: '    data.set("type", Value::Str("heartbeat"));',
    expect: 'the self-heartbeat the display composes echoes home',
  },
];

// ---------------------------------------------------------------------------
// JS — the producers the suite watches that need no build at all:
//
//   * public/controller/Net.js — steering failover and the phone's relay probe.
//   * public/display/Net.js   — the SHELL's half of the retained snapshot. It no
//                               longer composes the object (C++ does), so what is
//                               mutable here is the plumbing a tvOS/Android shell
//                               will have a sibling of: which keys it hands the
//                               model, in what order it hands the roster, whether
//                               a mutation republishes at all, and whether the
//                               chooser catalogue was ever plugged in.
//   * public/shared/names.js  — the name cap both pages apply.
//   * tests/wire-compat/relay.js — the model's OWN enforcement. A model that
//                               quietly stops enforcing prod's rules is the exact
//                               defect that makes testing against the permissive
//                               E2E stub worthless, so it gets mutated too.
//
// Every one of these was invisible to the suite until it stopped deep-equalling a
// snapshot literal it had just written: renaming the roster key on the real
// producer left both suites green (34/34), and so did applying the code-point fix
// the emoji test claimed it would announce.
//
// One mutation is deliberately a FIX rather than a break (names/codepoint-slice):
// a gate that says "when this lands, this assertion is what tells you it worked"
// has to go red when it lands. Red here means the claim is true.
// ---------------------------------------------------------------------------
export const JS_MUTATIONS = [
  {
    name: 'controller/no-handoff',
    kind: 'let a delayed relay control overwrite newer direct steering',
    file: 'public/controller/Net.js',
    find: 'msg.afterRelay = this.relayControls.sent;',
    replace: 'msg.afterRelay = undefined;',
    expect: 'late steering cannot undo a newer turn',
  },
  {
    name: 'controller/no-relay-sequence',
    kind: 'omit the input sequence while still sending the rest of the control',
    file: 'public/controller/RelayControls.js',
    find: 'msg.seq = ++this.sent;',
    replace: '++this.sent;',
    expect: 'each pong acknowledges only its own driver',
  },
  {
    name: 'controller/hello-loses-look',
    kind: 'omit the saved car from the first greeting',
    file: 'public/controller/Net.js',
    find: 'look: this.joinLook?.()',
    replace: 'look: undefined',
    expect: 'a saved look applies to the first confirmed seat',
  },
  {
    name: 'controller/relay-probe-to-display',
    kind: 'ask the stalled display to prove the relay socket works',
    file: 'public/controller/Net.js',
    find: 'this.party.sendTo(this.peerIndex, { type: MSG.PING, t: now });',
    replace: 'this.party.sendTo(0, { type: MSG.PING, t: now });',
    expect: 'only a missing relay echo forces a racing phone off a half-open socket',
  },
  {
    name: 'controller/reset-control-deadline',
    kind: 'let every new sample postpone fallback on a silent channel',
    file: 'public/controller/Net.js',
    find: 'this._controlDeadline ??= nowMs',
    replace: 'this._controlDeadline = nowMs',
    expect: 'an open but silent channel gives the relay the current controls',
  },
  {
    // The chooser catalogue is the shell's to plug in, and it is handed over ONCE
    // at construction. Never plugging it in leaves every phone's car picker empty
    // — including the late joiner's, mid-race, who has no other way to a car.
    name: 'display/chooser-cars-unplugged',
    kind: 'fail to plumb a chooser catalogue into the model',
    file: 'public/display/Net.js',
    find: '    this.carChooser = opts.carChooser || [];',
    replace: '    this.carChooser = [];',
    expect: 'the CHOOSER goes once per phone',
  },
  {
    // What is left mutable on the JS side of the walk layer: the shell may not
    // reorder, batch or SKIP an effect, and dropping one is precisely the bug a
    // hand-written performer produces. Skipping `announce` keeps the room right
    // and every phone stale, from every trigger at once.
    //
    // The performer switch became the NET_PERFORMERS table, so the anchor moved
    // with it and the mutation is now an arm that does NOTHING rather than an
    // arm that is missing. That is deliberate: a missing arm is caught at boot
    // by assertNetOps against ttp_net_effect_ops_json, so a present-but-empty
    // one is the only spelling of this bug that still reaches a party.
    name: 'display/announce-skipped',
    kind: 'perform an effect list with one op dropped',
    file: 'public/display/Net.js',
    find: "  'announce': (n) => n._announce(),",
    replace: "  'announce': () => {},",
    expect: 'the LOBBY_UPDATE the display AUTHORS survives the round trip',
  },
  {
    name: 'names/codepoint-slice',
    kind: 'APPLY the code-point fix the emoji test promises to announce',
    file: 'public/shared/names.js',
    find: "  return (n == null ? '' : String(n)).trim().slice(0, NAME_MAX);",
    replace: "  return [...(n == null ? '' : String(n)).trim()].slice(0, NAME_MAX).join('');",
    expect: 'an emoji name is the ONE place C++ loses data',
  },
  {
    name: 'relay/host-only-guard-deleted',
    kind: 'make the model stop enforcing host-only set_state',
    file: 'tests/wire-compat/relay.js',
    find: "    if (index !== 0) return this._send(ws, { type: 'error', message: 'Only the host can set state' });\n",
    replace: '',
    expect: 'only slot 0 may publish the room snapshot',
  },
  {
    name: 'relay/state-cap-noop',
    kind: 'make the model stop enforcing the 16 KiB cap',
    file: 'tests/wire-compat/relay.js',
    find: "      return this._send(ws, { type: 'error', message: 'State too large' });",
    replace: '      void 0;',
    expect: 'a snapshot over the cap is REFUSED',
  },
  {
    name: 'relay/reserialises-data',
    kind: 'make the model re-serialise what it forwards, as the retired relay did',
    file: 'tests/wire-compat/relay.js',
    find: '    const sent = rawFields(raw);',
    replace: '    const sent = rawFields(JSON.stringify(msg));',
    expect: 'prod forwards `data` byte for byte',
  },
  {
    name: 'relay/idle-drops-quiet-sockets',
    kind: 'restore the WRONG model of the keepalive (drop application-idle sockets)',
    file: 'tests/wire-compat/relay.js',
    find: '    if (ws.autoPong) ws._lastRead = this.now;\n    else ws._pingedAt = this.now;',
    replace: '    ws._pingedAt = this.now;',
    expect: 'prod does NOT drop an application-idle socket',
  },
];
