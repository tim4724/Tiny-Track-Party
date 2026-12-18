#!/bin/bash
# Start the NATIVE TV app as an AirConsole game, from a developer-console preview link.
#   shells/androidtv/airconsole/launch.sh '<preview link>' [extra am-start args…]
S=${TTP_SERIAL:-192.168.1.150:5555}
Q=${1#*\?}; shift
URL="https://www.airconsole.com/?clientId=androidunity-4.0&partner=airconsole&runtimePlatform=android&androidNativeVersion=4.0&role=screen&$Q"
adb -s "$S" shell input keyevent KEYCODE_WAKEUP
adb -s "$S" shell "am start -S -n games.paperballoon.tinytrack/.MainActivity --es ttpAirConsole '$URL' $*"
