---
title: Conectar Codex
description: Configura MCP remoto y autoriza Codex en Fidy.
---

En tu terminal, ejecuta:

```sh
codex mcp add fidy --url https://api.fidyapp.com/mcp
codex mcp login fidy
```

Completa la [revisión en Fidy](/conectar/mcp#revisa-la-conexión), vuelve al cliente y pide: «Registra un almuerzo de 25 mil pesos de hoy». La conexión propone Consultar y Crear y modificar, de modo que registrar y corregir transacciones funciona desde la primera autorización; si es tu primera vez, tu cuenta se crea en esa misma revisión.

## Permisos

Si prefieres solo consulta, desmarca Crear y modificar en la pantalla de Fidy antes de aprobar. Para el tablero, agrega `dashboard` solamente si lo usarás. Revisa siempre los permisos y la duración en la pantalla de Fidy.

## Confirmaciones

Usa un modo interactivo. Registrar y corregir transacciones usa los permisos ya aprobados, sin otra pantalla. Las acciones sensibles que un agente no puede deshacer, como eliminar una transacción, requieren la confirmación nativa del cliente: revisa el efecto concreto antes de aceptar. Si el modo de ejecución no admite esa interacción, la acción se rechaza con un enlace a la aplicación web.

Verificamos Codex 0.160.0 en producción el 28 de octubre de 2026: conexión, registro, corrección con aprobación o cancelación y consulta de transacciones. Las versiones posteriores y otros modos de ejecución necesitan su propia verificación.

Si la conexión no aparece o no puede completar una confirmación, consulta [solución de problemas](/ayuda/problemas).
