# Sourced by build.sh and test.sh. Not executable on its own.
#
# The team-cert derivation and the concrete-destination lookup are each the
# kind of thing that is only ever debugged once (same rationale as
# scripts/lib/tvos-device.mjs, which extracted the equivalent for the Node
# callers) — so this is the one place either gets re-derived.

# The team id is the OU field of the keychain's Apple Development certificate,
# so any machine that can sign at all can answer it. TTP_DEVELOPMENT_TEAM
# overrides, for a keychain holding several.
development_team() {
  if [ -n "${TTP_DEVELOPMENT_TEAM:-}" ]; then echo "$TTP_DEVELOPMENT_TEAM"; return; fi
  local name
  name="$(security find-identity -v -p codesigning | sed -n 's/.*"\(Apple Development: [^"]*\)".*/\1/p' | head -1)"
  [ -n "$name" ] || return 0
  security find-certificate -c "$name" -p | openssl x509 -noout -subject |
    sed -n 's/.*OU *= *\([A-Z0-9]*\).*/\1/p'
}

# A CONCRETE destination — required to run tests (unlike a build, which can
# target the generic `platform=tvOS` placeholder). `xcodebuild -showdestinations`
# is queried against the project itself because it is the only source that
# agrees with what `-destination` will actually accept.
#
#   resolve_destination <project> <scheme> device|simulator [--unique]
resolve_destination() {
  local project="$1" scheme="$2" which="$3"
  local list
  # A failed query may have printed a partial list. Never select from it.
  list="$(xcodebuild -project "$project" -scheme "$scheme" -showdestinations)" || {
    echo "resolve_destination: Xcode could not list destinations for $scheme" >&2
    return 1
  }
  local line
  if [ "$which" = device ]; then
    # The physical Apple TV: `platform:tvOS,` (not `tvOS Simulator`) with an
    # `arch:` field, which the `Any tvOS Device` placeholder never carries.
    local devices
    devices="$(printf '%s\n' "$list" | awk '
      /^[[:space:]]*[{] *platform:tvOS,/ && /, *arch:/ && !/, *error:/
    ')"
    [ -n "$devices" ] || { echo "resolve_destination: no eligible Apple TV — pair one in Xcode" >&2; return 1; }
    if [ "${4:-}" = --unique ] && [[ "$devices" == *$'\n'* ]]; then
      echo "Several Apple TVs are available. Choose one with --device UDID" >&2
      printf '%s\n' "$devices" >&2
      return 1
    fi
    line="${devices%%$'\n'*}"
  else
    # Prefer an "Apple TV 4K" simulator (matches the fleet everything else here
    # is measured against); fall back to the first concrete one.
    line="$(echo "$list" | grep -E 'platform:tvOS Simulator,' | grep 'arch:' | grep 'Apple TV 4K' | head -1)"
    [ -n "$line" ] || line="$(echo "$list" | grep -E 'platform:tvOS Simulator,' | grep 'arch:' | head -1)"
    [ -n "$line" ] || { echo "resolve_destination: no tvOS simulator available" >&2; return 1; }
  fi
  local id
  # The device name can itself contain "id:". Take the first ID field.
  id="$(printf '%s\n' "$line" | awk -F '[,}] *' '{
    for (i = 2; i <= NF; i++) if (sub(/^id:/, "", $i)) { print $i; exit }
  }')"
  [ -n "$id" ] || { echo "resolve_destination: could not parse an id out of: $line" >&2; return 1; }
  if [ "$which" = device ]; then echo "platform=tvOS,id=$id"; else echo "platform=tvOS Simulator,id=$id"; fi
}
