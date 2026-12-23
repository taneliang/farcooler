# Sourced by the Android walks: keeps Android's "... isn't responding" dialogs
# off the screen (ov-2066). A loaded emulator's System UI gets one, and it then
# covers the app in every screenshot, and in what uiautomator can see.
#
#   no_dialogs             no new one from here on, and any that is up is answered
#   clear_dialogs [<pkg>]  answers any that is up with Wait. Fails if one stays,
#                          or if it is about <pkg>, the app being walked: that is
#                          the app's fault, and the walk's to report

# One short question to the phone. A hung system can hold adb for good.
quick_adb() { timeout -k 5 30 adb "$@"; }

# The setting stops only dialogs still to come (AppErrors.handleShowAnrUi reads
# it, and stops the hung process instead). One already up stays up.
no_dialogs() {
  quick_adb shell settings put global hide_error_dialogs 1
  clear_dialogs "$@"
}

# The process the dialog is about. Android names the dialog's window after it (AppNotRespondingDialog).
not_responding() {
  local names
  names=$(quick_adb shell dumpsys window windows | tr -d '\r' | sed -n 's/.*Application Not Responding: \([^ }]*\).*/\1/p') || true
  echo "${names%%$'\n'*}"
}

clear_dialogs() {
  local app=${1:-} who at until=$(( SECONDS + ${DIALOG_WAIT:-45} ))
  while who=$(not_responding); [ -n "$who" ]; do
    if [ "$who" = "$app" ]; then echo "the app isn't responding: Android says so of $who" >&2; return 1; fi
    if [ "$SECONDS" -gt "$until" ]; then echo "Android's \"$who isn't responding\" dialog won't go away" >&2; return 1; fi
    if at=$(find_id android:id/aerr_wait); then
      echo "answered Android's \"$who isn't responding\" with Wait"
      quick_adb shell input tap $at || true
    fi
    sleep 1
  done
}

# The middle of the view with this resource-id, as "x y"; fails when it isn't on screen. The dump fails while something
# there moves, and leaves the last one's file, so that goes first.
find_id() {
  quick_adb shell "rm -f /sdcard/fc-ui.xml; uiautomator dump /sdcard/fc-ui.xml" >/dev/null 2>&1 || return 1
  quick_adb exec-out cat /sdcard/fc-ui.xml 2>/dev/null | node "$(dirname "${BASH_SOURCE[0]}")/adb-ui.mjs" --id "$1"
}
