#pragma once

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>
#include <string>

#include "ttp/protocol.h"
#include "ttp/scalar_id.h"

namespace ttp {

// Private to a room. None of these fields belong in a roster, a rekeyed
// player's game data, or the next room created on the same display.
struct ControllerLink {
  std::string page;            // stable across reconnects, changes on reload
  double relaySeq = 0;         // latest numbered CONTROL received via WebSocket
  double directAfter = 0;      // relay controls superseded by direct steering
  int channel = 0;             // the only direct Link allowed to feed this car
  double lastDirect = -std::numeric_limits<double>::infinity();
  double deadline = 0;        // hard cap, never extended by input
  bool awaitingHello = false;  // relay is back, still need to identify the page

  bool held() const { return deadline != 0; }
  bool relayMissing() const { return held() && !awaitingHello; }
  double expiresAt() const {
    return std::min(deadline, lastDirect + protocol::LIVENESS_DIRECT_SILENCE_MS);
  }
  bool expired(double now) const { return held() && (!channel || now >= expiresAt()); }

  void bind(int link) {
    channel = link;
    lastDirect = -std::numeric_limits<double>::infinity();
  }

  bool hold(double now) {
    if (page.empty() || !channel || now - lastDirect >= protocol::LIVENESS_DIRECT_SILENCE_MS)
      return false;
    if (!held()) deadline = now + protocol::LIVENESS_DIRECT_GRACE_MS;
    awaitingHello = false;
    return !expired(now);
  }

  // A new connection can replace a live slot without any peer_left. A
  // matching relay slot alone is never permission to keep the old channel.
  bool hello(const std::string& id, double now) {
    const bool changed = page != id || expired(now);
    const bool close = channel && changed;
    if (changed) {
      relaySeq = directAfter = 0;
      if (close) bind(0);
    }
    page = id;
    deadline = 0;
    awaitingHello = false;
    return close;
  }

  static double sequence(const Value* seq) {
    if (seq && seq->type == Value::NUM && seq->num > 0 &&
        seq->num <= 9007199254740991.0 && std::trunc(seq->num) == seq->num)
      return seq->num;
    return 0;
  }

  // The paths can overtake each other. A direct turn following relay
  // control N supersedes all relay controls through N. Relay control N+1
  // in turn supersedes any late packets from that direct channel.
  bool receiveRelay(const Value* seq) {
    const double n = sequence(seq);
    if (!n) return true;  // unnumbered legacy control
    // Only a known page has a stable counter across socket replacements.
    if (!page.empty() && n <= relaySeq) return false;
    relaySeq = std::max(relaySeq, n);  // PONG reports receipt even if superseded
    return n > directAfter;
  }

  bool receiveDirect(const Value* afterRelay) {
    if (page.empty()) return true;
    directAfter = std::max(directAfter, sequence(afterRelay));
    return directAfter >= relaySeq;
  }
};

struct ControllerLinks {
  // Only seated numeric relay peers have entries. In particular a string
  // peer "1" can never read or affect the acknowledgements for slot 1.
  std::map<double, ControllerLink> slots;

  ControllerLink* find(const ScalarId& id) {
    if (id.kind != ScalarId::NUM) return nullptr;
    auto it = slots.find(id.num);
    return it == slots.end() ? nullptr : &it->second;
  }
  void forget(const ScalarId& id) {
    if (id.kind == ScalarId::NUM) slots.erase(id.num);
  }
};

}  // namespace ttp
