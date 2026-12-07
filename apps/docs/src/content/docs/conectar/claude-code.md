---
title: Conectar Claude Code
description: Configura MCP remoto y autoriza Claude Code en Fidy.
---

En una terminal del proyecto donde usarás Claude Code, ejecuta:

```sh
claude mcp add --transport http fidy https://api.fidyapp.com/mcp
```

Abre Claude Code, ejecuta `/mcp`, selecciona Fidy y elige autenticar. Completa la [aprobación en Fidy](/conectar/mcp#conecta). Luego pide: «Consulta mis transacciones en COP».

## Registrar y corregir

La conexión ya propone Consultar y Crear y modificar, de modo que registrar y corregir transacciones funciona desde la primera autorización. Si prefieres solo consulta, desmarca Crear y modificar en la pantalla de Fidy antes de aprobar.

Solicita `dashboard` únicamente si necesitas ver o editar el tablero. Revisa siempre los permisos en la pantalla de Fidy.

## Confirmaciones

Usa un modo interactivo. Las correcciones requieren la confirmación nativa del cliente; sigue [la guía de corrección](/transacciones/registrar-corregir#corregir-con-mcp).

Verificamos Claude Code 2.1.289 en producción el 28 de octubre de 2026: conexión, registro, corrección con aprobación o cancelación y consulta de transacciones. Las versiones posteriores y otros modos de ejecución necesitan su propia verificación. Si la interacción falla, consulta [solución de problemas](/ayuda/problemas).

Consulta también la [documentación de MCP de Claude Code](https://code.claude.com/docs/en/mcp).
