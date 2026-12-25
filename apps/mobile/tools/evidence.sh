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
front() { adb shell am start -n $app/.MainActivity; sleep "${1:-2}"; }
home() { adb shell am start -a android.settings.SETTINGS; }
api_pid() { ss -ltnp | sed -n 's/.*127.0.0.1:4176 .*pid=\([0-9]*\).*/\1/p' | head -1; }
reopen() {
  adb shell am force-stop $app
  adb shell am start -a android.intent.action.VIEW -d "'fidy://expo-development-client/?url=$dev&__expo_disable_onboarding=1&__expo_disable_auto_launch=1&__expo_disable_fab=1'"
  sleep 15
}
recents() {
  front 3
  adb shell input keyevent KEYCODE_APP_SWITCH
  sleep 5
  shot "$1"
}

flow maestro/login.yaml
both 1-oferta
tap 'Activar .*'
finger 1
sleep 2
both 2-inicio
for scale in 1.0 1.3 2.0; do
  adb shell settings put system font_scale $scale
  sleep 5
  remote open inicio
  remote period last-week
  sleep 2
  shot "3-inicio-semana-$scale"
done
adb shell settings put system font_scale 1.0
sleep 5
remote period this-month

remote open ajustes
sleep 1
tap_id unlock-setting
finger 1
sleep 2
both 4-ajustes-apagado
tap_id unlock-setting
finger 1
sleep 2
both 4-ajustes-encendido
remote open inicio
sleep 1

home
sleep 65
front 3
tap 'Cancelar'
sleep 1
both 5-bloqueo-tras-un-minuto
tap 'Desbloquear con .*'
finger 2
finger 2
finger 2
finger 2
finger 2
sleep 2
both 6-huella-no-reconocida
sleep 32

reopen
home
sleep 2
front 3
shot 6-tras-perder-la-huella
tap 'Desbloquear con .*'
finger 1
sleep 5
shot 6-abierto-despues

reopen
pid=$(api_pid)
kill -STOP "$pid"
finger 1
sleep 1
both 7-abriendo
kill -CONT "$pid"
sleep 20
shot 8-abierto

reopen
tap 'Cancelar'
kill -STOP "$pid"
tap 'Cerrar sesión'
both 9-cerrando-sesion
sleep 14
both 9-cerrar-sesion-fallo
kill -CONT "$pid"
sleep 2
tap 'Desbloquear con .*'
finger 1
sleep 5

adb root
sleep 5
adb wait-for-device
for port in 8081 4176 4177 4178; do adb reverse tcp:$port tcp:$port; done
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
shot 10-telefono-abierto
home
sleep 3
recents 10-recientes-a
adb shell am start -n $launcher/com.android.quickstep.RecentsActivity
sleep 5
shot 10-recientes-b
adb shell dumpsys activity recents > "$out/recents.txt"
adb shell dumpsys activity activities | grep -iE 'recentsScreenshot|topResumed' > "$out/activities.txt"
adb shell ls -la /data/system_ce/0/snapshots > "$out/snapshots.txt"
adb pull /data/system_ce/0/snapshots "$out/snapshots"
front 3
remote open ajustes
sleep 1
home
sleep 65
front 3
tap 'Cancelar'
sleep 1
for step in 1 2 3 4 5 6; do
  adb shell input keyevent KEYCODE_TAB
  sleep 1
  shot "6-foco-$step"
  adb shell dumpsys activity top | grep -E ' [VI]\.?F?.*\.F' | tail -5 >> "$out/foco.txt"
  echo "--- $step" >> "$out/foco.txt"
done
adb shell input keyevent KEYCODE_ENTER
sleep 3
shot 6-foco-enter
remote state > "$out/foco-estado.json"
exit 0
