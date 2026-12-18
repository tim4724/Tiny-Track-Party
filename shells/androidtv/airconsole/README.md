# The native TV game as an AirConsole game: prototype, not for merging

Why it is parked, how it works and what it lacks: `docs/airconsole-androidtv.md`
on the AirConsole branch. Run everything from the repo root, with the app built
and installed (`npm run build:androidtv -- release install`) and a preview link
from AirConsole's developer console. The link carries a token: never commit it.

```
shells/androidtv/airconsole/launch.sh '<preview link>'          # start it on the TV
node shells/androidtv/airconsole/phones.mjs 1 12 --hold         # headless phones: join, race, steer
AC_LINK='<preview link>' node shells/androidtv/airconsole/bench.mjs pb:0 ac:0 ac:1 pb:1
```

`pb` is the game alone, `ac` the game under a live session; the number pins the
render scale (0 = automatic).
