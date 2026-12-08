---
title: Conectar desde Claude o ChatGPT
description: Busca Fidy en el directorio de tu agente o agrega la URL del servidor y crea tu cuenta en la misma revisión.
---

La forma más simple de empezar es buscar Fidy en el directorio de Claude o de ChatGPT. No necesitas copiar contraseñas, tokens ni códigos: la conexión se autoriza con OAuth en una sola pantalla de Fidy y, si es tu primera vez, tu cuenta se crea en esa misma revisión.

## Busca Fidy en el directorio

### Claude

1. Abre el [directorio de conectores de Claude](https://claude.ai/directory) y busca **Fidy**; si aún no aparece, agrega la URL `https://api.fidyapp.com/mcp` como conector remoto.
2. Selecciona **Conectar**. El navegador abre la revisión en `app.fidyapp.com`; verifica el dominio antes de continuar.

### ChatGPT

1. Abre el directorio de plugins de ChatGPT y busca **Fidy**; si aún no aparece, agrega la URL `https://api.fidyapp.com/mcp` como servidor remoto.
2. Instala el plugin. El navegador abre la revisión en `app.fidyapp.com`; verifica el dominio antes de continuar.

## Revisa la conexión

La revisión muestra en una sola pantalla el nombre declarado por el cliente, los permisos solicitados y la duración del acceso. El nombre no certifica la identidad del programa. La conexión propone **Consultar** y **Crear y modificar**, suficientes para registrar y corregir desde la primera autorización; puedes desmarcar lo que no quieras conceder. La duración preseleccionada es 365 días, con 7, 30 y 90 días como alternativas. Al acercarse el vencimiento, Fidy te avisa para reconectar.

- **Si es tu primera vez**, la misma pantalla presenta la autorización de tratamiento de datos personales. Acéptala y elige **Continuar con Google** o **Continuar con Microsoft**: tu cuenta Fidy se crea en ese momento y el agente queda conectado. No hay un registro aparte.
- **Si ya tienes cuenta**, continúa con el mismo proveedor de siempre o selecciona **Conectar** si ya iniciaste sesión.

Cancelar no concede acceso ni crea la cuenta.

## Registra tu primer gasto

De vuelta en tu agente, escríbele en tus propias palabras, por ejemplo:

> Registra un almuerzo de 25 mil pesos de hoy.

El agente usa las herramientas de Fidy y te muestra el registro creado. Comprueba el monto, la fecha y la categoría; si algo no corresponde, pide la corrección en el chat: «corrige el monto a 26 mil». Las correcciones modifican el mismo registro y no requieren otra pantalla.

## Deja que el agente configure tu correo

Después del primer registro, el agente te ofrece la captura automática de los correos de tus bancos y te pregunta antes de tocar cualquier configuración de tu correo. Si aceptas, el agente te entrega tu dirección de reenvío personal y el filtro exacto de Gmail para los remitentes compatibles, te acompaña en la configuración y prueba la captura con un reenvío manual del último correo de tu banco. Los pasos manuales están en la [guía de Gmail](/correo/gmail).

## Si el directorio no está disponible

Si Fidy aún no aparece en el directorio, agrega la URL `https://api.fidyapp.com/mcp` como servidor remoto en cualquier cliente con MCP remoto por HTTP y OAuth; sigue la [guía de MCP](/conectar/mcp). En una terminal, usa [Claude Code](/conectar/claude-code) o [Codex](/conectar/codex).
