#!/bin/bash
# בדיקת האפליקציה באמולטור: התקנה, פתיחה, השמעת שיעור, המשך ברקע, כפתורי אוזניות.
# שימוש: run-test.sh <תיקיית תוצאות> <קובץ APK> <debug|release>
OUT="$1"; APK="$2"; MODE="$3"; PKG=com.avigad.shiurimbinyamin
mkdir -p "$OUT"
adb wait-for-device
adb shell settings put global window_animation_scale 0 || true
adb install -r "$APK" > "$OUT/install.txt" 2>&1; echo "install exit $?" >> "$OUT/install.txt"
adb shell pm grant $PKG android.permission.POST_NOTIFICATIONS || true
adb logcat -c || true
adb shell am start -W -n $PKG/.MainActivity > "$OUT/start.txt" 2>&1
python3 "$(dirname "$0")/check.py" "$OUT" "$MODE"
echo "check exit $?" > "$OUT/exit.txt"
adb logcat -d > "$OUT/logcat.txt" 2>&1 || true
exit 0
