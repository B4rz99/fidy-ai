#!/usr/bin/env bash
set -x
app=com.obarbozaa.fidy
launcher=com.google.android.apps.nexuslauncher
dev='http%3A%2F%2F127.0.0.1%3A8081'
out=test-results/evidence
mkdir -p "$out" /tmp/flows

shot() { adb exec-out screencap -p > "$out/$1.png"; }
night() { adb shell cmd uimode night "$1"; sleep 2; }
both() { night no; shot "$1-claro"; night yes; shot "$1-oscuro"; night no; }
flow() { timeout 120 maestro test --platform android -e APP_ID=$app -e "DEV_SERVER=$dev" "$1"; }
tap() { printf 'appId: %s\n---\n- tapOn: "%s"\n' $app "$1" > /tmp/flows/tap.yaml; flow /tmp/flows/tap.yaml; }
tap_id() { printf 'appId: %s\n---\n- tapOn:\n    id: "%s"\n' $app "$1" > /tmp/flows/tap.yaml; flow /tmp/flows/tap.yaml; }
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

top() { adb shell dumpsys activity activities | grep -iE 'topResumed|ResumedActivity' > "$out/$1.txt"; }
unlock() {
  for attempt in 1 2 3; do
    tap 'Desbloquear con .*'
    finger 1
    sleep 3
    remote state | grep -q '"screen":"App"' && return
  done
}
lock_after_five_minutes() { elsewhere; sleep 305; front 3; }
task_of() { adb shell am stack list | grep -oE "taskId=[0-9]+: $1/" | grep -oE '[0-9]+' | head -1; }
refuse() { for attempt in 1 2 3 4 5; do finger 2; done; sleep 2; }
windows() {
  timeout 60 maestro --platform android hierarchy > "$out/$1-maestro.json"
  adb shell uiautomator dump --windows /sdcard/ventanas.xml
  adb pull /sdcard/ventanas.xml "$out/$1-lector.xml"
  adb shell dumpsys window windows | grep -E 'Window #|mCurrentFocus|mAnimatingExit=true' > "$out/$1-ventanas.txt"
}
record() { (adb shell screenrecord --bit-rate 8000000 --time-limit "$2" "/sdcard/$1.mp4") & recording=$!; sleep 1; }
recorded() { wait $recording; adb pull "/sdcard/$1.mp4" "$out/$1.mp4"; }
animations() {
  for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
    adb shell settings put global $scale "$1"
  done
}
split() { adb shell dumpsys activity service SystemUIService WMShell splitscreen "$@"; }

flow maestro/login.yaml
tap 'Activar .*'
finger 1
sleep 3
remote open ajustes
sleep 2
adb shell input tap 400 492
sleep 2
shot 1-ajustes-toque-en-la-fila
state 1-ajustes-toque-en-la-fila
tap_id unlock-setting
sleep 1
shot 1-ajustes-toque-en-el-interruptor
tap 'Cancelar'
reopen
shot 2-preguntando
state 2-preguntando
tap 'Cancelar'
sleep 1
both 2-cancelado
state 2-cancelado
tap 'Desbloquear con .*'
refuse
both 2-fallo
state 2-fallo
sleep 32
adb shell settings put system font_scale 2.0
sleep 6
shot 2-letra-enorme
adb shell settings put system font_scale 1.0
sleep 6
unlock
shot 2-inicio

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
unlock
remote open inicio
sleep 1
animations 1
reopen
record 3-abrir 10
sleep 2
finger 1
recorded 3-abrir
elsewhere
sleep 240
front 3
shot 3-a-los-cuatro-minutos
state 3-a-los-cuatro-minutos
elsewhere
sleep 305
record 3-volver 12
front 4
finger 1
recorded 3-volver
state 3-volver

elsewhere
sleep 2
settings=$(task_of com.android.settings)
front 3
split moveToSideStage "$settings" 1 > "$out/dividida.txt" 2>&1
sleep 4
shot 4-dividida
state 4-dividida
adb shell input tap 540 1900
sleep 2
shot 4-dividida-usando-la-otra
state 4-dividida-usando-la-otra
record 4-dividida-recientes 8
adb shell input keyevent KEYCODE_APP_SWITCH
sleep 3
shot 4-dividida-recientes
state 4-dividida-recientes
recorded 4-dividida-recientes
front 3
split exitSplitScreen "$(task_of com.obarbozaa.fidy)" >> "$out/dividida.txt" 2>&1
sleep 4
front 3
shot 4-de-vuelta
state 4-de-vuelta
adb shell input keyevent KEYCODE_APP_SWITCH
sleep 3
shot 4-recientes
state 4-recientes
front 3

reopen
tap 'Cancelar'
sleep 1
elsewhere
sleep 2
settings=$(task_of com.android.settings)
front 3
split moveToSideStage "$settings" 1 >> "$out/dividida.txt" 2>&1
sleep 4
adb shell settings put system font_scale 2.0
sleep 8
shot 4-dividida-bloqueada-letra-enorme
adb shell input swipe 540 900 540 300 300
sleep 2
shot 4-dividida-bloqueada-letra-enorme-abajo
adb shell settings put system font_scale 1.0
sleep 6
split exitSplitScreen "$(task_of com.obarbozaa.fidy)" >> "$out/dividida.txt" 2>&1
sleep 4

reopen
tap 'Cancelar'
sleep 1
record 5-cerrar-sesion 15
sleep 2
adb shell input tap 540 2246
recorded 5-cerrar-sesion
shot 5-login
state 5-login
animations 0
exit 0
