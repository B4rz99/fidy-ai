---
title: Conectar Claude Code
description: Configura MCP remoto y autoriza Claude Code en Fidy.
---

En una terminal del proyecto donde usarás Claude Code, ejecuta:

```sh
claude mcp add --transport http fidy https://api.fidyapp.com/mcp
```

Abre Claude Code, ejecuta `/mcp`, selecciona Fidy y elige autenticar. Completa la [revisión en Fidy](/conectar/mcp#revisa-la-conexión). La conexión propone Consultar y Crear y modificar, de modo que registrar y corregir transacciones funciona desde la primera autorización; si es tu primera vez, tu cuenta se crea en esa misma revisión. Luego pide: «Registra un almuerzo de 25 mil pesos de hoy» y comprueba el registro creado.

## Permisos

Si prefieres solo consulta, desmarca Crear y modificar en la pantalla de Fidy antes de aprobar. Solicita `dashboard` únicamente si necesitas ver o editar el tablero. Revisa siempre los permisos y la duración en la pantalla de Fidy.

## Confirmaciones

Usa un modo interactivo. Registrar y corregir transacciones usa los permisos ya aprobados, sin otra pantalla. Las acciones sensibles que un agente no puede deshacer, como eliminar una transacción, requieren la confirmación nativa del cliente: revisa el efecto concreto antes de aceptar. Si el modo de ejecución no admite esa interacción, la acción se rechaza con un enlace a la aplicación web.

Verificamos Claude Code 2.1.289 en producción el 28 de octubre de 2026: conexión, registro, corrección con aprobación o cancelación y consulta de transacciones. Las versiones posteriores y otros modos de ejecución necesitan su propia verificación. Si la interacción falla, consulta [solución de problemas](/ayuda/problemas).

Consulta también la [documentación de MCP de Claude Code](https://code.claude.com/docs/en/mcp).
