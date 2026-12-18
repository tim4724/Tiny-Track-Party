// ttp_net.cc — the session-policy ABI over libttp-party's ttp::session.
//
// TWO SECTIONS, two charters. The first is MARSHALLING ONLY: not one room
// decision is taken there — every export parses its arguments, calls the rule
// in ttp/session.h and spells the answer back out. That split is what lets
// partytest/session_check.cc gate the RULES against
// tests/fixtures/session-corpus.jsonl while this layer is covered by
// runtimetest/abi_check.cc replaying the SAME corpus through the C boundary —
// the arrangement ttp_ui.cc and ttp_party.cc already have. A wrong key, a
// dropped null or an absent-vs-null confusion lives exactly here and is
// invisible to a check that calls C++ objects directly.
//
// The second section (THE CHOREOGRAPHY WALKS, at the bottom) is the layer that
// used to be the shell: the SEQUENCING of those rules against the live room,
// answered as ordered effect lists. It adds no rule of its own — the
// fine-grained exports above stay untouched (the frozen session corpus replays
// their JSON forms) and become the walks' internal vocabulary, called
// C++-to-C++. Its gate is abi_check's netWalksMatchMultiCallPath, which drives
// the same scenarios through the old multi-call path in the same run and
// asserts the mutations and effects agree.
//
// KEY ORDER IS NOT A CONTRACT, the snapshot included: ttp_net_lobby_frame hands
// its snapshot to the frame encoder, which canonicalizes, so the composed order
// never reached a phone. Every answer here goes out canonical. See ttp_net.h.
#include "ttp_error.h"
#include "ttp_net.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <string>
#include <utility>
#include <vector>

#include "ttp/canonical.h"
#include "ttp/controller_links.h"
#include "ttp/json_parse.h"
#include "ttp/json_read.h"
#include "ttp/relay_framing.h"
#include "ttp/session.h"
// The live room + the live race. The narrow Value accessors serve
// ttp_net_lobby_frame; the walks additionally take the machine itself through
// ttp_room_flow (the one sanctioned mutation path — see ttp_room.h) and read
// the live Game through ttp_session.h.
#include "ttp/game.h"
#include "ttp/protocol.h"
#include "ttp/room_flow.h"
#include "ttp_party.h"  // ttp_room_sync_active_order — the one participant-set rule
#include "ttp_live.h"
#include "ttp_progress.h"  // the lock — a pick and a draw both honour it here
#include "ttp_room.h"
#include "ttp_runtime.h"
#include "ttp_session.h"
#include "ttp_ui.h"     // ttp_ui_all_racers_ready — the start gate, asked not re-spelled
#include "ttp/render_scale_controller.h"  // the frame-rate choice the lobby frame offers

using namespace ttp;
namespace ns = ttp::session;

namespace {

// The one piece of state in this ABI, and the header says why. Unset, its three
// keys simply do not appear in a CHOOSER. Its revision is taken once, here, so
// no publish hashes 6 KB.
Value g_chooser = Value::Obj();
double g_chooserRev = ns::chooser_rev(g_chooser);

// One scratch buffer per string-returning export rather than one shared: a
// shell reads the join URL and then the claim URL built from it on the same
// tick, and a single buffer would hand the second call's bytes to a caller still
// holding the first's pointer. ttp_abi.h's "valid until the next call" rule is
// per handle, and this ABI has none.
std::string g_bufJoin, g_bufDialUrl, g_bufClaimUrl, g_bufTemplate, g_bufCard, g_bufFrame, g_bufOps;

// The walks' effect vocabulary — every op an answer below can carry, in the
// order ttp_net.h documents them. A new pushOp spelling joins this table in
// the same commit; abi_check pins every emitted op to the export.
const char* const NET_EFFECT_OPS[] = {
    "clear-create-timer", "arm-create-watchdog", "join-room", "create-room",
    "pin-instance", "save-room", "forget-room", "room-ready", "start-liveness",
    "reset-reconnect-count", "connect-fresh", "fail-attempt", "reconnect",
    "send-to", "publish", "announce", "close-fastlane", "show-reconnect",
    "clear-reconnect", "rekey-player", "player-renamed", "welcome-item",
    "game-message", "race-abandoned", "track-change", "clear-pick",
    "render-lobby-pick", "set-link", "detach-socket", "check-direct"};

const char* put(std::string& buf, const Value& v) {
  canonical_stringify_into(v, buf);
  return buf.c_str();
}
const char* putStr(std::string& buf, std::string s) {
  buf = std::move(s);
  return buf.c_str();
}

// The ONE spelling of a stored pick — explicit nulls (strictEquals reads the
// fields; null is not absent), hasBag last. Every writer goes through this so
// a fifth pick field is one edit, not five.
Value makePick(Value mode, Value cupId, double randomRaces, Value trackId, Value hasBag) {
  if (mode.type == Value::UNDEF) mode = Value::Null();
  if (cupId.type == Value::UNDEF) cupId = Value::Null();
  if (trackId.type == Value::UNDEF) trackId = Value::Null();
  Value pick = Value::Obj();
  pick.set("mode", std::move(mode));
  pick.set("cupId", std::move(cupId));
  pick.set("randomRaces", Value::Num(randomRaces));
  pick.set("trackId", std::move(trackId));
  pick.set("hasBag", hasBag.type == Value::BOOL ? hasBag : Value::Bool(false));
  return pick;
}

// The stored hasBag — the shell's capability stamp, carried through every
// rewrite of the pick around it.
Value storedHasBag(int roomHandle) {
  const Value cur = ttp_room_pick_value(roomHandle);
  const Value* hb = cur.find("hasBag");
  return hb ? *hb : Value::Bool(false);
}

// The four reader-facing fields, defaults filled — what ttp_net_pick_json
// answers and what the lobby frame merges into its snapshot input.
void setPickFields(int roomHandle, Value& out) {
  const Value pick = ttp_room_pick_value(roomHandle);
  const auto field = [&](const char* k, Value dflt) {
    const Value* v = pick.find(k);
    out.set(k, v ? *v : std::move(dflt));
  };
  field("mode", Value::Null());
  field("cupId", Value::Null());
  field("randomRaces", Value::Num(0));
  field("trackId", Value::Null());
}




std::string strOr(const char* s) { return s ? std::string(s) : std::string(); }

ns::RoomState stateOf(const char* s) { return ns::room_state_of(strOr(s)); }


}  // namespace

// ---- the chooser -------------------------------------------------------------

const char* ttp_net_effect_ops_json(void) {
  Value a = Value::Arr();
  for (const char* op : NET_EFFECT_OPS) a.push(Value::Str(op));
  // Canonical sorts object KEYS; an array is left alone, so the table's own
  // order is the answer's order and this is the same bytes either emitter gave.
  canonical_stringify_into(a, g_bufOps);
  return g_bufOps.c_str();
}

int ttp_net_configure(const char* chooserJson) {
  ttp::clear_error();
  if (!chooserJson || !*chooserJson) {
    g_chooser = Value::Obj();
    g_chooserRev = ns::chooser_rev(g_chooser);
    return 1;
  }
  bool ok = false;
  Value v = json::parse(chooserJson, &ok);
  if (!ok || v.type != Value::OBJ) {
    ttp::set_error("ttp_net_configure: the chooser must be a JSON object "
                   "(cars/colors/tracks), got " + ttp::error_excerpt(chooserJson));
    return 0;
  }
  g_chooser = std::move(v);
  g_chooserRev = ns::chooser_rev(g_chooser);
  return 1;
}

// ---- the retained room snapshot ----------------------------------------------

namespace {
// The relay's region for this room (NetState, below), "" when it named none.
const std::string& relayRegion(int roomHandle);
bool inRoom(int roomHandle);
}  // namespace

// Whether the last frame carried `frameRate`. The offer turns on mid-session,
// when the display has settled below the anchor, and no room event goes with
// it, so the liveness tick publishes when this disagrees with the controller.
static bool g_frameRateSent = false;

const char* ttp_net_lobby_frame(int roomHandle, int sessionHandle, const char* fieldsJson) {
  // Not our room until the relay says so: the code can have gone to another party.
  if (!inRoom(roomHandle)) return putStr(g_bufFrame, "");
  // The game-owned half — now only what the walks cannot know: the pause latch
  // and the mute latch. The PICK and the STANDINGS BOARD are both stored
  // (ttp_room.h) — the walks are their writers, so the frame reads them where
  // they live.
  Value input = json::parse_or(fieldsJson, Value::Obj());
  if (input.type != Value::OBJ) input = Value::Obj();
  setPickFields(roomHandle, input);
  Value board = ttp_room_board_value(roomHandle);
  // The relay's region rides beside a results board, for the phones' feedback.
  if (board.type != Value::NUL && !relayRegion(roomHandle).empty())
    input.set("region", Value::Str(relayRegion(roomHandle)));
  input.set("standings", std::move(board));
  // The room-owned half, read through the seam — the SAME four keys the shell
  // used to gather and hand back, so lobby_snapshot below is the untouched,
  // corpus-pinned rule and not a variant of it. The roster is built ONCE and
  // the flags are derived from that copy.
  Value roster = ttp_room_roster_value(roomHandle);
  input.set("inRace", ttp_room_in_race_flags(roster, sessionHandle));
  input.set("roster", std::move(roster));
  input.set("hostPeerIndex", ttp_room_host_value(roomHandle));
  input.set("roomState", Value::Str(ttp_room_state_name(roomHandle)));
  input.set("chooserRev", Value::Num(g_chooserRev));
  input.set("rtcGrace", Value::Bool(true));
  // The host's Performance/Quality choice, read off the display's one render-scale
  // controller — ABSENT unless this device has proved it cannot hold the
  // anchor (offersHalfRate), which is what keeps the phone's row hidden on
  // every display that holds 1080@60.
  const ttp::rt::RenderScaleController& scale = ttp::rt::renderScale();
  g_frameRateSent = scale.offersHalfRate();
  if (g_frameRateSent) {
    Value rate = Value::Obj();
    rate.set("half", Value::Bool(scale.halfRate()));
    rate.set("fullHz", Value::Num(scale.rateHz(false)));
    rate.set("halfHz", Value::Num(scale.rateHz(true)));
    input.set("frameRate", std::move(rate));
  }
  g_bufFrame = canonical_stringify(framing::encode_set_state(ns::lobby_snapshot(input, g_chooser)));
  return g_bufFrame.c_str();
}

// ---- URLs ---------------------------------------------------------------------

const char* ttp_net_join_url(const char* base, const char* room, const char* instance,
                             const char* platform) {
  return putStr(g_bufJoin,
                ns::join_url(strOr(base), strOr(room), strOr(instance), strOr(platform)));
}

const char* ttp_net_dial_url(const char* relay, const char* room, const char* instance) {
  return putStr(g_bufDialUrl, ns::dial_url(strOr(relay), strOr(room), strOr(instance)));
}

const char* ttp_net_claim_url(const char* url, double peerIndex) {
  return putStr(g_bufClaimUrl, ns::claim_url(strOr(url), peerIndex));
}

const char* ttp_net_controller_url_template(const char* base, const char* platform) {
  std::string out;
  if (!ns::controller_url_template(strOr(base), strOr(platform), &out)) out.clear();
  return putStr(g_bufTemplate, std::move(out));
}

// ---- seats --------------------------------------------------------------------

const char* ttp_net_clean_name(const char* valueJson) {
  static std::string out;
  out = ns::clean_name_json(valueJson ? valueJson : "null");
  return out.c_str();
}

const char* ttp_net_reconnect_card_json(const char* seatJson, const char* url) {
  return put(g_bufCard, ns::reconnect_card(json::parse_or(seatJson, Value::Obj()), strOr(url)));
}

// ---- controller messages ------------------------------------------------------

const char* ttp_net_controller_action(int roomHandle, int sessionHandle,
                                      const char* fromJson, const char* type) {
  const std::string t = strOr(type);
  const char* verdict = "none";
  if (t == protocol::msg("CONTROL")) {
    if (ttp_session_engine(sessionHandle)) verdict = "control";
  } else if (t == protocol::msg("PAUSE_GAME")) {
    verdict = "pause";
  } else if (t == protocol::msg("RESUME_GAME")) {
    verdict = "resume";
  } else if (t == protocol::msg("START_GAME") || t == protocol::msg("SERIES_NEXT") ||
             t == protocol::msg("SET_SOUND") || t == protocol::msg("SET_FRAME_RATE") ||
             t == protocol::msg("RETURN_TO_LOBBY")) {
    // Host-only, re-checked here so a stale or forged message cannot jump the
    // lobby; a start additionally needs every other racer ready (the same gate
    // that lights the host's button).
    Value from = json::parse_or(fromJson, Value::Null());
    const bool isHost = from.type != Value::NUL &&
        canonical_stringify(from) == canonical_stringify(ttp_room_host_value(roomHandle));
    if (isHost) {
      if (t == protocol::msg("SET_SOUND")) {
        verdict = "set-sound";
      } else if (t == protocol::msg("SET_FRAME_RATE")) {
        verdict = "set-frame-rate";
      } else if (t == protocol::msg("SERIES_NEXT")) {
        verdict = "series-next";
      } else if (t == protocol::msg("RETURN_TO_LOBBY")) {
        verdict = "return-to-lobby";
      } else {
        // The same readiness rule the lobby's Start button shows, asked of the
        // ui model directly over the live roster (ttp_live.h).
        const Value hostV = ttp_room_host_value(roomHandle);
        if (ttp::rt::ui::allRacersReady(ttp_live_roster_players(roomHandle, false),
                                        json::id_of<ttp::rt::ui::Id>(&hostV)))
          verdict = "start-race";
      }
    }
  }
  return verdict;
}

// ===========================================================================
// THE CHOREOGRAPHY WALKS (ttp_net.h's second section).
//
// Everything below SEQUENCES rules that already exist — the session-policy
// functions above, RoomFlow's mutators, the participant-set sync — and answers
// ordered effect lists. Each helper is one of the old shell's private methods
// (_seen, _dropSeat, _expireSeat, _addPeer, _claimReconnect), moved here so the
// walk is written once for three shells; the justification comments moved with
// them. No JSON crosses between these and the layers they call.
// ===========================================================================

namespace {

// Per-room net state: the room identity and the self-heartbeat's in-flight
// pair. Keyed by the room handle (created lazily, tiny, never reclaimed — a
// display opens one room per page and handles never recycle). The shell's
// code/instance mirror is written only by save-room/forget-room effects, so
// this map stays the single writer of the truth.
struct NetState {
  std::string roomCode;
  std::string instance;
  // The relay's region label from `created`. Not persisted: a room restored
  // from storage (crash recovery) simply has none.
  std::string region;
  bool inRoom = false;
  bool hbPending = false;
  double hbSentAt = 0;
  // The display's own link, as the viewer sees it (session.h LinkState). The
  // four fields are exactly the `set-link` payload; a shell mirrors them only
  // to draw the overlay.
  ns::LinkState link = ns::LinkState::CONNECTED;
  double linkAttempt = 0;
  double linkMax = 0;
  bool linkButton = false;
  // The background walk detached us; the relay's next answer clears it.
  bool away = false;
  // The abandoned-race grace waits for this after a race moved rooms.
  double rejoinUntil = 0;
  // "Server busy" may have cost the phones a snapshot. The liveness tick publishes
  // the latest one at republishAt (0: none owed), doubling busyMs while it lasts.
  double republishAt = 0;
  double busyMs = 0;
};
constexpr double BUSY_RETRY_MS = 1000;
constexpr double BUSY_RETRY_MAX_MS = 8000;
std::map<int, NetState> g_netStates;
NetState& netStateOf(int roomHandle) { return g_netStates[roomHandle]; }
const std::string& relayRegion(int roomHandle) { return netStateOf(roomHandle).region; }
bool inRoom(int roomHandle) { return netStateOf(roomHandle).inRoom; }

// One scratch buffer per walk, the file's own rule (see the block above).
std::string g_bufOpen, g_bufCreateTimeout, g_bufProtocol, g_bufClose, g_bufPeerMsg,
    g_bufSelectDraw, g_bufSetTrack, g_bufLiveness, g_bufSeen, g_bufHostApply,
    g_bufStateApply, g_bufPick, g_bufReconnect, g_bufBackground, g_bufDirect;

const Value kUndef;  // JS `undefined`, for absent-key comparisons
const Value& orUndef(const Value* v) { return v ? *v : kUndef; }

const Value* mfind(const Value& v, const char* key) {
  return v.type == Value::OBJ ? v.find(key) : nullptr;
}

PeerId peerIdOf(const Value* v) {
  if (!v) return PeerId::None();
  if (v->type == Value::NUM) return PeerId::Num(v->num);
  if (v->type == Value::STR) return PeerId::Str(v->str);
  return PeerId::None();
}

// JS === over the JSON value set: scalars by value, objects/arrays never (a
// wire value is a fresh parse and can share no reference with the catalogue).
bool strictEquals(const Value& a, const Value& b) {
  if (a.type != b.type) return false;
  switch (a.type) {
    case Value::UNDEF:
    case Value::NUL: return true;
    case Value::BOOL: return a.b == b.b;
    case Value::NUM: return a.num == b.num;  // NaN !== NaN via IEEE ==
    case Value::STR: return a.str == b.str;
    default: return false;
  }
}

const Value* fieldOf(const ttp::Player* p, const char* key) {
  if (!p) return nullptr;
  for (const auto& kv : p->fields)
    if (kv.first == key) return &kv.second;
  return nullptr;
}

Value effectOp(const char* op) {
  Value e = Value::Obj();
  e.set("op", Value::Str(op));
  return e;
}

void pushOp(Value& effects, const char* op) { effects.push(effectOp(op)); }

void pushPeerOp(Value& effects, const char* op, const PeerId& id) {
  Value e = effectOp(op);
  e.set("peerIndex", id.toValue());
  effects.push(std::move(e));
}

const char* answer(std::string& buf, Value effects) {
  Value out = Value::Obj();
  out.set("effects", std::move(effects));
  canonical_stringify_into(out, buf);
  return buf.c_str();
}

// Store the link view and tell the shell. The ONE writer of the four fields,
// so the effect and the store can never disagree.
void setLink(NetState& st, ns::LinkState state, double attempt, double max, bool button,
             Value& effects) {
  st.link = state;
  st.linkAttempt = attempt;
  st.linkMax = max;
  st.linkButton = button;
  Value e = effectOp("set-link");
  e.set("state", Value::Str(ns::key(state)));
  e.set("attempt", Value::Num(attempt));
  e.set("max", Value::Num(max));
  e.set("button", Value::Bool(button));
  effects.push(std::move(e));
}

// ---- the old shell's private methods, one each -----------------------------

// _seen: lift a dropped seat back to connected. Traffic from a seat the display
// has flagged disconnected means it is back — reached from peer_joined, from any
// peer message (a rejoining phone's HELLO) and from fastlane input. This is the
// single writer that lifts disconnection. It stamps nothing: presence is the
// relay's answer, so nothing expires on silence. The walk keeps its `nowMs`
// (ABI: ttp_net_on_seen_json) because the shells pass a clock.
void seenWalk(RoomFlow* flow, const PeerId& id, double, Value& effects) {
  if (flow->isDisconnected(id)) {
    flow->markReconnected(id);  // emits rosterchange -> the shell announces
    pushPeerOp(effects, "clear-reconnect", id);
  }
}

// The per-seat reconnect card. Its URL is the shell's (D3: the claim URL needs
// the platform's base origin), so the effect carries the seat and nothing else.
void showReconnect(const RoomFlow* flow, const PeerId& id, Value& effects) {
  const ttp::Player* p = flow->get(id);
  if (!p) return;
  Value seat = Value::Obj();
  seat.set("peerIndex", id.toValue());
  if (const Value* v = fieldOf(p, "name")) seat.set("name", *v);
  if (const Value* v = fieldOf(p, "colorIndex")) seat.set("colorIndex", *v);
  Value e = effectOp("show-reconnect");
  e.set("seat", std::move(seat));
  effects.push(std::move(e));
}

// _dropSeat: a socket gone outside the lobby (presence is the relay's answer,
// so nothing else drops a seat): keep the seat AND the car — the camera stays
// on it and a quick reconnect resumes driving — and offer the per-seat
// reconnect QR, the seat reserved until the lobby.
void dropSeatWalk(RoomFlow* flow, const PeerId& id, Value& effects) {
  pushPeerOp(effects, "close-fastlane", id);
  flow->markDisconnected(id);
  showReconnect(flow, id, effects);
}

// One timer for the whole room, only while a relay departure is pending.
// Fresh direct CONTROL moves the silence deadline within the absolute cap.
void checkDirect(int roomHandle, RoomFlow* flow, double nowMs, Value& effects, bool finish = false) {
  auto& slots = ttp_room_links(roomHandle)->slots;
  double next = 0;
  for (auto it = slots.begin(); it != slots.end();) {
    const auto& link = it->second;
    if (!link.held()) { ++it; continue; }
    if (!finish && !link.expired(nowMs)) {
      if (!next || next > link.expiresAt()) next = link.expiresAt();
      ++it;
      continue;
    }
    const PeerId id = PeerId::Num(it->first);
    // A socket that returned but didn't identify its page keeps the relay
    // seat. Only its unconfirmed direct channel expires.
    if (link.relayMissing() && flow->has(id)) dropSeatWalk(flow, id, effects);
    else pushPeerOp(effects, "close-fastlane", id);
    it = slots.erase(it);
  }
  if (next) {
    Value timer = effectOp("check-direct");
    timer.set("delayMs", Value::Num(std::ceil(next - nowMs)));
    effects.push(std::move(timer));
  }
}

bool liveDriver(const RoomFlow* flow, int sessionHandle, const PeerId& id) {
  if (flow->state() != RoomFlow::State::PLAYING && flow->state() != RoomFlow::State::COUNTDOWN)
    return false;
  const Game* game = ttp_session_engine(sessionHandle);
  bool finished = false;
  return game && game->carFinished(id, finished) && !finished && !ttp_paused(sessionHandle);
}

// The last controller leaving the lobby drops the pick (session.h's
// lobby_pick_clears). The shell performs the two ops; this only sequences them,
// clear before the redraw, so the card the redraw reads is already gone.
void clearLobbyPickIfEmpty(int roomHandle, RoomFlow* flow, bool inLobby, Value& effects) {
  const bool hasPick = !json::str_field(ttp_room_pick_value(roomHandle), "trackId").empty();
  if (!ns::lobby_pick_clears(inLobby, flow->size() == 0, hasPick)) return;
  pushOp(effects, "clear-pick");
  pushOp(effects, "render-lobby-pick");
}

// _expireSeat: free a seat for good — clear its reconnect card and drop the
// player. The relay closing the room (4001), a resync in the lobby, and the
// lobby freeing every seat still reserved.
void expireSeatWalk(RoomFlow* flow, const PeerId& id, Value& effects) {
  pushPeerOp(effects, "clear-reconnect", id);
  if (!flow->has(id)) return;
  pushPeerOp(effects, "close-fastlane", id);
  flow->removePlayer(id);  // emits rosterchange (and its last-seen stamp goes)
}

// The room is gone, so every seat goes with it: nobody carries a seat into the
// fresh room, and the playerleave each one emits forfeits its car.
void expireEverySeatWalk(int roomHandle, RoomFlow* flow, Value& effects) {
  // A fresh relay room can reuse this handle. Only a party ending clears
  // the preview cars, so the last phone can leave without resetting them.
  ttp_room_clear_demo(roomHandle);
  std::vector<PeerId> ids;
  for (const Value& p : flow->listValue().arr) ids.push_back(peerIdOf(p.find("peerIndex")));
  for (const PeerId& id : ids) expireSeatWalk(flow, id, effects);
}

// _addPeer: the seat rule is add_peer_plan's; lowestFreeSlot stays RoomFlow's,
// resolved here over the roster's colorIndex fields exactly as the shell
// scanned them. The default name is STORED (session::seat_name — see its
// comment for why that is not a D4 breach).
void addPeerWalk(RoomFlow* flow, const PeerId& id, double nowMs, Value& effects) {
  std::vector<double> used;
  const Value roster = flow->listValue();
  for (const Value& p : roster.arr)
    if (const Value* c = p.find("colorIndex"))
      if (c->type == Value::NUM) used.push_back(c->num);
  const int colorIndex = lowest_free_slot(used, protocol::MAX_PLAYERS);
  ns::AddPeerPlan plan = ns::add_peer_plan(
      flow->has(id), static_cast<double>(flow->size()), protocol::MAX_PLAYERS, colorIndex);
  if (plan.hasSeat) {
    // The number follows the colour, and a seat that took another colour kept
    // its name: no second "Player 1".
    const auto named = [&](const std::string& name) {
      for (const Value& p : roster.arr) if (json::str_field(p, "name") == name) return true;
      return false;
    };
    while (named(ns::seat_name(plan.seat))) plan.seat.nameArg++;
    // The car follows the colour too, unless somebody already drives it.
    const auto driven = [&](double car) {
      for (const Value& p : roster.arr) if (json::num_field(p, "carIndex", -1) == car) return true;
      return false;
    };
    while (driven(plan.seat.carIndex)) plan.seat.carIndex++;
    std::vector<std::pair<std::string, Value>> fields;
    fields.emplace_back("name", Value::Str(ns::seat_name(plan.seat)));
    fields.emplace_back("colorIndex", Value::Num(plan.seat.colorIndex));
    fields.emplace_back("carIndex", Value::Num(plan.seat.carIndex));
    fields.emplace_back("skinIndex", Value::Num(0));
    fields.emplace_back("ready", Value::Bool(plan.seat.ready));
    // Reserve capacity and block Start immediately. The name and car arrive
    // together in HELLO, so the preview need never show the placeholder.
    if (flow->state() == RoomFlow::State::LOBBY)
      fields.emplace_back("helloDue", Value::Num(nowMs + protocol::LIVENESS_PING_INTERVAL_MS));
    flow->addPlayer(id, fields);  // emits rosterchange -> the shell announces
  }
  if (plan.stamp) seenWalk(flow, id, nowMs, effects);
}

// A new lobby seat can offer both parts of its saved look in its first
// HELLO. Use the same guards as a tap, including the other players' colours.
bool pickCar(RoomFlow* flow, const PeerId& id, const Value& msg, bool inRace) {
  const Player* p = flow->get(id);
  if (!p) return false;
  const bool ready = json::truthy(fieldOf(p, "ready"));
  const auto state = ns::room_state_of(flow->stateName());
  const Value* car = mfind(msg, "carIndex");
  if (!ns::set_car_decision(ready, state, inRace, car, protocol::CAR_MODELS.size())) return false;
  const Value* skin = mfind(msg, "skinIndex");
  const auto& skins = protocol::CAR_SKINS[static_cast<size_t>(car->num)];
  const bool known = ns::set_car_decision(ready, state, inRace, skin, skins.size());
  flow->setField(id, "carIndex", *car);
  flow->setField(id, "skinIndex", known ? *skin : Value::Num(0));
  return true;
}

bool pickColor(RoomFlow* flow, const PeerId& id, const Value& msg, bool inRace) {
  const Player* p = flow->get(id);
  if (!p) return false;
  const Value* color = mfind(msg, "colorIndex");
  if (!color) return false;
  const bool ready = json::truthy(fieldOf(p, "ready"));
  const auto state = ns::room_state_of(flow->stateName());
  const Value* previous = fieldOf(p, "colorIndex");
  PeerId placeholder;
  std::vector<double> taken;
  for (const Value& o : flow->listValue().arr) {
    const PeerId owner = peerIdOf(o.find("peerIndex"));
    if (owner == id) continue;
    // On a display reload every phone gets a temporary colour before
    // greeting us. Let the confirmed pick win even if two colours crossed.
    if (state == ns::RoomState::LOBBY && o.has("helloDue") && previous &&
        strictEquals(*color, orUndef(o.find("colorIndex")))) {
      placeholder = owner;
    } else {
      taken.push_back(json::num_field(o, "colorIndex"));
    }
  }
  if (!ns::set_color_decision(ready, state, inRace, color, protocol::CAR_COLORS.size(), taken)) return false;
  if (!placeholder.isNull()) flow->setField(placeholder, "colorIndex", *previous);
  flow->setField(id, "colorIndex", *color);
  return true;
}

// A roster event can immediately publish the room or end an abandoned race.
// Move the car, field, points and results before any observer can see the new
// seat, and before the rest of HELLO applies the replacement's name.
void rekeySeatWalk(int roomHandle, int sessionHandle, RoomFlow* flow,
                   const PeerId& oldId, const PeerId& from, Value& effects) {
  if (!flow->rekey(oldId, from)) return;
  ttp_room_links(roomHandle)->forget(oldId);
  ttp_room_links(roomHandle)->forget(from);
  pushPeerOp(effects, "close-fastlane", oldId);
  pushPeerOp(effects, "close-fastlane", from);
  Value e = effectOp("rekey-player");
  e.set("oldId", oldId.toValue());
  e.set("newId", from.toValue());
  e.set("effects", ttp_live_rekey(sessionHandle, roomHandle, oldId, from));
  effects.push(std::move(e));
  pushPeerOp(effects, "clear-reconnect", oldId);
  pushPeerOp(effects, "clear-reconnect", from);
}

// The relay lost `room` and the race moves into a fresh one (session.h's
// move_to_fresh_room): every seat waits there as a dropped one, under an id the
// new room cannot hand out, remembering the seat its phone knew it as. The cards
// come down here, since their QRs name the dead room, and go up again on the
// relay's `created`.
void moveSeatsWalk(int roomHandle, int sessionHandle, RoomFlow* flow, const std::string& room,
                   Value& effects) {
  std::vector<double> taken;
  for (const Value& p : flow->listValue().arr) taken.push_back(p.find("peerIndex")->num);
  const std::vector<double> seats = taken;
  for (double index : seats) {
    const PeerId id = PeerId::Num(index);
    if (index >= ns::MOVED_SEAT_BASE) {  // still waiting from an earlier move
      pushPeerOp(effects, "clear-reconnect", id);
      continue;
    }
    Value last = Value::Obj();
    last.set("room", Value::Str(room));
    last.set("index", Value::Num(index));
    flow->setField(id, "lastSeat", std::move(last));
    const PeerId held = PeerId::Num(ns::moved_seat_id(taken));
    taken.push_back(held.num);
    rekeySeatWalk(roomHandle, sessionHandle, flow, id, held, effects);
    flow->markDisconnected(held);
  }
}

// A room change always invalidates every channel and receipt before the
// relay can recycle slot numbers. Keep the race under temporary seat ids
// until each driver scans the QR for the new room.
void freshRoomWalk(int roomHandle, int sessionHandle, RoomFlow* flow, NetState& st,
                   bool keep, Value& effects) {
  ttp_room_links(roomHandle)->slots.clear();
  if (keep) {
    if (st.link == ns::LinkState::CONNECTED)
      setLink(st, ns::LinkState::RECONNECTING, 0, 0, false, effects);
    moveSeatsWalk(roomHandle, sessionHandle, flow, st.roomCode, effects);
  }
  pushOp(effects, "forget-room");
  st.roomCode.clear();
  st.instance.clear();
  st.region.clear();
  st.republishAt = 0;
  if (!keep) expireEverySeatWalk(roomHandle, flow, effects);
  Value fresh = effectOp("connect-fresh");
  if (keep) fresh.set("keep", Value::Bool(true));
  effects.push(std::move(fresh));
}

bool movedSeatWaits(const RoomFlow* flow) {
  for (const Value& p : flow->listValue().arr)
    if (p.find("peerIndex")->num >= ns::MOVED_SEAT_BASE) return true;
  return false;
}

// The moved seat this phone drove in the room before, however it found the new
// one (a launcher's nearby card carries no claim).
PeerId movedSeat(RoomFlow* flow, const Value& msg) {
  const Value* last = mfind(msg, "lastSeat");
  if (!last) return PeerId::None();
  for (const Value& p : flow->listValue().arr) {
    const PeerId id = peerIdOf(p.find("peerIndex"));
    const Value* was = p.find("lastSeat");
    if (was && flow->isDisconnected(id) &&
        strictEquals(orUndef(mfind(*last, "room")), *was->find("room")) &&
        strictEquals(orUndef(mfind(*last, "index")), *was->find("index")))
      return id;
  }
  return PeerId::None();
}

// A rejoinToken names a dropped seat. It must be an integer.
PeerId claimedSeat(RoomFlow* flow, const Value* fromV, const PeerId& from, const Value& msg) {
  const Value* token = mfind(msg, "rejoinToken");
  // `hasOld`/`oldDisconnected` are asked speculatively, exactly as the shell
  // did: the plan needs them alongside the token it is about to normalize.
  double guess = 0;
  const bool hasGuess = ns::norm_index(token, &guess);
  const PeerId oldId = PeerId::Num(guess);
  const double fromNum =
      (fromV && fromV->type == Value::NUM) ? fromV->num : std::nan("");
  const ns::ClaimPlan plan =
      ns::claim_plan(fromNum, token, hasGuess && flow->has(oldId),
                     hasGuess && flow->isDisconnected(oldId));
  return plan.claim ? oldId : PeerId::None();
}

// A newcomer the seat cap refused takes over the OLDEST reserved seat — its car,
// its cell and its cup points — rather than waiting seatless with no answer.
// The relay admits a phone whenever a socket is free, and a reserved seat frees
// one, so a cap-full room with a free socket always has a reserved seat to
// give. A claim always wins: this runs only for a HELLO that claimed nothing.
// The original owner returning later finds the room full, which the relay
// tells them itself.
PeerId takeoverSeat(RoomFlow* flow, ControllerLinks& links, const PeerId& from) {
  // Only a phone the seat cap refused: the cap is add_peer_plan's to decide.
  const ns::AddPeerPlan plan = ns::add_peer_plan(
      flow->has(from), static_cast<double>(flow->size()), protocol::MAX_PLAYERS, 0);
  if (flow->has(from) || plan.hasSeat) return PeerId::None();
  PeerId fallback = PeerId::None();
  for (const Value& p : flow->listValue().arr) {   // joinedAt order: oldest first
    const PeerId id = peerIdOf(p.find("peerIndex"));
    if (flow->isDisconnected(id)) return id;
    // A newcomer can occupy the last relay slot while a driver is still
    // trying to get back. Prefer any already dropped seat before this one.
    const auto* link = links.find(id);
    if (fallback.isNull() && link && link->relayMissing()) fallback = id;
  }
  return fallback;
}

// ---- the mode pick ---------------------------------------------------------

// A 'random' pick's run length off the wire: 0 is ENDLESS, anything else is
// that many races. Host-supplied like every other field here, so it is clamped
// rather than trusted — and a pick that carries no length at all (a phone from
// before they existed) gets the default card rather than an endless run nobody
// asked for. The two numbers are the MANIFEST's (RANDOM_RACES); 0 is a legal
// length, so MAX is a ceiling and not half of a range.
double normRandomRaces(const Value* v) {
  if (v && v->type == Value::NUM && std::isfinite(v->num) &&
      std::trunc(v->num) == v->num && v->num >= 0 && v->num <= protocol::RANDOM_RACES_MAX)
    return v->num;
  return protocol::RANDOM_RACES_DEFAULT;
}

// tracks.some((t) => t.id === wanted) over the configured chooser — the
// catalogue was already handed to C++ at boot, which is what let the pick
// cross at all.
bool catalogueHasTrack(const Value* wanted) {
  const Value* tracks = g_chooser.find("tracks");
  if (!tracks || tracks->type != Value::ARR || !wanted) return false;
  for (const Value& t : tracks->arr)
    if (t.type == Value::OBJ && strictEquals(orUndef(t.find("id")), *wanted)) return true;
  return false;
}

// A locked cup locks its tracks — asked through the progression seam so a
// hacked phone cannot race the Playroom by naming an exact track. Cupless
// entries (dev surfaces) and unknown ids never lock; existence is
// catalogueHasTrack's question, not this one's.
bool chooserTrackUnlocked(const Value* wanted) {
  const Value* tracks = g_chooser.find("tracks");
  if (!tracks || tracks->type != Value::ARR || !wanted) return true;
  for (const Value& t : tracks->arr) {
    if (t.type != Value::OBJ || !strictEquals(orUndef(t.find("id")), *wanted)) continue;
    const Value* c = t.find("cup");
    return !c || c->type != Value::STR || ttp_progress_cup_unlocked(c->str);
  }
  return true;
}

// The same question by id, for the bag's dealt cards.
bool trackUnlocked(const std::string& id) {
  const Value want = Value::Str(id);
  return chooserTrackUnlocked(&want);
}

// ---- the shuffle bag ---------------------------------------------------------
// {seed, deck:[ids], cursor} behind the room handle. xorshift64* over the
// chooser's track ids, re-shuffled when the deck empties — the JS bag's rule
// ("random walks the whole catalogue before any repeat"), owned here so no
// shell carries a draw protocol. The seed is the shell's page entropy, handed
// over once at ttp_net_init_pick; an unseeded bag draws nothing, which is the
// bagless test surface's refusal.
uint64_t bagNext(uint64_t x) {
  if (!x) x = 0x9E3779B97F4A7C15ull;
  x ^= x << 13; x ^= x >> 7; x ^= x << 17;
  return x;
}

// One step of the bag, computed and NOT stored. `store` is false when the
// step refused (unseeded, or a refill that found nothing): `bag` is then the
// input unchanged and `id` is empty. A successful step's `bag` is the object
// bagDraw used to write, byte for byte — the peeks simulate a run by feeding
// each step's bag into the next and never calling ttp_room_store_bag.
struct BagStep {
  std::string id;
  Value bag;
  bool store = false;
};

std::vector<std::string> readDeck(const Value& bag) {
  std::vector<std::string> deck;
  if (const Value* d = bag.find("deck"))
    if (d->type == Value::ARR)
      for (const Value& e : d->arr) if (e.type == Value::STR) deck.push_back(e.str);
  return deck;
}

size_t readCursor(const Value& bag) {
  const Value* curV = bag.find("cursor");
  return (curV && curV->type == Value::NUM && curV->num >= 0) ? (size_t)curV->num : 0;
}

BagStep stepGlobal(Value bag) {
  BagStep s;
  const Value* seedV = bag.find("seed");
  if (!seedV || seedV->type != Value::NUM) {
    s.bag = std::move(bag);
    return s;
  }
  uint64_t rng = (uint64_t)seedV->num;
  std::vector<std::string> deck = readDeck(bag);
  size_t cursor = readCursor(bag);
  // A lock can close mid-deck (AirConsole's last Hero leaving), so a dealt
  // card whose cup is locked now is passed over rather than raced.
  while (cursor < deck.size() && !trackUnlocked(deck[cursor])) ++cursor;
  if (cursor >= deck.size()) {
    deck.clear();
    // The refill is the ONE place the deck is populated, so filtering the lock
    // here excludes locked cups' tracks from every global draw. A deck dealt
    // before an unlock keeps its remaining cards — the no-repeat walk finishes
    // before the wider world joins the next shuffle.
    if (const Value* tracks = g_chooser.find("tracks"))
      if (tracks->type == Value::ARR)
        for (const Value& t : tracks->arr) {
          if (t.type != Value::OBJ) continue;
          const Value* c = t.find("cup");
          if (c && c->type == Value::STR && !ttp_progress_cup_unlocked(c->str)) continue;
          if (const Value* id = t.find("id"))
            if (id->type == Value::STR) deck.push_back(id->str);
        }
    for (size_t i = deck.size(); i > 1; --i) {
      rng = bagNext(rng);
      std::swap(deck[i - 1], deck[rng % i]);
    }
    cursor = 0;
  }
  if (deck.empty()) {
    s.bag = std::move(bag);
    return s;
  }
  s.id = deck[cursor++];
  Value nb = Value::Obj();
  // The advanced rng becomes the next seed; 32 bits keeps the double exact.
  nb.set("seed", Value::Num((double)(bagNext(rng) & 0xFFFFFFFFull)));
  Value dv = Value::Arr();
  for (const std::string& id : deck) dv.push(Value::Str(id));
  nb.set("deck", std::move(dv));
  nb.set("cursor", Value::Num((double)cursor));
  s.bag = std::move(nb);
  s.store = true;
  return s;
}

std::string bagDraw(int roomHandle) {
  BagStep s = stepGlobal(ttp_room_bag_value(roomHandle));
  if (s.store) ttp_room_store_bag(roomHandle, std::move(s.bag));
  return s.id;
}

// The chooser's UNLOCKED cup ids, first-appearance order — which IS difficulty
// order, the catalogue being cups-order flattened. Cupless tracks contribute
// nothing, and a locked cup is invisible here: the tour's cup count (and so
// its race count) falls straight out of this list.
std::vector<std::string> chooserCups() {
  std::vector<std::string> cups;
  const Value* tracks = g_chooser.find("tracks");
  if (tracks && tracks->type == Value::ARR) {
    for (const Value& t : tracks->arr) {
      if (t.type != Value::OBJ) continue;
      const Value* c = t.find("cup");
      if (!c || c->type != Value::STR) continue;
      if (!ttp_progress_cup_unlocked(c->str)) continue;
      bool seen = false;
      for (const std::string& s : cups) if (s == c->str) { seen = true; break; }
      if (!seen) cups.push_back(c->str);
    }
  }
  return cups;
}

// A draw RESTRICTED to one cup, for the World Tour: a uniform pick over the
// cup's own tracks off the bag's rng. It advances the seed exactly like
// bagDraw but leaves the deck/cursor alone — the whole-catalogue
// no-repeat-walk is the global draw's rule, and a four-track cup has no walk
// worth keeping. Same refusal as bagDraw: an unseeded bag draws nothing.
// Rebuilt rather than mutated: deck is copied only when it was an array and
// cursor only when it was a number, so a cup draw does not invent keys the
// stored bag did not have. Value::set replaces, which is why the seed can be
// written on the new object without a stale twin.
BagStep stepCup(Value bag, const std::string& cupId) {
  BagStep s;
  const Value* seedV = bag.find("seed");
  if (!seedV || seedV->type != Value::NUM) {
    s.bag = std::move(bag);
    return s;
  }
  std::vector<std::string> pool;
  if (const Value* tracks = g_chooser.find("tracks"))
    if (tracks->type == Value::ARR)
      for (const Value& t : tracks->arr) {
        if (t.type != Value::OBJ) continue;
        const Value* c = t.find("cup");
        if (!c || c->type != Value::STR || c->str != cupId) continue;
        if (const Value* id = t.find("id"))
          if (id->type == Value::STR) pool.push_back(id->str);
      }
  if (pool.empty()) {
    s.bag = std::move(bag);
    return s;
  }
  const uint64_t rng = bagNext((uint64_t)seedV->num);
  s.id = pool[rng % pool.size()];
  Value nb = Value::Obj();
  nb.set("seed", Value::Num((double)(bagNext(rng) & 0xFFFFFFFFull)));
  if (const Value* d = bag.find("deck"))
    if (d->type == Value::ARR) {
      Value dv = Value::Arr();
      for (const Value& e : d->arr) if (e.type == Value::STR) dv.push(Value::Str(e.str));
      nb.set("deck", std::move(dv));
    }
  if (const Value* curV = bag.find("cursor"))
    if (curV->type == Value::NUM) nb.set("cursor", Value::Num(curV->num));
  s.bag = std::move(nb);
  s.store = true;
  return s;
}

std::string bagDrawCup(int roomHandle, const std::string& cupId) {
  BagStep s = stepCup(ttp_room_bag_value(roomHandle), cupId);
  if (s.store) ttp_room_store_bag(roomHandle, std::move(s.bag));
  return s.id;
}

// The catalogue is in CUPS order, so a cup's first entry is its race 1.
const Value* firstCupTrackId(const Value* cupId) {
  const Value* tracks = g_chooser.find("tracks");
  if (!tracks || tracks->type != Value::ARR) return nullptr;
  for (const Value& t : tracks->arr)
    if (t.type == Value::OBJ && strictEquals(orUndef(t.find("cup")), orUndef(cupId)))
      return t.find("id");
  return nullptr;
}

// Adopt a new pick: STORE it (ttp_room.h's slot is the one copy — no set-pick
// effect hands it back to a shell anymore), then publish — the frame reads the
// pick just stored — then swap the preview.
void storePickAndPush(int roomHandle, Value& effects, Value mode, Value cupId,
                      double randomRaces, Value trackId) {
  if (trackId.type == Value::UNDEF) trackId = Value::Null();
  ttp_room_store_pick(roomHandle, makePick(std::move(mode), std::move(cupId), randomRaces,
                                           trackId, storedHasBag(roomHandle)));
  pushOp(effects, "publish");
  Value tc = effectOp("track-change");
  tc.set("trackId", std::move(trackId));
  effects.push(std::move(tc));
}

// _applyMode: the host's lobby pick — exact track, a cup (Grand Prix), a
// random draw, or the World Tour. Validates, resolves the concrete trackId,
// and answers the publish + preview swap. Same-pick taps no-op EXCEPT the
// random family (random/tour), where EVERY accepted message deals a fresh
// draw. Returns true when a draw is needed and none was supplied — for
// "tour" the caller must supply a FIRST-CUP draw (bagDrawCup), not a
// whole-catalogue one.
bool selectModeWalk(int roomHandle, const PeerId& from, const Value& msg,
                    const Value* drawnTrack, Value& effects) {
  RoomFlow* flow = ttp_room_flow(roomHandle);
  if (!flow) return false;
  if (!(from == flow->host()) || flow->state() != RoomFlow::State::LOBBY) return false;
  const Value pick = ttp_room_pick_value(roomHandle);
  const Value* modeV = mfind(msg, "mode");
  const std::string mode = (modeV && modeV->type == Value::STR) ? modeV->str : "";
  const Value* curModeV = mfind(pick, "mode");
  const std::string curMode = (curModeV && curModeV->type == Value::STR) ? curModeV->str : "";
  if (mode == "track") {
    const Value* tid = mfind(msg, "trackId");
    if (!catalogueHasTrack(tid)) return false;
    // The lock is enforced HERE, on the authority — the phone's grey-out is UX.
    if (!chooserTrackUnlocked(tid)) return false;
    if (curMode == "track" && strictEquals(orUndef(tid), orUndef(mfind(pick, "trackId"))))
      return false;
    storePickAndPush(roomHandle, effects, Value::Str(mode), Value::Null(), 0, orUndef(tid));
  } else if (mode == "cup") {
    const Value* cupId = mfind(msg, "cupId");
    if (cupId && cupId->type == Value::STR && !ttp_progress_cup_unlocked(cupId->str))
      return false;   // same silent refusal as an unknown cup
    const Value* first = firstCupTrackId(cupId);
    if (!first) return false;
    if (curMode == "cup" && strictEquals(orUndef(cupId), orUndef(mfind(pick, "cupId"))))
      return false;
    storePickAndPush(roomHandle, effects, Value::Str(mode), orUndef(cupId), 0, *first);
  } else if (mode == "random") {
    // A bagless shell (test surfaces) refuses random outright — the old
    // shell's `if (!drawRandomTrack) return` gate.
    if (!json::truthy(mfind(pick, "hasBag"))) return false;
    const double randomRaces = normRandomRaces(mfind(msg, "randomRaces"));
    // EVERY accepted random tap draws — a length change included. (The
    // keep-the-draw-on-length-change rule retired 2026-07-31: the card shows
    // no tracks any more, so a fresh draw no longer reads as the length
    // button having picked a circuit.)
    if (drawnTrack) storePickAndPush(roomHandle, effects, Value::Str(mode), Value::Null(),
                                     randomRaces, *drawnTrack);
    else return true;  // needDraw: the bag is the shell's
  } else if (mode == "tour") {
    // The World Tour: one draw per cup, raced in cup order. The pick carries
    // race 1's draw (the FIRST cup's — the caller restricts the supplied draw
    // to it) and stores the cup count as randomRaces, which is what makes
    // drawsNeeded's shared everything-past-race-1 formula hold at Start.
    // Every accepted tour message draws afresh, a re-tap included.
    if (!ttp_progress_tour_unlocked()) return false;   // the platform paywall
    if (!json::truthy(mfind(pick, "hasBag"))) return false;
    const std::vector<std::string> cups = chooserCups();
    if (cups.empty()) return false;   // a cupless catalogue has nothing to tour
    if (drawnTrack) storePickAndPush(roomHandle, effects, Value::Str(mode), Value::Null(),
                                     static_cast<double>(cups.size()), *drawnTrack);
    else return true;  // needDraw
  }
  return false;
}

}  // namespace

// ---- the walk ABI bodies ---------------------------------------------------

void ttp_net_restore_room(int roomHandle, const char* code, const char* instance) {
  NetState& st = netStateOf(roomHandle);
  st.roomCode = strOr(code);
  st.instance = strOr(instance);
  st.region.clear();
}

const char* ttp_net_on_open_json(int roomHandle) {
  NetState& st = netStateOf(roomHandle);
  Value effects = Value::Arr();
  if (!st.roomCode.empty()) {
    Value e = effectOp("join-room");
    e.set("room", Value::Str(st.roomCode));
    effects.push(std::move(e));
  } else {
    Value e = effectOp("create-room");
    // +1 for the display itself.
    e.set("maxClients", Value::Num(protocol::MAX_PLAYERS + 1));
    effects.push(std::move(e));
  }
  // A socket that opens but never gets a created/joined answer (relay rejected
  // the create, reply lost) would otherwise hang forever — no close event ever
  // fires. The watchdog counts it as a failed attempt so the normal
  // backoff/retry path runs. Cleared by created/joined; the close walk clears
  // it too so a socket already in backoff can't be double-failed.
  Value w = effectOp("arm-create-watchdog");
  w.set("delayMs", Value::Num(protocol::LIVENESS_CREATE_TIMEOUT_MS));
  effects.push(std::move(w));
  return answer(g_bufOpen, std::move(effects));
}

const char* ttp_net_create_timeout_json(int roomHandle) {
  Value effects = Value::Arr();
  if (!netStateOf(roomHandle).inRoom) pushOp(effects, "fail-attempt");
  return answer(g_bufCreateTimeout, std::move(effects));
}

const char* ttp_net_on_protocol_json(int roomHandle, int sessionHandle, const char* type,
                                     const char* msgJson, double nowMs) {
  RoomFlow* flow = ttp_room_flow(roomHandle);
  NetState& st = netStateOf(roomHandle);
  Value effects = Value::Arr();
  if (!flow) return answer(g_bufProtocol, std::move(effects));
  auto& links = *ttp_room_links(roomHandle);
  const std::string t = strOr(type);
  const Value msg = json::parse_or(msgJson, Value::Obj());

  // A room identity was answered: adopt it, persist it, start the clock, tell
  // the shell. The heartbeat's in-flight flag resets HERE, before the shell's
  // start-liveness timer guard can matter: a heartbeat left in flight by a
  // dropped socket must not survive into the fresh connection, or the first
  // tick would read it as overdue and force-reconnect the link that just
  // recovered.
  const auto adoptRoom = [&]() {
    st.inRoom = true;
    st.away = false;
    Value s = effectOp("save-room");
    s.set("room", Value::Str(st.roomCode));
    s.set("instance", st.instance.empty() ? Value::Null() : Value::Str(st.instance));
    effects.push(std::move(s));
    st.hbPending = false;
    pushOp(effects, "start-liveness");
    // The overlay comes down HERE, on the relay's answer, never on the raw
    // socket open: a dial that opens and is then refused would flash the
    // lobby between two overlays. Only on a change, so the common case's
    // effect list is exactly what it always was.
    if (st.link != ns::LinkState::CONNECTED)
      setLink(st, ns::LinkState::CONNECTED, 0, 0, false, effects);
    Value r = effectOp("room-ready");
    r.set("room", Value::Str(st.roomCode));
    r.set("instance", st.instance.empty() ? Value::Null() : Value::Str(st.instance));
    effects.push(std::move(r));
  };

  if (t == "created") {
    links.slots.clear();
    pushOp(effects, "clear-create-timer");
    const Value* room = mfind(msg, "room");
    st.roomCode = (room && room->type == Value::STR) ? room->str : "";
    const Value* inst = mfind(msg, "instance");
    // msg.instance || null — an empty string is the falsy no-shard case.
    st.instance = (json::truthy(inst) && inst->type == Value::STR) ? inst->str : "";
    const Value* region = mfind(msg, "region");
    st.region = (region && region->type == Value::STR) ? region->str : "";
    if (!st.instance.empty()) {
      Value e = effectOp("pin-instance");
      e.set("room", Value::Str(st.roomCode));
      e.set("instance", Value::Str(st.instance));
      effects.push(std::move(e));
    }
    // Refused creates count against the budget, and the next outage gets a full one.
    pushOp(effects, "reset-reconnect-count");
    adoptRoom();
    // Seats already here moved in from a room the relay lost: their cards, now
    // that there is a room for the QRs to name.
    for (const Value& p : flow->listValue().arr) {
      showReconnect(flow, peerIdOf(p.find("peerIndex")), effects);
      st.rejoinUntil = nowMs + protocol::LIVENESS_MOVED_ROOM_HOLD_MS;
      flow->resetGrace();
    }
  } else if (t == "joined") {
    // Display reconnected to an existing room (in-session or after a reload).
    pushOp(effects, "clear-create-timer");
    // Only slot 0 hosts. Any other means our room is gone and its code belongs to
    // another party, which must hear nothing from us.
    const Value* index = mfind(msg, "index");
    if (!index || index->type != Value::NUM || index->num != 0) {
      freshRoomWalk(roomHandle, sessionHandle, flow, st,
                    ns::move_to_fresh_room(st.away, ns::room_state_of(flow->stateName())), effects);
      return answer(g_bufProtocol, std::move(effects));
    }
    const Value* room = mfind(msg, "room");
    st.roomCode = (room && room->type == Value::STR) ? room->str : "";
    // Reconciliation after a reload, a reconnect or a background: peers it
    // knows that we don't are seated with placeholder identities, and seats it
    // no longer knows went while we were away, so they go as a peer_left would
    // have taken them (freed in the lobby, reserved mid-game with a reconnect
    // QR). The set logic is resync_plan's; both halves are performed here.
    std::vector<double> rosterIds;
    {
      const Value roster = flow->listValue();
      for (const Value& p : roster.arr)
        if (const Value* id = p.find("peerIndex"))
          if (id->type == Value::NUM) rosterIds.push_back(id->num);
    }
    std::vector<double> relayPeers;
    if (const Value* peers = mfind(msg, "peers"))
      if (peers->type == Value::ARR)
        for (const Value& e : peers->arr)
          if (e.type == Value::NUM) relayPeers.push_back(e.num);
    // While the display was away a driver may have rejoined without our
    // seeing peer_joined. The roster confirms presence, HELLO confirms the
    // page. Don't let an old channel steer or drop a now-occupied slot.
    for (double id : relayPeers) {
      if (auto* link = links.find(PeerId::Num(id)); link && link->held())
        link->awaitingHello = true;
    }
    const ns::ResyncPlan plan = ns::resync_plan(rosterIds, relayPeers);
    const bool free = ns::presence_action(ns::room_state_of(flow->stateName())) ==
                      ns::PresenceAction::FREE;
    if (free && !plan.expire.empty()) ttp_live_remember_demo_cars(roomHandle);
    for (double id : plan.expire) {
      // Rejoining the same room must not shorten a live driver's existing
      // grace period. Its original deadline still applies.
      const auto* link = links.find(PeerId::Num(id));
      if (!free && link && link->relayMissing() && !link->expired(nowMs)) continue;
      links.forget(PeerId::Num(id));
      if (free) expireSeatWalk(flow, PeerId::Num(id), effects);
      else dropSeatWalk(flow, PeerId::Num(id), effects);
    }
    for (double idx : plan.add) addPeerWalk(flow, PeerId::Num(idx), nowMs, effects);
    // Overwrite the snapshot retained from before the reload: this fresh flow
    // is now the authority, so the live push clears every phone's reconnect
    // overlay and the next joiner isn't replayed the old roster. Each phone
    // also re-HELLOs when it sees the display return.
    if (plan.publish) pushOp(effects, "publish");
    pushOp(effects, "reset-reconnect-count");
    adoptRoom();
  } else if (t == "peer_joined") {
    // While moved seats wait, a new peer is most likely the owner of one. Its HELLO
    // says which, and seats it if none: a placeholder until then would be given a
    // car of its own if the cup's next race started in between.
    const PeerId id = peerIdOf(mfind(msg, "index"));
    // The slot may now belong to a different page. Only its HELLO can
    // confirm that the old direct channel belongs to the returning driver.
    if (auto* link = links.find(id); link && link->held()) link->awaitingHello = true;
    if (flow->has(id) || !movedSeatWaits(flow)) addPeerWalk(flow, id, nowMs, effects);
  } else if (t == "peer_left") {
    const PeerId id = peerIdOf(mfind(msg, "index"));
    if (flow->has(id)) {
      auto* link = links.find(id);
      if (link && liveDriver(flow, sessionHandle, id) && link->hold(nowMs)) {
        checkDirect(roomHandle, flow, nowMs, effects);
        return answer(g_bufProtocol, std::move(effects));
      }
      links.forget(id);
      pushPeerOp(effects, "close-fastlane", id);
      // In the lobby a drop is forgiving — just free the seat (the lobby's own
      // join QR covers coming back). Mid-game keep the seat AND the player's
      // car running, and offer a reconnect QR for that exact seat.
      if (ns::presence_action(ns::room_state_of(flow->stateName())) ==
          ns::PresenceAction::FREE) {
        ttp_live_remember_demo_cars(roomHandle);
        flow->removePlayer(id);
        clearLobbyPickIfEmpty(roomHandle, flow, true, effects);
      } else {
        dropSeatWalk(flow, id, effects);
      }
    }
  } else if (t == "error") {
    // A join refused by name while we hold a room code means the room is gone ("Room
    // not found": the relay expired it while this display was closed, asleep or
    // in the background) or lost to us ("Room is full": a newcomer took the
    // socket we freed). The phones got their 4001 or are in a room we cannot
    // reach. Mid-game the party moves (move_to_fresh_room), and `keep` tells a
    // shell to leave the race standing. Otherwise it ends exactly as a closed
    // room does: forget, expire every seat, dial fresh. A cold boot's
    // crash-recovery join has no seats yet, so there it is forget-and-dial.
    const std::string message = json::str_field(msg, "message");
    const bool gone = message == "Room not found" || message == "Room is full";
    if (st.inRoom) {
      // The relay may have dropped our heartbeat, but it did answer.
      if (message == "Server busy") st.hbPending = false;
      if (message == "Server busy" && st.republishAt == 0) {
        st.busyMs = std::clamp(st.busyMs * 2, BUSY_RETRY_MS, BUSY_RETRY_MAX_MS);
        st.republishAt = nowMs + st.busyMs;
      }
    } else if (gone && !st.roomCode.empty()) {
      const bool keep =
          ns::move_to_fresh_room(st.away, ns::room_state_of(flow->stateName()));
      freshRoomWalk(roomHandle, sessionHandle, flow, st, keep, effects);
    } else {
      // Refused for now ("Server full"), or the CREATE was rejected (bad url
      // template, server error): write the attempt off and let the normal
      // backoff retry it.
      pushOp(effects, "fail-attempt");
    }
  }
  return answer(g_bufProtocol, std::move(effects));
}

const char* ttp_net_on_close_json(int roomHandle, int roomClosed, int replaced, double attempt,
                                  double maxAttempts, int sessionHandle) {
  RoomFlow* flow = ttp_room_flow(roomHandle);
  NetState& st = netStateOf(roomHandle);
  const bool wasInRoom = st.inRoom;
  st.inRoom = false;
  Value effects = Value::Arr();
  pushOp(effects, "clear-create-timer");
  if (replaced) {
    // Another display has the room now. A reload must not take it back.
    st.roomCode.clear();
    st.instance.clear();
    pushOp(effects, "forget-room");
  }
  // What this close means for the viewer — the rule is session.h's. The
  // attempt and the cap are the kit's own counters, handed through untouched
  // so the overlay's "Attempt N of M" is the budget that is actually running.
  {
    const ns::LinkPlan plan = ns::link_after_close(replaced != 0, roomClosed != 0, attempt,
                                                   maxAttempts);
    if (plan.change) setLink(st, plan.state, attempt, maxAttempts, plan.button, effects);
  }
  // A dial of the shard failed, not just the link we had. A relay that is restarting or replaced
  // refuses its pin for as long as it is gone, so ask by the room code: any other
  // machine answers for it, and says at once when the room died with it.
  if (!roomClosed && !replaced && !wasInRoom && !st.instance.empty()) {
    st.instance.clear();
    Value e = effectOp("pin-instance");
    e.set("room", Value::Str(st.roomCode));
    e.set("instance", Value::Null());
    effects.push(std::move(e));
  }
  // An unexpected 4001 mid-race is the same loss as a refused rejoin.
  // End party already returned to the lobby and has no race to preserve.
  if (roomClosed && flow) {
    const bool keep = sessionHandle && !st.roomCode.empty() &&
        ns::move_to_fresh_room(st.away, ns::room_state_of(flow->stateName()));
    freshRoomWalk(roomHandle, sessionHandle, flow, st, keep, effects);
  }
  return answer(g_bufClose, std::move(effects));
}

const char* ttp_net_check_direct_json(int roomHandle, double nowMs) {
  Value effects = Value::Arr();
  if (auto* flow = ttp_room_flow(roomHandle)) checkDirect(roomHandle, flow, nowMs, effects);
  return answer(g_bufDirect, std::move(effects));
}

const char* ttp_net_on_background_json(int roomHandle) {
  NetState& st = netStateOf(roomHandle);
  Value effects = Value::Arr();
  // The room code stays, so the return's open walk JOINS it and the
  // joined walk resyncs. The link reads exactly as a plain close's does, which
  // is what freezes a live race now — before the first frame back — and what
  // the relay's joined thaws.
  st.inRoom = false;
  st.away = true;
  pushOp(effects, "detach-socket");
  const ns::LinkPlan plan = ns::link_after_close(false, false, 0, 0);
  if (plan.change) setLink(st, plan.state, 0, 0, plan.button, effects);
  return answer(g_bufBackground, std::move(effects));
}

int ttp_net_link_overlay(int roomHandle, const char* screen) {
  const RoomFlow* flow = ttp_room_flow(roomHandle);
  return ns::link_overlay(netStateOf(roomHandle).link, strOr(screen), flow ? flow->size() : 0) ? 1
                                                                                               : 0;
}

int ttp_net_keep_awake(int roomHandle) {
  const RoomFlow* flow = ttp_room_flow(roomHandle);
  return ns::keep_screen_awake(flow ? flow->size() : 0) ? 1 : 0;
}

const char* ttp_net_on_peer_message_json(int roomHandle, int sessionHandle,
                                         const char* fromJson, const char* msgJson,
                                         int isSignal, double nowMs) {
  RoomFlow* flow = ttp_room_flow(roomHandle);
  NetState& st = netStateOf(roomHandle);
  Value effects = Value::Arr();
  if (!flow) return answer(g_bufPeerMsg, std::move(effects));
  const Value fromV = json::parse_or(fromJson, Value::Null());
  const Value msg = json::parse_or(msgJson, Value::Obj());
  const Value* typeV = mfind(msg, "type");
  const std::string type = (typeV && typeV->type == Value::STR) ? typeV->str : "";

  // Slot 0 is US: the only thing that can arrive from it is our own relayed
  // echo, which is how the self-heartbeat closes its loop.
  const double fromNum = fromV.type == Value::NUM ? fromV.num : std::nan("");
  const ns::InboundRoute route = ns::inbound_route(fromNum, type);
  if (route != ns::InboundRoute::PEER) {
    if (route == ns::InboundRoute::SELF_HEARTBEAT) st.hbPending = false;
    return answer(g_bufPeerMsg, std::move(effects));
  }

  // ANY traffic from a peer — app message or RTC signal — says a seat the
  // display had dropped is back, so the lift runs before the type is read.
  const PeerId from = peerIdOf(&fromV);
  auto& links = *ttp_room_links(roomHandle);
  seenWalk(flow, from, nowMs, effects);
  if (isSignal) return answer(g_bufPeerMsg, std::move(effects));

  const ns::RoomState roomState = ns::room_state_of(flow->stateName());
  const auto action = ns::message_action(type);
  switch (action) {
    case ns::MessageAction::HELLO: {
      // A cross-device rejoin claims its dropped seat first, so the snapshot
      // published below reflects the restored identity (livery/car/host) — not
      // the throwaway placeholder slot the relay just handed this connection.
      PeerId claimedOld = claimedSeat(flow, &fromV, from, msg);
      if (claimedOld.isNull()) claimedOld = movedSeat(flow, msg);
      // Neither, and the seat cap refused this phone: take a reserved seat.
      if (claimedOld.isNull()) claimedOld = takeoverSeat(flow, links, from);
      if (!claimedOld.isNull()) {
        // A re-HELLO from an existing driver must never merge two live cars.
        const Game* game = ttp_session_engine(sessionHandle);
        if (!game || !game->hasCar(from))
          rekeySeatWalk(roomHandle, sessionHandle, flow, claimedOld, from, effects);
      }
      // A HELLO from a peer we never seated (the relay knows them, we don't —
      // e.g. this tab reloaded and missed their peer_joined): seat them now.
      // Whether the seat EXISTED is also what tells a rename from a first
      // hello: a fresh seat's placeholder name is always "changed" by the one
      // the HELLO carries, and that is a join.
      const bool seated = flow->has(from);
      if (!seated) addPeerWalk(flow, from, nowMs, effects);
      const ttp::Player* p = flow->get(from);
      if (p && from.kind == PeerId::NUM) {
        const Value* key = mfind(msg, "driveId");
        const auto page = key && key->type == Value::STR && key->str.size() <= 64
                              ? key->str : std::string();
        if (links.slots[from.num].hello(page, nowMs))
          pushPeerOp(effects, "close-fastlane", from);
      }
      if (p && json::truthy(fieldOf(p, "helloDue"))) {
        flow->setField(from, "helloDue", Value());
        const Value* look = mfind(msg, "look");
        if (look && roomState == ns::RoomState::LOBBY && claimedOld.isNull()) {
          pickCar(flow, from, *look, false);
          pickColor(flow, from, *look, false);
        }
      }
      const Value* nameV = mfind(msg, "name");
      if (p && json::truthy(nameV)) {
        const std::string name = ns::clean_name_json(canonical_stringify(*nameV));
        const Value* cur = fieldOf(p, "name");
        const bool renamed =
            seated && !(cur && cur->type == Value::STR && cur->str == name);
        flow->setField(from, "name", Value::Str(name));
        if (renamed) {
          // A race freezes field-row copies of the name at launch; repair the
          // room-retained field here so every later standings board tells the
          // new name without a shell curating rows.
          Value f = ttp_room_field_value(roomHandle);
          if (f.type == Value::ARR) {
            for (Value& row : f.arr) {
              const Value* pid = row.find("peerIndex");
              if (pid && strictEquals(*pid, from.toValue())) row.set("name", Value::Str(name));
            }
            ttp_room_store_field(roomHandle, std::move(f));
          }
          // The board ALREADY OUT carries the old name too, and the field only
          // reaches a phone on the board's next compose — mid-race the next car
          // to cross, on the podium never. So PATCH the retained board's rows
          // (the `announce` below republishes it).
          //
          // Patched, NOT recomposed, for two reasons. A recompose would pick up
          // whatever the roster did since the board went out, so the re-push
          // would differ in more than the name; and this walk holds no
          // intermission budget, so it would silently re-price the board's cup
          // chip — dropping the web's __intermissionMs E2E override in the
          // process. Late-joiner rows are patched by the same loop: their name
          // came off the roster, and it is the roster that just moved.
          Value board = ttp_room_board_value(roomHandle);
          const Value* order = board.type == Value::OBJ ? board.find("order") : nullptr;
          if (order && order->type == Value::ARR) {
            Value rows = *order;
            for (Value& row : rows.arr) {
              const Value* pid = row.find("playerId");
              if (pid && strictEquals(*pid, from.toValue())) row.set("name", Value::Str(name));
            }
            board.set("order", std::move(rows));
            ttp_room_store_board(roomHandle, std::move(board));
          }
          Value e = effectOp("player-renamed");
          e.set("peerIndex", from.toValue());
          e.set("name", Value::Str(name));
          effects.push(std::move(e));
        }
      }
      // The one unicast reply: the chooser content, unless the phone already
      // holds this revision (a rename, a re-HELLO). It goes BEFORE the announce,
      // so the snapshot that seats a new phone finds its picker filled. A HELLO
      // with no rev (an older controller) is answered too, and harmlessly: that
      // phone ignores the type and reads a snapshot with no chooser in it.
      if (!strictEquals(orUndef(mfind(msg, "chooserRev")), Value::Num(g_chooserRev))) {
        Value e = effectOp("send-to");
        e.set("to", fromV);
        e.set("data", ns::chooser_message(g_chooser, g_chooserRev));
        effects.push(std::move(e));
      }
      // Everything else the phone recovers from the retained room snapshot
      // (announce republishes it, and the relay replayed it right after
      // `joined`). welcome-item only relights the per-owner ITEM,
      // and only when the live race holds this seat's car — the predicate the
      // shell used to answer through its inRace callback.
      const bool resetActions = strictEquals(orUndef(mfind(msg, "resetActions")), Value::Bool(true));
      if (ttp_session_attach_controller(sessionHandle, from, resetActions))
        pushPeerOp(effects, "welcome-item", from);
      pushOp(effects, "announce");
      break;
    }
    case ns::MessageAction::SET_CAR:
    case ns::MessageAction::SET_PAINT: {
      const Game* game = ttp_session_engine(sessionHandle);
      const bool inRace = game && game->hasCar(from);
      if (action == ns::MessageAction::SET_CAR ? pickCar(flow, from, msg, inRace)
                                                : pickColor(flow, from, msg, inRace)) {
        flow->setField(from, "helloDue", Value());
        pushOp(effects, "announce");
      }
      break;
    }
    case ns::MessageAction::SET_READY: {
      // Readiness toggle. Stored on the player record and echoed to every
      // phone via LOBBY_UPDATE; the game layer requires every non-host player
      // ready before honouring the host's START_GAME.
      const ttp::Player* p = flow->get(from);
      if (!p) break;
      const bool want = json::truthy(mfind(msg, "ready"));
      if (ns::set_ready_decision(from == flow->host(), roomState, want,
                                 json::truthy(fieldOf(p, "ready")))) {
        flow->setField(from, "ready", Value::Bool(want));
        flow->setField(from, "helloDue", Value());
        pushOp(effects, "announce");
      }
      break;
    }
    case ns::MessageAction::SELECT_MODE: {
      // A random pick that needs a draw takes it from the room's own bag and
      // completes in the same walk — the needDraw round trip died with the
      // shell-side bag. The tour's preview is race 1, so its draw comes from
      // the FIRST cup only.
      if (selectModeWalk(roomHandle, from, msg, nullptr, effects)) {
        const Value* modeV = mfind(msg, "mode");
        std::string drawn;
        if (modeV && modeV->type == Value::STR && modeV->str == "tour") {
          const std::vector<std::string> cups = chooserCups();
          if (!cups.empty()) drawn = bagDrawCup(roomHandle, cups[0]);
        } else {
          drawn = bagDraw(roomHandle);
        }
        if (!drawn.empty()) {
          const Value d = Value::Str(drawn);
          selectModeWalk(roomHandle, from, msg, &d, effects);
        }
      }
      return answer(g_bufPeerMsg, std::move(effects));
    }
    case ns::MessageAction::PING: {
      // The PONG is COMPOSED here — type off the manifest, `t` echoed verbatim
      // (absent stays absent) — so three shells cannot each spell it.
      Value data = Value::Obj();
      data.set("type", Value::Str(protocol::msg("PONG")));
      if (const Value* tv = mfind(msg, "t")) data.set("t", *tv);
      if (auto* link = links.find(from); link && link->relaySeq > 0)
        data.set("ack", Value::Num(link->relaySeq));
      Value e = effectOp("send-to");
      e.set("to", fromV);
      e.set("data", std::move(data));
      effects.push(std::move(e));
      break;
    }
    case ns::MessageAction::GAME:
      if (type == protocol::msg("CONTROL") && from.kind == PeerId::NUM && flow->has(from) &&
          !links.slots[from.num].receiveRelay(mfind(msg, "seq"))) break;
      // START_GAME / control / etc. — hand to the game layer. The shell still
      // holds from/data, so the effect carries nothing.
      pushOp(effects, "game-message");
      break;
  }
  return answer(g_bufPeerMsg, std::move(effects));
}


const char* ttp_net_set_track_json(int roomHandle, const char* trackId) {
  RoomFlow* flow = ttp_room_flow(roomHandle);
  Value effects = Value::Arr();
  if (!flow) return answer(g_bufSetTrack, std::move(effects));
  const Value pick = ttp_room_pick_value(roomHandle);
  const Value tid = Value::Str(strOr(trackId));
  // Single writer with the mode pick, so trackId always flows out the same way
  // (store + publish + preview swap). Mode/cup/length ride through as they
  // are: the series engine advancing a cup, or the lobby re-drawing a random
  // pick, changes the TRACK and nothing else.
  if (!catalogueHasTrack(&tid)) return answer(g_bufSetTrack, std::move(effects));
  if (strictEquals(tid, orUndef(mfind(pick, "trackId"))))
    return answer(g_bufSetTrack, std::move(effects));
  const Value* curModeV = mfind(pick, "mode");
  const Value* curCup = mfind(pick, "cupId");
  const Value* curRR = mfind(pick, "randomRaces");
  storePickAndPush(roomHandle, effects,
                   curModeV ? *curModeV : Value::Null(),
                   curCup ? *curCup : Value::Null(),
                   (curRR && curRR->type == Value::NUM) ? curRR->num : 0, tid);
  return answer(g_bufSetTrack, std::move(effects));
}

void ttp_net_init_pick(int roomHandle, const char* defaultTrackIdOrNull, int hasBag,
                       double bagSeed) {
  // DisplayNet's constructor rule: a default track preselects mode "track".
  const bool hasDefault = defaultTrackIdOrNull && *defaultTrackIdOrNull;
  ttp_room_store_pick(roomHandle,
      makePick(hasDefault ? Value::Str("track") : Value::Null(), Value::Null(), 0,
               hasDefault ? Value::Str(defaultTrackIdOrNull) : Value::Null(),
               Value::Bool(hasBag != 0)));
  // Seed the room's shuffle bag with the shell's page entropy. hasBag 0 leaves
  // it unseeded — the bagless test surface's refusal, same gate as ever.
  if (hasBag) {
    Value bag = Value::Obj();
    bag.set("seed", Value::Num(bagSeed));
    ttp_room_store_bag(roomHandle, std::move(bag));
  }
}

void ttp_net_clear_pick(int roomHandle) {
  // End party -> fresh room: the next party must not inherit the old party's
  // cup. hasBag survives — the shell's capability did not change.
  ttp_room_store_pick(roomHandle,
      makePick(Value::Null(), Value::Null(), 0, Value::Null(), storedHasBag(roomHandle)));
}

const char* ttp_net_pick_json(int roomHandle) {
  Value out = Value::Obj();
  setPickFields(roomHandle, out);
  canonical_stringify_into(out, g_bufPick);
  return g_bufPick.c_str();
}

const char* ttp_net_liveness_json(int roomHandle, int sessionHandle, double nowMs) {
  RoomFlow* flow = ttp_room_flow(roomHandle);
  NetState& st = netStateOf(roomHandle);
  Value effects = Value::Arr();
  if (!flow) return answer(g_bufLiveness, std::move(effects));
  // The self-heartbeat's state machine is heartbeat_tick's: overdue is an
  // IN-FLIGHT FLAG rather than an echo age, so a throttled background tab —
  // whose ticks may run minutes apart — cannot misread its own starvation as a
  // dead link. The write-back is internal; the shell only performs.
  const ns::HeartbeatTick tick =
      ns::heartbeat_tick(st.inRoom, st.hbPending, st.hbSentAt, nowMs);
  st.hbPending = tick.hbPending;
  st.hbSentAt = tick.hbSentAt;
  if (tick.act == ns::HeartbeatAct::RECONNECT) {
    // The relay can no longer reach us: force the reconnect it cannot ask for.
    // An unnumbered retry (attempt 0): the overlay's heading and nothing else
    // until the redial's own outcome numbers it.
    // Out of the room until it answers, or its refusal and its watchdog would both
    // read as noise from a healthy one.
    st.inRoom = false;
    setLink(st, ns::LinkState::RECONNECTING, 0, 0, false, effects);
    pushOp(effects, "reconnect");
  } else if (tick.act == ns::HeartbeatAct::SEND) {
    Value data = Value::Obj();
    data.set("type", Value::Str(protocol::msg("HEARTBEAT")));
    Value e = effectOp("send-to");
    e.set("to", Value::Num(0));
    e.set("data", std::move(data));
    effects.push(std::move(e));
  }
  const bool owed = st.republishAt != 0 && nowMs >= st.republishAt;
  if (st.inRoom && (owed || ttp::rt::renderScale().offersHalfRate() != g_frameRateSent)) {
    st.republishAt = 0;
    pushOp(effects, "publish");
  } else if (st.republishAt == 0 && tick.act == ns::HeartbeatAct::SEND) {
    st.busyMs = 0;   // a beat went by since the last try without another refusal
  }
  if (!tick.sweep) return answer(g_bufLiveness, std::move(effects));
  // A phone can miss the greeting when the display reconnects. A seat
  // that blocks Start must still become visible if no HELLO follows.
  if (flow->state() == RoomFlow::State::LOBBY) {
    bool revealed = false;
    for (const Value& p : flow->listValue().arr) {
      const Value* due = p.find("helloDue");
      if (!due || nowMs < due->num) continue;
      flow->setField(peerIdOf(p.find("peerIndex")), "helloDue", Value());
      revealed = true;
    }
    if (revealed) pushOp(effects, "announce");
  }
  // NO per-controller silence check: presence is the relay's answer, so a seat
  // is dropped by peer_left and by nothing else (see protocol.js LIVENESS for
  // why the display's own 3 s window was given up, and what it cost).
  // The abandoned-race deadline, on the same tick and the same clock:
  // RoomFlow arms it while no racer is connected, and returns true the one
  // time it expires. The active order is re-synced off the live race first,
  // through the same seam as ever.
  ttp_room_sync_active_order(roomHandle, sessionHandle);
  if (flow->state() == RoomFlow::State::PLAYING && nowMs < st.rejoinUntil)
    return answer(g_bufLiveness, std::move(effects));
  if (flow->graceTick(nowMs)) pushOp(effects, "race-abandoned");
  return answer(g_bufLiveness, std::move(effects));
}

const char* ttp_net_reconnect_json(int roomHandle) {
  NetState& st = netStateOf(roomHandle);
  Value effects = Value::Arr();
  // Only the gave-up state offers the button; anything else is a stray press
  // (or a shell re-firing a stale one) and must not drop a healthy socket.
  if (st.link != ns::LinkState::DISCONNECTED || !st.linkButton)
    return answer(g_bufReconnect, std::move(effects));
  // Re-arm the FULL budget before the dial: a bare reconnect would leave the
  // counter past the cap, and the next drop would fall straight back to
  // DISCONNECTED after one attempt instead of five.
  pushOp(effects, "reset-reconnect-count");
  setLink(st, ns::LinkState::RECONNECTING, 0, 0, false, effects);
  pushOp(effects, "reconnect");
  return answer(g_bufReconnect, std::move(effects));
}

bool ttp_net_link_down(int roomHandle) {
  return netStateOf(roomHandle).link != ns::LinkState::CONNECTED;
}

const char* ttp_net_on_seen_json(int roomHandle, const char* peerIdJson, double nowMs) {
  RoomFlow* flow = ttp_room_flow(roomHandle);
  Value effects = Value::Arr();
  if (flow) seenWalk(flow, parse_scalar_id(peerIdJson), nowMs, effects);
  return answer(g_bufSeen, std::move(effects));
}

const char* ttp_net_host_change_apply_json(int roomHandle, const char* hostPeerIdJson) {
  RoomFlow* flow = ttp_room_flow(roomHandle);
  Value effects = Value::Arr();
  if (!flow) return answer(g_bufHostApply, std::move(effects));
  const ns::HostChangePlan plan = ns::host_change_plan();
  if (plan.clearReady) {
    // The event's OWN hostPeerIndex, not flow->host(): two promotions queued in
    // one drain must each clear their own host's flag, exactly as the shell's
    // per-event handler did.
    const PeerId h = parse_scalar_id(hostPeerIdJson);
    if (flow->get(h)) flow->setField(h, "ready", Value::Bool(false));
  }
  if (plan.publish) pushOp(effects, "announce");
  return answer(g_bufHostApply, std::move(effects));
}

const char* ttp_net_state_change_apply_json(int roomHandle, const char* to, double nowMs) {
  RoomFlow* flow = ttp_room_flow(roomHandle);
  Value effects = Value::Arr();
  if (!flow) return answer(g_bufStateApply, std::move(effects));
  const ns::StateChangePlan plan = ns::state_change_plan(stateOf(to));
  // A direct-only driver cannot carry a previous race's input into another.
  if (stateOf(to) != ns::RoomState::PLAYING)
    checkDirect(roomHandle, flow, nowMs, effects, true);
  // Returning to the lobby, free every seat still flagged disconnected: the
  // race that reserved them is over, and a lobby ghost with a dead reconnect
  // QR would just block one of the four slots. (A cup's RESULTS→COUNTDOWN
  // chain never passes through LOBBY, so a blipped racer's seat rides through
  // the intermission into the next race.)
  if (plan.freeDisconnected) {
    std::vector<PeerId> ids;
    const Value roster = flow->listValue();
    for (const Value& p : roster.arr) {
      const PeerId id = peerIdOf(p.find("peerIndex"));
      if (flow->isDisconnected(id)) ids.push_back(id);
    }
    if (!ids.empty()) ttp_live_remember_demo_cars(roomHandle);
    for (const PeerId& id : ids) expireSeatWalk(flow, id, effects);
    netStateOf(roomHandle).rejoinUntil = 0;
    clearLobbyPickIfEmpty(roomHandle, flow, true, effects);
  }
  // A fresh race and the lobby both start with no results board. EXECUTED here
  // rather than spelled: the board lives behind the room (ttp_room.h), so
  // dropping it is a store, not a platform op — and the `publish` below is
  // already the push that tells the phones. The plan FIELD stays: it is
  // session::StateChangePlan's rule and the frozen session corpus pins it.
  if (plan.clearStandings) ttp_room_store_board(roomHandle, Value::Null());
  if (plan.publish) pushOp(effects, "publish");
  return answer(g_bufStateApply, std::move(effects));
}

// The race walks' draws come from the same room-owned bag (ttp_live.h).
extern "C++" std::string ttp_live_bag_draw(int roomHandle) { return bagDraw(roomHandle); }
extern "C++" std::string ttp_live_bag_draw_cup(int roomHandle, const std::string& cupId) {
  return bagDrawCup(roomHandle, cupId);
}

extern "C++" std::vector<std::string> ttp_live_peek_draws(int roomHandle, int n) {
  std::vector<std::string> out;
  if (n <= 0) return out;
  Value bag = ttp_room_bag_value(roomHandle);
  for (int i = 0; i < n; ++i) {
    BagStep s = stepGlobal(std::move(bag));
    if (!s.store) break;
    out.push_back(s.id);
    bag = std::move(s.bag);
  }
  return out;
}

extern "C++" std::vector<std::string> ttp_live_peek_cups(int roomHandle,
                                                        const std::vector<std::string>& cups) {
  std::vector<std::string> out;
  Value bag = ttp_room_bag_value(roomHandle);
  for (const std::string& cup : cups) {
    BagStep s = stepCup(std::move(bag), cup);
    if (!s.store) break;
    out.push_back(s.id);
    bag = std::move(s.bag);
  }
  return out;
}

extern "C++" std::vector<std::string> ttp_live_peek_walk(int roomHandle) {
  const Value bag = ttp_room_bag_value(roomHandle);
  const std::vector<std::string> deck = readDeck(bag);
  const size_t cursor = readCursor(bag);
  // Cards still in this shuffle are the next draws, in order. Stop there:
  // the lobby tour loops this list, and a second refill is a later race.
  if (cursor < deck.size()) return {deck.begin() + cursor, deck.end()};
  // Spent (a fresh {seed} bag is this case: cursor 0, no deck). One refill's
  // whole deck is the walk — the step draws its first card, so the deck
  // still holds that card at index 0.
  BagStep s = stepGlobal(bag);
  if (!s.store) return {};
  return readDeck(s.bag);
}
