# Web sessions

Capability map for the Sesiones section of `/settings/account`. Product requirements remain in
GitHub issues.

## Behaviour

"Cerrar sesión en todos los dispositivos" posts `/web/session/logout-everywhere` under the bound
browser WebSession. The server revokes every WebSession of the User, browser cookies and Fidy app
bearers alike, and expires this browser's cookie; the page then completes logout and reloads
`/login`. The route is cookie-only: an app bearer cannot end other sessions. A failed or lost
response shows "No pudimos confirmar el cierre de tus sesiones" and keeps the User on the page, so
they can retry.
