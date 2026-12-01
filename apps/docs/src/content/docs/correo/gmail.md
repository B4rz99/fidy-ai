---
title: Reenvío automático desde Gmail
description: Reenvía a Fidy los correos de tus bancos para que registre tus gastos.
---

Gmail reenvía a tu dirección de reenvío los correos nuevos de tus bancos, y Fidy registra las transacciones que contienen. Si Fidy no puede leer un correo con seguridad, lo deja en **Por revisar** para que confirmes los datos antes de registrarlo.

Antes de empezar:

- Necesitas Gmail en un computador. La app de Gmail para celular no permite configurar el reenvío.
- Copia tu dirección de reenvío del chat de Fidy en WhatsApp. Termina en `@fidymail.com` y es personal: no la publiques.
- Solo se reenvían los correos que lleguen después de configurarlo. Los correos anteriores no se reenvían.

## 1. Agrega tu dirección de reenvío

1. Abre [Gmail](https://mail.google.com) en un computador.
2. Haz clic en **Configuración** (el engranaje) y luego en **Ver toda la configuración**.
3. Abre la pestaña **Reenvío y correo POP/IMAP**.
4. Haz clic en **Agregar una dirección de reenvío**, pega tu dirección de reenvío y continúa.

Gmail envía un correo de verificación a esa dirección. No necesitas copiar ningún código: Fidy confirma la verificación por ti y te avisa en WhatsApp. Cuando recibas el aviso, sigue con el filtro.

No actives **Reenviar una copia del correo entrante**: eso enviaría todos tus correos. El filtro reenvía solo los de tus bancos.

## 2. Crea el filtro de tus bancos

1. Copia esta búsqueda, que incluye todos los remitentes compatibles:

   ```text
   from:(BBVA@bbvanet.com.co OR DAVIbankInforma@davibank.com OR noreply@rappicard.co)
   ```

2. Pégala en la barra de búsqueda de Gmail y haz clic en **Mostrar opciones de búsqueda** (el ícono a la derecha de la barra).
3. Haz clic en **Crear filtro**.
4. Marca **Reenviarlo a** y elige tu dirección de reenvío.
5. Haz clic en **Crear filtro**.

Desde ese momento, Gmail reenvía a Fidy cada correo nuevo de esos remitentes. Fidy solo acepta correos de los remitentes compatibles; los demás no se registran.
