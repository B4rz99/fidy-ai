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

flow maestro/login.yaml
both 1-oferta
tap 'Activar .*'
shot 2-huella-del-sistema
finger 1
sleep 2
both 3-inicio
remote open ajustes
sleep 1
both 4-ajustes
tap_id unlock-setting
shot 4b-huella-ajustes
finger 1
sleep 2
both 4c-ajustes-apagado
tap_id unlock-setting
finger 1
sleep 2
shot 4d-ajustes-encendido

reopen
shot 5-al-abrir
tap 'Cancelar'
both 6-bloqueo
tap 'Desbloquear con .*'
for attempt in 1 2 3 4 5; do finger 2; done
sleep 2
both 7-no-confirmado
sleep 35
adb shell screenrecord --size 540x1200 --time-limit 12 /sdcard/desbloqueo.mp4 & recording=$!
sleep 1
tap 'Desbloquear con .*'
finger 1
wait $recording
adb pull /sdcard/desbloqueo.mp4 "$out/"
shot 8-desbloqueado

adb shell pm enable com.google.android.apps.nexuslauncher
sleep 10
front 3
adb shell input keyevent KEYCODE_APP_SWITCH
sleep 4
both 9-recientes
adb shell input keyevent KEYCODE_HOME
sleep 3
shot 10-fuera
front 3
shot 11-antes-de-un-minuto
adb shell input keyevent KEYCODE_HOME
sleep 63
adb shell screenrecord --size 540x1200 --time-limit 15 /sdcard/minuto.mp4 & recording=$!
sleep 1
front 5
shot 12-despues-de-un-minuto
finger 1
wait $recording
adb pull /sdcard/minuto.mp4 "$out/"
shot 13-abierto-otra-vez
remote state > "$out/state.json"

for scale in 1.3 2.0; do
  adb shell settings put system font_scale $scale
  sleep 5
  remote open inicio
  remote period last-week
  sleep 2
  shot "14-inicio-texto-$scale"
done
remote open ajustes
sleep 2
shot 14-ajustes-texto-grande
reopen
tap 'Cancelar'
shot 15-bloqueo-texto-grande
adb shell settings put system font_scale 1.0
sleep 3

adb reverse --remove tcp:4177
tap 'Cerrar sesión'
sleep 3
both 16-cerrar-sesion-fallo
adb reverse tcp:4177 tcp:4177
tap 'Cerrar sesión'
sleep 3
shot 17-login
adb shell dumpsys fingerprint > "$out/fingerprint.txt"
exit 0
