# Dashboard

Inicio shows the signed-in User's Dashboard for one DashboardPeriod. `DashboardModel` owns
`dashboardAtom`; the screen only renders it and calls the model.

- Opening Inicio loads the Dashboard once per WebSession; pull to refresh reloads it. A reload
  keeps the loaded Dashboard visible until the new one arrives; a failed read stays failed until
  the User retries.
- The period starts at this month. Choosing another period reads the server's
  `GET /dashboard/view?period=` projection, which applies that period to every period-bound
  Widget for that read only; the stored DashboardDocument is unchanged.
- An uninitialized Dashboard is initialized once, as on the web.
- Money is formatted exactly from the server's decimals; bar heights are a share of the largest
  bar and start at zero. Category colors are stable per Category.
- Tapping a Category opens Movimientos filtered to it and to the selected period. Recent
  transactions are not links until Movimientos owns transaction detail.
- A `401` retires the WebSession it was read under, never a newer one; a response that arrives
  after its WebSession retired is written only to that retired registry. Any other failure shows a retry without changing the session.

Commands: `period <DashboardPeriod>` and `category <CategoryId>`.
