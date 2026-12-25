#!/usr/bin/env bash
set -x
app=com.obarbozaa.fidy
launcher=com.google.android.apps.nexuslauncher
dev='http%3A%2F%2F127.0.0.1%3A8081'
out=test-results/evidence
mkdir -p "$out" /tmp/flows

shot() { adb exec-out screencap -p > "$out/$1.png"; }
flow() { timeout 120 maestro test --platform android -e APP_ID=$app -e "DEV_SERVER=$dev" "$1"; }
tap() { printf 'appId: %s\n---\n- tapOn: "%s"\n' $app "$1" > /tmp/flows/tap.yaml; flow /tmp/flows/tap.yaml; }
finger() { adb emu finger touch "$1"; sleep 1; adb emu finger remove; sleep 1; }
remote() { timeout 60 bun cli/main.ts --remote "$@"; }
state() { remote state > "$out/$1.json"; }
front() { adb shell am start -n $app/.MainActivity; sleep "${1:-2}"; }
elsewhere() { adb shell am start -a android.settings.SETTINGS; }
api_pid() { ss -ltnp | sed -n 's/.*127.0.0.1:4176 .*pid=\([0-9]*\).*/\1/p' | head -1; }
ports() { for port in 8081 4176 4177 4178; do adb reverse tcp:$port tcp:$port; done; }
reopen() {
  adb shell am force-stop $app
  adb shell am start -a android.intent.action.VIEW -d "'fidy://expo-development-client/?url=$dev&__expo_disable_onboarding=1&__expo_disable_auto_launch=1&__expo_disable_fab=1'"
  sleep 15
}

flow maestro/login.yaml
tap 'Activar .*'
finger 1
sleep 3
shot 1-inicio
tap 'Este mes.*'
sleep 1
shot 1-menu-abierto
state 1-menu-abierto
adb shell input keyevent KEYCODE_BACK
sleep 1

elsewhere
sleep 65
front 3
tap 'Cancelar'
sleep 1
shot 2-foco-0
for step in 1 2 3 4 5 6 7 8; do
  adb shell input keyevent KEYCODE_TAB
  sleep 1
  shot "2-foco-$step"
  echo "--- $step" >> "$out/foco.txt"
  adb shell dumpsys activity top | grep -E ' [VI]\.?F?.*\.F' | tail -5 >> "$out/foco.txt"
done
adb shell input keyevent KEYCODE_ENTER
sleep 3
shot 2-foco-enter
state 2-foco-enter
tap 'Cancelar'
tap 'Desbloquear con .*'
finger 1
sleep 3
shot 2-abierto

adb root
sleep 5
adb wait-for-device
ports
adb shell pm enable $launcher
sleep 3
adb shell killall com.android.systemui
sleep 25
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
sleep 2
adb shell input text 1111
adb shell input keyevent KEYCODE_ENTER
sleep 3
front 3
tap 'Desbloquear con .*'
finger 1
sleep 3
remote open inicio
sleep 1
shot 3-antes-de-recientes
adb shell input keyevent KEYCODE_APP_SWITCH
sleep 1
shot 3-recientes-1s
state 3-recientes
sleep 4
shot 3-recientes-5s
adb shell dumpsys activity activities | grep -iE 'topResumed|ResumedActivity' > "$out/activities.txt"
front 3
shot 3-de-vuelta
state 3-de-vuelta
elsewhere
sleep 3
adb shell input keyevent KEYCODE_APP_SWITCH
sleep 5
shot 3-recientes-desde-otra-app
adb shell input swipe 300 1100 900 1100 300
sleep 3
shot 3-recientes-tarjeta-guardada

for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
  adb shell settings put global $scale 1
done
reopen
pid=$(api_pid)
(adb shell screenrecord --bit-rate 8000000 --time-limit 16 /sdcard/abrir.mp4) & recording=$!
sleep 3
kill -STOP "$pid"
finger 1
sleep 4
shot 4-abriendo
kill -CONT "$pid"
wait $recording
adb pull /sdcard/abrir.mp4 "$out/4-abrir.mp4"
shot 4-abierto
state 4-abierto
exit 0
