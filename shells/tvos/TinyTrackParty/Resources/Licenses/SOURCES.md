# Where these texts came from

The Apple TV app embeds LiveKit's WebRTC framework. Copy its license verbatim
from the version pinned in `shells/tvos/project.yml` whenever the pin changes.

| File | Copied from | License |
|---|---|---|
| `LiveKitWebRTC-LICENSE.txt` | `LICENSE` inside livekit/webrtc-xcframework's `LiveKitWebRTC.xcframework` | BSD-3-Clause |

`shells/tvos/scripts/gen-legal.mjs` lists it beside the shared credits, and
`tests/tvos-legal.test.js` fails if a package here has no text, or if a text
stops reading as the license it stands in for.
