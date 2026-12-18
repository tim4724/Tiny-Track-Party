# AirConsole on Android TV: it works, and it is parked

AirConsole's Android TV app does not run a game's web version. It starts the
game's own native app, which carries AirConsole's page in a WebView. A prototype of
that plays: a phone joins through AirConsole and steers the native game. It is
on the branch `airconsole-androidtv-prototype`, with its scripts, and is not
meant to be merged.

## Why it is parked

- **The app we have is better to play there.** Nothing lies over the race, and
  phones steer over the home network. What AirConsole would add is its audience.
- **The page costs headroom and memory.** Readings: `docs/perf/androidtv-frame-map.md`,
  "AirConsole's page over the race".
- **The payment terms are open.** Distribution Agreement §3.5 sends all fees
  "for any version of a Product" through AirConsole's payment processor, and our
  Play app will sell its own unlock. Get AirConsole's written OK first.

Revisit it if the web version does well on AirConsole, or if AirConsole asks.

## Decided

- The Game ID is `games.paperballoon.tinytrack`. AirConsole requires a TV app's
  package to equal its Game ID, so an AirConsole mode can only be our one Play
  app, never a second listing.
- In AirConsole mode cups are sold through Hero only, never our own purchase.

## How it works

- AirConsole's Android library (the `.aar` in its Unity plugin repository) needs
  no Unity, and nothing from the AirConsole app: finding none it asks
  airconsole.com for a client URL. The prototype opens that URL itself and leaves the library out.
- The page loads the upload's `screen.html` in a frame. For the native game that
  frame is a small bridge that acts as a relay: it answers the relay frames
  `PartyNet` sends off AirConsole's SDK, so the engine's networking is unchanged.
  The prototype serves the bridge from the app; a release would upload it.
- Page to app is an interface the WebView injects into every frame
  (AirConsole's own is `window.Unity.call`). App to page is AirConsole's
  `androidUnityPostMessage`, which hands the text to the game frame.

**A draft can be tested without AirConsole enabling it.** `/client?…&game-id=`
refuses an unpublished game, and drops preview parameters when it redirects. Put
the developer console's `preview_token` and `preview` on the address it
redirects to:

```
https://www.airconsole.com/?clientId=androidunity-4.0&partner=airconsole&runtimePlatform=android&androidNativeVersion=4.0&role=screen&preview_token=…&preview=…
```

Being started from the AirConsole TV app, and a release, still need AirConsole.

## What a real version still owes

- AirConsole's pause, ads and "change game" stopping the race and its sound
- the Hero lock, and AirConsole's master phone as the host
- cup progress saved to the players' AirConsole accounts
- the picture laid out below AirConsole's bar, which now covers the top of it
- the lobby without our join card
- the Fire TV Stick, where nothing here has been measured
