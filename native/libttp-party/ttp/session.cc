#include "ttp/session.h"

#include <algorithm>
#include <cmath>
#include <set>

#include "ttp/json_read.h"
#include "ttp/jsonnum.h"
#include "ttp/protocol.h"
#include "ttp/relay_framing.h"

namespace ttp {
namespace session {
namespace {

// The one presence window this layer spends directly. protocol.h is the
// manifest; naming it here rather than restating 6000 is what stops a tvOS shell
// inventing its own canary. Everything else (the drop timeout, the abandoned-race
// grace, the tick cadence) is fed into RoomFlow by the shell, not decided here.
constexpr double kHeartbeatDeadMs = protocol::LIVENESS_HEARTBEAT_DEAD_MS;

// JS String(value) over the JSON value set: an array joins its elements with
// ',' with null/undefined contributing the empty string, an object is
// "[object Object]", and a nested array recurses. clean_name_json is the one
// caller (and ttp_net_clean_name the shipped ABI over it): a phone's `name` is
// whatever JSON it sent, and the display must call the player what the phone's
// own String() would have, right down to `String([1,2])` being "1,2".
std::string jsToString(const Value& v) {
  switch (v.type) {
    case Value::UNDEF:
    case Value::NUL: return "";
    case Value::BOOL: return v.b ? "true" : "false";
    case Value::NUM: return js_number_to_string(v.num);
    case Value::STR: return v.str;
    case Value::OBJ: return "[object Object]";
    case Value::ARR: {
      std::string out;
      for (size_t i = 0; i < v.arr.size(); i++) {
        if (i) out += ',';
        const Value& e = v.arr[i];
        // Array#join treats null/undefined as empty, which jsToString already does.
        out += jsToString(e);
      }
      return out;
    }
  }
  return "";
}

using json::truthy;   // JS truthiness — libttp-json's, not a fourth copy of it

// Copy a key across VERBATIM, dropping it when the source has none — JS reads an
// absent field as undefined and JSON.stringify drops the key, and the roster row
// has to behave the same way or a seat with no name gains one spelled `null`.
void copyKey(Value& dst, const Value& src, const char* key) {
  const Value* v = src.find(key);
  if (v) dst.set(key, *v);
}


// ECMA-262 WhiteSpace + LineTerminator, in FULL — what String.prototype.trim
// actually strips, and what clean_name_json needs. FULL is the requirement: a
// space form this does not know stays in the string, so the display keeps a name
// the phone already trimmed away and the two halves disagree about what the
// player is called.
bool jsSpaceUnit(uint16_t u) {
  switch (u) {
    case 0x09: case 0x0A: case 0x0B: case 0x0C: case 0x0D: case 0x20:
    case 0xA0: case 0x1680: case 0x2028: case 0x2029: case 0x202F:
    case 0x205F: case 0x3000: case 0xFEFF: return true;
    // U+2000..U+200A, the en/em quad family.
    default: return u >= 0x2000 && u <= 0x200A;
  }
}

}  // namespace

RoomState room_state_of(const std::string& name) {
  if (name == "lobby") return RoomState::LOBBY;
  if (name == "countdown") return RoomState::COUNTDOWN;
  if (name == "playing") return RoomState::PLAYING;
  if (name == "results") return RoomState::RESULTS;
  return RoomState::OTHER;
}

// ---- the retained room snapshot ---------------------------------------------

Value roster_rows(const Value& roster, const Value& inRace) {
  Value out = Value::Arr();
  if (roster.type != Value::ARR) return out;
  for (size_t i = 0; i < roster.arr.size(); i++) {
    const Value& p = roster.arr[i];
    Value row = Value::Obj();
    copyKey(row, p, "peerIndex");
    copyKey(row, p, "name");
    copyKey(row, p, "colorIndex");
    copyKey(row, p, "carIndex");
    copyKey(row, p, "skinIndex");
    copyKey(row, p, "connected");
    row.set("ready", Value::Bool(truthy(p.find("ready"))));
    const Value* flag = (inRace.type == Value::ARR && i < inRace.arr.size())
                            ? &inRace.arr[i] : nullptr;
    row.set("inRace", Value::Bool(truthy(flag)));
    out.push(std::move(row));
  }
  return out;
}

Value lobby_snapshot(const Value& input, const Value& chooser) {
  const Value* stateV = input.find("roomState");
  const bool lobby = stateV && stateV->type == Value::STR && stateV->str == "lobby";

  Value out = Value::Obj();
  out.set("type", Value::Str("lobby_update"));
  copyKey(out, input, "hostPeerIndex");
  copyKey(out, input, "roomState");
  out.set("paused", Value::Bool(truthy(input.find("paused"))));
  // The display's mute state — passthrough (absent stays absent) so snapshots
  // recorded before the key existed replay byte-identically; the shell always
  // hands a bool, and a phone reading an old display treats absent as ON.
  copyKey(out, input, "soundOn");
  // The host's Performance/Quality choice — present only where the display offers it
  // ({half, fullHz, halfHz}); absent hides the phone's row.
  copyKey(out, input, "frameRate");

  const Value* roster = input.find("roster");
  const Value* inRace = input.find("inRace");
  out.set("players", roster_rows(roster ? *roster : Value::Arr(),
                                 inRace ? *inRace : Value::Arr()));

  copyKey(out, input, "mode");
  copyKey(out, input, "cupId");
  // A 'random' pick's run length: 0 endless, else that many races. Passthrough
  // like every other pick field — the select-mode walk (runtime/ttp_net.cc
  // normRandomRaces, over protocol.h RANDOM_RACES_*) already clamped it before
  // the snapshot is composed.
  copyKey(out, input, "randomRaces");
  copyKey(out, input, "trackId");
  copyKey(out, input, "standings");
  // The relay's region label, beside a results board only (the frame decides);
  // passthrough, so recorded snapshots replay byte-identically.
  copyKey(out, input, "region");

  // The chooser CONTENT rides chooser_message; the snapshot names its revision.
  copyKey(out, input, "chooserRev");
  // The couch's progression (per-cup stars/locked), composed by the display
  // off the ui catalogue. Lobby-gated like `tracks` — it dresses
  // the picker — but simply absent elsewhere: phones cache it, and there is no
  // pre-progression reader expecting an explicit null.
  if (lobby) copyKey(out, chooser, "progress");
  return out;
}

namespace {
const char* const kChooserKeys[] = {"cars", "colors", "skins", "tracks"};
}  // namespace

Value chooser_message(const Value& chooser, double rev) {
  Value out = Value::Obj();
  out.set("type", Value::Str(protocol::msg("CHOOSER")));
  out.set("rev", Value::Num(rev));
  for (const char* k : kChooserKeys) copyKey(out, chooser, k);
  return out;
}

double chooser_rev(const Value& chooser) {
  Value keys = Value::Obj();
  for (const char* k : kChooserKeys) copyKey(keys, chooser, k);
  return static_cast<double>(fnv1a(canonical_stringify(keys)));
}

// ---- URLs -------------------------------------------------------------------

std::string join_url(const std::string& base, const std::string& room,
                     const std::string& instance, const std::string& platform) {
  std::string url = base + "/" + room;
  // The platform vocabulary is fixed lowercase ASCII, so it needs no escaping.
  if (!platform.empty()) url += "?pbp=" + platform;
  if (!instance.empty()) url += "#" + framing::encode_uri_component(instance);
  return url;
}

std::string claim_url(const std::string& url, double peerIndex) {
  const size_t h = url.find('#');
  const std::string base = (h == std::string::npos) ? url : url.substr(0, h);
  const std::string frag = (h == std::string::npos) ? std::string() : url.substr(h);
  const char* sep = (base.find('?') != std::string::npos) ? "&" : "?";
  return base + sep + "claim=" +
         framing::encode_uri_component(js_number_to_string(peerIndex)) + frag;
}

std::string dial_url(const std::string& relay, const std::string& room,
                     const std::string& instance) {
  if (instance.empty()) return relay + "/" + framing::encode_uri_component(room);
  return framing::pin_instance_url(relay, room, instance);
}

bool controller_url_template(const std::string& base, const std::string& platform,
                             std::string* out) {
  size_t end = base.size();
  while (end > 0 && base[end - 1] == '/') end--;   // /\/+$/ -> ''
  const std::string trimmed = base.substr(0, end);
  if (trimmed.rfind("https://", 0) != 0) return false;
  // Not join_url(): the placeholders must survive verbatim for the relay to
  // substitute, and join_url percent-encodes the instance.
  *out = trimmed + "/{room}";
  if (!platform.empty()) *out += "?pbp=" + platform;
  *out += "#{instance}";
  return true;
}

bool norm_index(const Value* v, double* out) {
  // Number.isInteger(x) — and, like set_car_decision above, x must BE a number.
  // Untrusted input from a phone is type-checked, never coerced: `nullptr` (an
  // absent key) and a JSON null reach the same answer here, which is the whole
  // point of the rule.
  if (!v || v->type != Value::NUM) return false;
  const double n = v->num;
  if (!std::isfinite(n) || std::trunc(n) != n) return false;
  if (n < 0) return false;
  *out = n;
  return true;
}

// ---- seats ------------------------------------------------------------------

SeatDefaults seat_defaults(double colorIndex) {
  SeatDefaults d;
  d.nameKey = "player_n";
  d.nameArg = colorIndex + 1;
  d.colorIndex = colorIndex;
  d.carIndex = colorIndex;
  d.ready = false;
  return d;
}

std::string seat_name(const SeatDefaults& d) {
  // The JS shell's SEAT_NAME table spelled this 'Player ' + n, with n a plain
  // integer — js_number_to_string keeps that spelling exact for the wire.
  return std::string("Player ") + js_number_to_string(d.nameArg);
}

AddPeerPlan add_peer_plan(bool has, double size, double maxPlayers, double colorIndex) {
  AddPeerPlan plan;
  if (has) {
    plan.hasSeat = false;
    plan.stamp = true;
    return plan;
  }
  if (size >= maxPlayers) {
    plan.hasSeat = false;
    plan.stamp = false;
    return plan;
  }
  plan.hasSeat = true;
  plan.seat = seat_defaults(colorIndex);
  plan.stamp = true;
  return plan;
}

PresenceAction presence_action(RoomState state) {
  return state == RoomState::LOBBY ? PresenceAction::FREE : PresenceAction::DROP;
}

Value reconnect_card(const Value& seat, const std::string& url) {
  Value card = Value::Obj();
  copyKey(card, seat, "peerIndex");
  copyKey(card, seat, "name");
  copyKey(card, seat, "colorIndex");
  card.set("url", Value::Str(url));
  return card;
}

// ---- controller messages -----------------------------------------------------

InboundRoute inbound_route(double from, const std::string& type) {
  if (from != 0) return InboundRoute::PEER;
  return type == "_heartbeat" ? InboundRoute::SELF_HEARTBEAT : InboundRoute::SELF_IGNORE;
}

MessageAction message_action(const std::string& type) {
  if (type == "hello") return MessageAction::HELLO;
  if (type == "set_car") return MessageAction::SET_CAR;
  if (type == "set_paint") return MessageAction::SET_PAINT;
  if (type == "set_ready") return MessageAction::SET_READY;
  if (type == "select_mode") return MessageAction::SELECT_MODE;
  if (type == "ping") return MessageAction::PING;
  return MessageAction::GAME;
}

bool set_car_decision(bool ready, RoomState state, bool inRace,
                      const Value* carIndex, double carCount) {
  if (ready) return false;
  if (!(state == RoomState::LOBBY || !inRace)) return false;
  // Number.isInteger(x): x must BE a number. The string "1" and the boolean true
  // are refused here, not coerced — this is untrusted input from a phone.
  if (!carIndex || carIndex->type != Value::NUM) return false;
  const double idx = carIndex->num;
  if (!std::isfinite(idx) || std::trunc(idx) != idx) return false;
  return idx >= 0 && idx < carCount;
}

bool set_color_decision(bool ready, RoomState state, bool inRace, const Value* colorIndex,
                        double colorCount, const std::vector<double>& taken) {
  if (!set_car_decision(ready, state, inRace, colorIndex, colorCount)) return false;
  return std::find(taken.begin(), taken.end(), colorIndex->num) == taken.end();
}

bool set_skin_decision(bool ready, RoomState state, bool inRace, const Value* skinIndex,
                       double skinCount) {
  return set_car_decision(ready, state, inRace, skinIndex, skinCount);
}

bool set_ready_decision(bool isHost, RoomState state, bool ready, bool current) {
  return !isHost && state == RoomState::LOBBY && ready != current;
}

// ---- room-state transitions ---------------------------------------------------

StateChangePlan state_change_plan(RoomState to) {
  StateChangePlan plan;
  plan.freeDisconnected = to == RoomState::LOBBY;
  plan.clearStandings = to == RoomState::COUNTDOWN || to == RoomState::LOBBY;
  plan.publish = true;
  return plan;
}

HostChangePlan host_change_plan() { return HostChangePlan{}; }

// ---- liveness ----------------------------------------------------------------

HeartbeatTick heartbeat_tick(bool inRoom, bool hbPending, double hbSentAt, double now) {
  HeartbeatTick t;
  if (!inRoom) {
    t.act = HeartbeatAct::IDLE;
    t.hbPending = hbPending;
    t.hbSentAt = hbSentAt;
    t.sweep = false;
    return t;
  }
  if (hbPending && now - hbSentAt > kHeartbeatDeadMs) {
    t.act = HeartbeatAct::RECONNECT;
    t.hbPending = false;
    t.hbSentAt = hbSentAt;
    t.sweep = false;
    return t;
  }
  if (!hbPending) {
    t.act = HeartbeatAct::SEND;
    t.hbPending = true;
    t.hbSentAt = now;
    t.sweep = true;
    return t;
  }
  t.act = HeartbeatAct::WAIT;
  t.hbPending = true;
  t.hbSentAt = hbSentAt;
  t.sweep = true;
  return t;
}

// ---- the display's own link ---------------------------------------------------

LinkPlan link_after_close(bool replaced, bool roomClosed, double attempt, double maxAttempts) {
  LinkPlan p;
  if (roomClosed) return p;   // the fresh dial's own outcome decides
  p.change = true;
  if (replaced) {             // 4000: terminal, and no button
    p.state = LinkState::DISCONNECTED;
    return p;
  }
  if (attempt <= maxAttempts) {
    p.state = LinkState::RECONNECTING;
    return p;
  }
  p.state = LinkState::DISCONNECTED;
  p.button = true;
  return p;
}

bool link_overlay(LinkState link, const std::string& screen, std::size_t seats) {
  if (link == LinkState::CONNECTED || screen == "welcome") return false;
  return !(screen == "lobby" && link == LinkState::RECONNECTING && seats == 0);
}

bool keep_room_on_background(bool inRoom, bool anyConnected) {
  return inRoom && anyConnected;
}

double moved_seat_id(const std::vector<double>& taken) {
  double id = MOVED_SEAT_BASE;
  while (std::find(taken.begin(), taken.end(), id) != taken.end()) id++;
  return id;
}

bool keep_screen_awake(std::size_t seats) {
  return seats > 0;
}

// ---- claims + reconciliation ---------------------------------------------------

ClaimPlan claim_plan(double fromId, const Value* rejoinToken, bool hasOld,
                     bool oldDisconnected) {
  ClaimPlan plan;
  double oldId = 0;
  if (!norm_index(rejoinToken, &oldId)) return plan;
  if (oldId == fromId) return plan;
  if (!hasOld || !oldDisconnected) return plan;
  plan.claim = true;
  plan.oldId = oldId;
  return plan;
}

ResyncPlan resync_plan(const std::vector<double>& rosterIds,
                       const std::vector<double>& relayPeers) {
  ResyncPlan plan;
  std::set<double> present(relayPeers.begin(), relayPeers.end());
  std::set<double> known;
  for (double id : rosterIds) {
    if (present.count(id)) known.insert(id);
    else plan.expire.push_back(id);
  }
  for (double idx : relayPeers) {
    if (idx == 0 || known.count(idx)) continue;
    known.insert(idx);
    plan.add.push_back(idx);
  }
  plan.publish = true;
  return plan;
}

// ---- wire spellings ----------------------------------------------------------

const char* key(PresenceAction a) { return a == PresenceAction::FREE ? "free" : "drop"; }
const char* key(InboundRoute r) {
  switch (r) {
    case InboundRoute::PEER: return "peer";
    case InboundRoute::SELF_HEARTBEAT: return "self-heartbeat";
    case InboundRoute::SELF_IGNORE: return "self-ignore";
  }
  return "peer";
}
const char* key(MessageAction a) {
  switch (a) {
    case MessageAction::HELLO: return "hello";
    case MessageAction::SET_CAR: return "set_car";
    case MessageAction::SET_PAINT: return "set_paint";
    case MessageAction::SET_READY: return "set_ready";
    case MessageAction::SELECT_MODE: return "select_mode";
    case MessageAction::PING: return "ping";
    case MessageAction::GAME: return "game";
  }
  return "game";
}
const char* key(HeartbeatAct a) {
  switch (a) {
    case HeartbeatAct::IDLE: return "idle";
    case HeartbeatAct::RECONNECT: return "reconnect";
    case HeartbeatAct::SEND: return "send";
    case HeartbeatAct::WAIT: return "wait";
  }
  return "idle";
}

const char* key(LinkState s) {
  switch (s) {
    case LinkState::CONNECTED: return "connected";
    case LinkState::RECONNECTING: return "reconnecting";
    case LinkState::DISCONNECTED: return "disconnected";
  }
  return "connected";
}

std::string clean_name_json(const std::string& valueJson) {
  const Value v = json::parse_or(valueJson.c_str(), Value());
  // `n == null` catches null AND undefined (an absent key), both -> "". Anything
  // else goes through the file's OWN JS String().
  //
  // NOT trimmed here: the trim happens on the UTF-16 units below, because that
  // is the domain both halves of this rule are defined in (the cut is by unit,
  // and a space is a code point).
  const std::string s =
      (v.type == Value::NUL || v.type == Value::UNDEF) ? std::string() : jsToString(v);

  // Decode to UTF-16 code units, because the cut is defined on them (header).
  std::vector<uint16_t> units;
  for (size_t i = 0; i < s.size();) {
    uint32_t cp = 0;
    unsigned char c = static_cast<unsigned char>(s[i]);
    size_t len = 1;
    if (c < 0x80) { cp = c; }
    else if ((c & 0xE0) == 0xC0) { cp = c & 0x1F; len = 2; }
    else if ((c & 0xF0) == 0xE0) { cp = c & 0x0F; len = 3; }
    else if ((c & 0xF8) == 0xF0) { cp = c & 0x07; len = 4; }
    else { cp = 0xFFFD; len = 1; }   // a bare continuation byte, or 0xF5..0xFF
    // VALIDATED, not assumed. This is a public ABI over UNTRUSTED input: the one
    // caller today hands it a JS string (which cannot be malformed UTF-8), but a
    // native shell can hand it anything a peer sent. An unchecked continuation
    // byte does not overrun — the bound below is correct either way — it just
    // decodes to a character nobody typed, which then gets stored as a name.
    if (i + len > s.size()) { cp = 0xFFFD; len = s.size() - i; }
    else {
      uint32_t acc = cp;
      bool wellFormed = true;
      for (size_t k = 1; k < len; ++k) {
        const unsigned char cc = static_cast<unsigned char>(s[i + k]);
        if ((cc & 0xC0) != 0x80) { wellFormed = false; break; }
        acc = (acc << 6) | (cc & 0x3F);
      }
      // Overlongs and anything past the Unicode range are not characters either.
      if (!wellFormed || acc > 0x10FFFF
          || (len == 2 && acc < 0x80) || (len == 3 && acc < 0x800)
          || (len == 4 && acc < 0x10000)) {
        cp = 0xFFFD;
        len = 1;   // resynchronise one byte at a time, as a decoder should
      } else {
        cp = acc;
      }
    }
    i += len;
    if (cp > 0xFFFF) {
      cp -= 0x10000;
      units.push_back(static_cast<uint16_t>(0xD800 + (cp >> 10)));
      units.push_back(static_cast<uint16_t>(0xDC00 + (cp & 0x3FF)));
    } else {
      units.push_back(static_cast<uint16_t>(cp));
    }
  }

  // TRIM, THEN CUT — that order is the rule (names.js: `.trim().slice(0, 16)`),
  // and reversing it would clip 16 units of mostly-whitespace down to a shorter
  // name than the phone shows.
  size_t b = 0;
  size_t e = units.size();
  while (b < e && jsSpaceUnit(units[b])) ++b;
  while (e > b && jsSpaceUnit(units[e - 1])) --e;
  if (e - b > static_cast<size_t>(NAME_MAX_UNITS)) e = b + NAME_MAX_UNITS;

  // Back to UTF-8. A cut that orphans a surrogate emits U+FFFD, which is what
  // the WIRE already does to a JS-sliced name (json_parse writes the escaped
  // lone surrogate as WTF-8 and the decoder replaces it) — so a hostile
  // over-long name and an honestly-sliced one land on the same string.
  std::string out;
  for (size_t i = b; i < e; ++i) {
    uint32_t cp = units[i];
    if (cp >= 0xD800 && cp <= 0xDBFF) {
      if (i + 1 < e && units[i + 1] >= 0xDC00 && units[i + 1] <= 0xDFFF) {
        cp = 0x10000 + ((cp - 0xD800) << 10) + (units[++i] - 0xDC00);
      } else {
        cp = 0xFFFD;
      }
    } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
      cp = 0xFFFD;
    }
    if (cp < 0x80) out += static_cast<char>(cp);
    else if (cp < 0x800) {
      out += static_cast<char>(0xC0 | (cp >> 6));
      out += static_cast<char>(0x80 | (cp & 0x3F));
    } else if (cp < 0x10000) {
      out += static_cast<char>(0xE0 | (cp >> 12));
      out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (cp & 0x3F));
    } else {
      out += static_cast<char>(0xF0 | (cp >> 18));
      out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
      out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (cp & 0x3F));
    }
  }
  return out;
}

}  // namespace session
}  // namespace ttp
