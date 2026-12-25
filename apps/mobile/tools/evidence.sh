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

top() { adb shell dumpsys activity activities | grep -iE 'topResumed|ResumedActivity' > "$out/$1.txt"; }
unlock() {
  for attempt in 1 2 3; do
    tap 'Desbloquear con .*'
    finger 1
    sleep 3
    remote state | grep -q '"screen":"None"' && return
  done
}
lock_after_a_minute() { elsewhere; sleep 65; front 3; tap 'Cancelar'; sleep 1; }
task_of() { adb shell am stack list | grep -oE "taskId=[0-9]+: $1/" | grep -oE '[0-9]+' | head -1; }
split() { adb shell dumpsys activity service SystemUIService WMShell splitscreen "$@"; }

flow maestro/login.yaml
tap 'Activar .*'
finger 1
sleep 3
shot 1-inicio
tap 'Este mes.*'
sleep 1
shot 1-menu-abierto
lock_after_a_minute
shot 1-menu-bajo-el-bloqueo
state 1-menu-bajo-el-bloqueo
unlock
shot 1-menu-despues
adb shell input keyevent KEYCODE_BACK
sleep 1
top 1-despues-de-atras
front 2

adb shell input swipe 540 1700 540 900 600
sleep 2
shot 2-desplazado
elsewhere
sleep 5
front 3
shot 2-vuelta-corta
lock_after_a_minute
shot 2-foco-0
for step in 1 2 3 4 5; do
  adb shell input keyevent KEYCODE_TAB
  sleep 1
  shot "2-foco-$step"
  echo "--- $step" >> "$out/foco.txt"
  adb shell dumpsys activity top | grep -E ' [VI]\.?F?.*\.F' | tail -5 >> "$out/foco.txt"
done
adb shell input keyevent KEYCODE_BACK
sleep 2
top 2-atras-en-el-bloqueo
shot 2-atras-en-el-bloqueo
front 3
shot 2-vuelta-tras-atras
state 2-vuelta-tras-atras
unlock
shot 2-desplazado-tras-bloqueo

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
shot 3-antes-de-recientes
adb shell input keyevent KEYCODE_APP_SWITCH
sleep 1
shot 3-recientes-1s
state 3-recientes
sleep 4
shot 3-recientes-5s
top 3-recientes
front 3
shot 3-de-vuelta
state 3-de-vuelta
adb shell input swipe 540 900 540 1900 300
sleep 1
tap 'Este mes.*'
sleep 1
shot 3-menu-antes-de-recientes
adb shell input keyevent KEYCODE_APP_SWITCH
sleep 3
shot 3-recientes-con-menu
state 3-recientes-con-menu
front 3
shot 3-menu-de-vuelta
adb shell input keyevent KEYCODE_BACK
sleep 1
front 2

elsewhere
sleep 2
adb shell am stack list > "$out/tareas.txt"
settings=$(task_of com.android.settings)
front 3
split moveToSideStage "$settings" 1 > "$out/dividida.txt" 2>&1
sleep 4
shot 4-dividida
state 4-dividida
top 4-dividida
adb shell input tap 540 600
sleep 2
shot 4-dividida-toque-arriba
state 4-dividida-toque-arriba
adb shell input tap 540 1900
sleep 2
shot 4-dividida-toque-abajo
state 4-dividida-toque-abajo
split exitSplitScreen "$settings" >> "$out/dividida.txt" 2>&1
sleep 3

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
shot 5-abriendo
kill -CONT "$pid"
wait $recording
adb pull /sdcard/abrir.mp4 "$out/5-abrir.mp4"
shot 5-abierto
state 5-abierto
exit 0
