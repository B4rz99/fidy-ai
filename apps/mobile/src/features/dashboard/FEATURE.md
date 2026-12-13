# Dashboard

Inicio is a fixed summary followed by the User's transaction history. `DashboardModel` owns
`dashboardAtom` (the summary) and `feedAtom` (the history); the screen only renders them and calls
the model.

- The summary reads the Categories and `GET /transactions/totals?period=` for the selected
  period, which the server resolves in the User's time zone and returns with the totals: one exact total per Category, direction and Currency
  from the server's Transaction aggregates. One card per
  Currency shows the period's spend, Category bars sorted by spend (a share of the largest bar,
  starting at zero) and the period's income. Tapping the card opens Movimientos; tapping a bar
  opens Movimientos filtered to that Category and the selected period.
- The period starts at this month. Choosing another period reloads only the summary.
- The history reads `GET /transactions` newest first, `feedPageSize` records per page, and follows
  the server's continuation from its `next` suggestion. Each transaction is its own card under its
  day. The list asks for the next page several screens before its end, so older transactions
  arrive before the User reaches them; no loading row is shown. A failed page keeps the loaded
  history and is retried on the next scroll.
- Opening Inicio loads both once per WebSession; pull to refresh reloads both and keeps loaded
  content visible until the new content arrives. A failed first read shows a retry.
- Money is formatted exactly from the server's decimals with its Currency code. Category colors
  and emoji are stable per Category.
- A `401` retires the WebSession it was read under, never a newer one; a response that arrives
  after its WebSession retired is written only to that retired registry. A page that arrives after
  a reload replaced the history is dropped.

Commands: `period <DashboardPeriod>`, `category <CategoryId>` and `more` (load the next page).
