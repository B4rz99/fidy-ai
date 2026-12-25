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
    remote state | grep -q '"screen":"None"' && return
  done
}
lock_after_a_minute() { elsewhere; sleep 65; front 3; tap 'Cancelar'; sleep 1; }
task_of() { adb shell am stack list | grep -oE "taskId=[0-9]+: $1/" | grep -oE '[0-9]+' | head -1; }
refuse() { for attempt in 1 2 3 4 5; do finger 2; done; sleep 2; }
focus() {
  for step in $(seq "$2"); do
    adb shell input keyevent KEYCODE_TAB
    sleep 1
    shot "$1-$step"
    echo "--- $1-$step" >> "$out/foco.txt"
    adb shell dumpsys activity top | grep -E ' [VI]\.?F?.*\.F' | tail -3 >> "$out/foco.txt"
  done
}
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
both 0-oferta
tap 'Activar .*'
refuse
both 0-oferta-aviso
sleep 32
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

adb shell input swipe 540 1700 540 900 600
sleep 2
shot 2-desplazado
elsewhere
sleep 5
front 3
shot 2-vuelta-corta
lock_after_a_minute
shot 2-foco-0
windows 2-bloqueo
focus 2-foco 3
unlock
shot 2-desplazado-tras-bloqueo
state 2-desplazado-tras-bloqueo
lock_after_a_minute
adb shell input keyevent KEYCODE_BACK
sleep 2
top 2-atras-en-el-bloqueo
shot 2-atras-en-el-bloqueo
front 3
shot 2-vuelta-tras-atras
state 2-vuelta-tras-atras
unlock
shot 2-inicio-tras-atras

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
windows 3-recientes-con-menu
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
adb shell settings put system font_scale 1.3
sleep 8
shot 4-dividida-otra-letra
state 4-dividida-otra-letra
adb shell settings put system font_scale 1.0
sleep 8
shot 4-dividida-letra-de-vuelta
state 4-dividida-letra-de-vuelta
adb shell input keyevent KEYCODE_SLEEP
sleep 5
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
sleep 2
adb shell input text 1111
adb shell input keyevent KEYCODE_ENTER
sleep 5
shot 4-dividida-tras-apagar
state 4-dividida-tras-apagar
top 4-dividida-tras-apagar
sleep 62
shot 4-dividida-un-minuto-despues
adb shell input tap 540 600
sleep 3
state 4-dividida-toque-tras-un-minuto
tap 'Cancelar'
sleep 1
shot 4-dividida-bloqueada
animations 1
record 4-dividida-crece 8
split exitSplitScreen "$(task_of com.obarbozaa.fidy)" >> "$out/dividida.txt" 2>&1
sleep 4
recorded 4-dividida-crece
shot 4-dividida-crecida
state 4-dividida-crecida
animations 0

animations 1
reopen
pid=$(api_pid)
(adb shell screenrecord --bit-rate 8000000 --time-limit 40 /sdcard/abrir.mp4) & recording=$!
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
tap 'Este mes.*'
sleep 1
record 5-recientes 10
adb shell input keyevent KEYCODE_APP_SWITCH
sleep 4
front 3
recorded 5-recientes
adb shell input swipe 540 1700 540 900 600
elsewhere
sleep 65
record 5-bloquear-y-desbloquear 14
front 5
shot 5-bloqueo-con-animaciones
finger 1
sleep 3
recorded 5-bloquear-y-desbloquear
shot 5-desbloqueado-con-animaciones
state 5-desbloqueado-con-animaciones
animations 0

remote open ajustes
sleep 2
both 6-ajustes
focus 6-foco 5
(adb shell screenrecord --bit-rate 8000000 --time-limit 8 /sdcard/interruptor.mp4) & recording=$!
sleep 1
adb shell input tap 980 492
sleep 3
adb shell input keyevent KEYCODE_BACK
wait $recording
adb pull /sdcard/interruptor.mp4 "$out/6-interruptor.mp4"
state 6-interruptor-cancelado
tap_id unlock-setting
finger 1
sleep 2
both 6-ajustes-apagado
state 6-ajustes-apagado
tap_id unlock-setting
finger 1
sleep 2
for size in 1.0 2.0; do
  adb shell settings put system font_scale $size
  adb shell wm density 540
  sleep 5
  remote open ajustes
  sleep 2
  shot "6-ajustes-320-$size"
done
reopen
tap 'Cancelar'
sleep 1
shot 7-bloqueo-320-2.0
adb shell settings put system font_scale 1.0
adb shell wm density reset
sleep 5

reopen
tap 'Cancelar'
sleep 1
both 7-bloqueo
tap 'Desbloquear con .*'
refuse
both 7-bloqueo-aviso
sleep 32
adb shell settings put system font_scale 1.3
sleep 6
shot 7-bloqueo-cambio-de-letra
state 7-bloqueo-cambio-de-letra
adb shell settings put system font_scale 1.0
sleep 6
shot 7-bloqueo-letra-de-vuelta
unlock
remote open ajustes
sleep 15
adb reverse --remove tcp:4176
tap_id logout
sleep 4
both 8-ajustes-cerrar-sesion-fallo
state 8-ajustes-cerrar-sesion-fallo
adb reverse tcp:4176 tcp:4176
lock_after_a_minute
pid=$(api_pid)
kill -STOP "$pid"
tap 'Cerrar sesión'
both 8-cerrando-sesion
sleep 14
both 8-cerrar-sesion-fallo
kill -CONT "$pid"
sleep 2
unlock
sleep 4
shot 8-login
flow maestro/login.yaml
tap 'Activar .*'
finger 1
sleep 3
remote open inicio
sleep 2
shot 8-inicio-antes-de-salir
animations 1
lock_after_a_minute
record 8-cerrar-sesion 30
sleep 4
adb shell input tap 540 2250
recorded 8-cerrar-sesion
shot 8-login-desde-el-bloqueo
state 8-login-desde-el-bloqueo
animations 0
adb shell locksettings clear --old 1111
sleep 2
flow maestro/login.yaml
sleep 2
shot 9-sin-huella-inicio
remote open ajustes
sleep 2
both 9-sin-huella-ajustes
state 9-sin-huella
exit 0
