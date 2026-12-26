# Dashboard

Inicio is a fixed summary followed by the User's transaction history. `DashboardModel` owns
`dashboardAtom` (the summary), `feedAtom` (the history) and `focusedBarsAtom` (the focused bar of each
Currency); the screen only renders them and calls the model.

- The summary reads the Categories and `GET /transactions/totals?period=` for the selected
  period, which the server resolves in the User's time zone. Per Currency, the server returns the
  exact spend and income totals and each Category's spend with its share of the spend, largest
  first; the app does no money arithmetic. One card per Currency shows the period's spend and
  income, then Category bars of spend only, in the server's order, each drawn relative to the
  largest share and starting at zero. Each bar holds its Category emoji. Tapping the
  card opens Movimientos; tapping a bar focuses it, dims the others and pops a floating bubble over
  it with its Category name and exact amount, and tapping the bubble opens Movimientos filtered to
  that Category and the selected period. A card keeps its focused bar until
  the User taps it again, the card has no bars, or the app is unlocked or logged out.
- The period starts at this month. Choosing another period reloads only the summary.
- The history reads `GET /transactions` newest first, `feedPageSize` records per page, and follows
  the server's continuation from its `next` suggestion. Each transaction is its own card under its
  day. The list asks for the next page several screens before its end, so older transactions
  arrive before the User reaches them; no loading row is shown. A failed page keeps the loaded
  history and is retried when the User next stops scrolling near the end. Day headings show the
  year for days outside the current year.
- Opening Inicio loads both once per WebSession, and so does each Transaction recorded from "+"; pull to refresh reloads both and keeps loaded
  content visible until the new content arrives; a failed refresh keeps it and shows a retry above
  it (`refreshFailed`). A failed first read shows a retry. A Category bar opens the period of the summary it belongs to.
- When the session is `UserUnavailable`, Inicio opens with both retries and asks the server for
  nothing. A retry, a pull to refresh or another period loads the User first, then both parts.
- Money is formatted exactly from the server's decimals with its Currency code. Category colors
  and emoji are stable per Category.
- A `401` retires the WebSession it was read under, never a newer one; a response that arrives
  after its WebSession retired is written only to that retired registry. A page that arrives after
  a reload replaced the history is dropped.

The profile button in the header opens Ajustes, which belongs to the [app lock](../app-lock/FEATURE.md).

Commands: `period <DashboardPeriod>`, `focus <Currency> <CategoryId>` (tap a bar; again
clears it), `category <CategoryId>`, `more` (load the next page) and
`refresh` (pull to refresh, and "Reintentar"). Tapping a summary card is `open movimientos`.
