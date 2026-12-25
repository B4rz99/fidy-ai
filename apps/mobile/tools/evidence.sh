#!/usr/bin/env bash
set -x
app=com.obarbozaa.fidy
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
reopen() {
  adb shell am force-stop $app
  adb shell am start -a android.intent.action.VIEW -d "'fidy://expo-development-client/?url=$dev&__expo_disable_onboarding=1&__expo_disable_auto_launch=1&__expo_disable_fab=1'"
  sleep 15
}

api_pid() { ss -ltnp | sed -n 's/.*127.0.0.1:4176 .*pid=\([0-9]*\).*/\1/p' | head -1; }
recents() {
  adb shell input keyevent KEYCODE_APP_SWITCH
  sleep 5
  shot "$1"
  adb shell input keyevent KEYCODE_HOME
  sleep 3
}

flow maestro/login.yaml
tap 'Activar .*'
finger 1
sleep 2
both 1-inicio
for scale in 1.0 1.3 2.0; do
  adb shell settings put system font_scale $scale
  sleep 5
  remote open inicio
  remote period this-month
  sleep 2
  shot "2-inicio-mes-$scale"
  remote period last-week
  sleep 2
  shot "2-inicio-semana-$scale"
done
adb shell settings put system font_scale 1.0
sleep 5
remote period this-month
remote open ajustes
sleep 1
tap_id unlock-setting
finger 1
sleep 2
both 3-ajustes-apagado
tap_id unlock-setting
finger 1
sleep 2
both 3-ajustes-encendido
remote open inicio

adb shell pm enable com.google.android.apps.nexuslauncher
sleep 5
adb shell input keyevent KEYCODE_HOME
sleep 10
front 3
recents 4-recientes-a
adb shell killall com.android.systemui
sleep 25
front 3
recents 4-recientes-b
night yes
front 3
recents 4-recientes-oscuro
night no
adb shell dumpsys activity recents > "$out/recents.txt"

reopen
tap 'Cancelar'
pid=$(api_pid)
kill -STOP "$pid"
tap 'Cerrar sesión'
both 5-cerrando-sesion
sleep 14
both 5-cerrar-sesion-fallo
kill -CONT "$pid"
exit 0
