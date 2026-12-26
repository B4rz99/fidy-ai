# Quick record

"+" records a cash or other non-digital Transaction by hand. `QuickRecordModel` owns
`quickRecordAtom`: the draft, how far its recording got (`progress`) and the Categories to choose
from, and which detail is open (`opened`). The screen only renders it and calls the model.

- The draft has a direction, an amount in COP, a day, a Category, a Counterparty and notes. Only the
  amount is required. No day means today; no Category means the server assigns it.
- The amount is typed with the screen's own keypad, groups thousands while typing, and takes up to
  twelve digits and two decimals.
- Each detail opens in a centered pop-up over the dimmed screen. "Listo" or a tap outside closes it
  and keeps what was entered; choosing a Category closes it.
- Days are calendar days of the User's time zone. A Transaction is recorded at the start of its day
  there. iOS shows the system calendar; Android shows Fidy's own (`calendar.android.tsx`), because
  the system one follows the phone's language instead of Spanish.
- Recording sends `POST /transactions` again only when the server limited the request, and only
  while the same WebSession is current: a later attempt would carry the bearer of whoever logged in.
  While it is `Recording`, edits and a second recording are ignored.
- `Recorded` clears the draft, reloads Inicio and stays on "+". `recorded` keeps the last
  Transaction's id, and a toast at the top confirms each new one for a second, also while the User
  types the next or looks at another tab. Recording again before an edit does nothing.
- The Categories load when the tabs open and again when "Categoría" opens without them; `categoriesFailed`
  tells the User that the list is incomplete.
- `Refused` means the server did not record it: the draft stays and can be recorded again.
- `Uncertain` means the answer was lost, so the Transaction may exist. `uncertain.retryKey` goes
  with the next attempt, so recording the same draft again cannot duplicate it, and neither can the
  phone's network library, which may resend a request by itself. An edit or a tap on the toast starts
  another recording. After a lost answer Inicio reloads and the toast links to it, so the User can
  check first. The toasts of `Refused` and `Uncertain` stay until a tap or the next edit.
- A `401` ends the WebSession. The draft lives in the WebSession's registry, so it ends with it.

Commands: `detail` with `day`, `category`, `counterparty`, `notes` or `close`; `draft` with any of
`--direction`, `--amount`, `--day`, `--category`, `--counterparty` and `--notes` (`--day today` and
`--category automatic` go back to the initial choice; without flags it only dismisses a
toast), and `record`.
