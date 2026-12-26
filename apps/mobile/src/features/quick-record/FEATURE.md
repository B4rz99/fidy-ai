# Quick record

"+" records a cash or other non-digital Transaction by hand. `QuickRecordModel` owns
`quickRecordAtom`: the draft and its `progress`, the recordings not yet saved (`pending`), the
Categories to choose from, and which detail is open (`opened`). `PendingRecordings` sends and stores
them. The screen only renders the state and calls the model.

- The draft has a direction, an amount in COP, a day, a Category, a Counterparty and notes. Only the
  amount is required. No day means today; no Category means the server assigns it.
- The amount is typed with the screen's own keypad, groups thousands while typing, and takes up to
  twelve digits and two decimals.
- Each detail opens in a centered pop-up over the dimmed screen. "Listo" or a tap outside closes it
  and keeps what was entered; choosing a Category closes it.
- Days are calendar days of the User's time zone. A Transaction is recorded at the start of its day
  there. iOS shows the system calendar; Android shows Fidy's own (`calendar.android.tsx`), because
  the system one follows the phone's language instead of Spanish.
- Recording is optimistic: it clears the draft, stays on "+" and confirms at once with a one-second
  toast at the top, on any tab. The User can record the next Transaction meanwhile. Recording again
  before an edit does nothing.
- Each recording waits in `pending` as `Sending` until the server answers. Its `retryKey` goes with
  every attempt, so attempts leave one Transaction for the 24 hours the server remembers the key. A
  recording whose answer was lost and that is sent again after that can be duplicated.
- An attempt that fails for lack of connection, a rate limit or a server error repeats after one, two
  and four seconds. After that, or at once when the server refuses it, the recording is `Failed`: a
  toast says which one and "Reintentar" sends it again. With several failures the toast shows the
  latest, then the others. It stays until the User retries it or swipes it up.
- Swiping the toast up hides that failure (`hiddenFailures`) and keeps the recording `Failed`; screen
  readers offer the same as the action "Ocultar". It shows again when Fidy comes back from the background
  or opens, because hiding is never stored.
- Up to four attempts run at once, so with many recordings and a server that does not answer, the last
  failure can take minutes to show.
- Pending recordings are kept in the WebSession's `outbox` in secure storage, so they end with the
  WebSession. Fidy writes them again and sends those still `Sending` when it opens, comes back or is unlocked, and shows the
  failed ones. While Fidy is locked it neither reads nor sends them.
- `occurredAt` is fixed when the User taps "Registrar", in the User's time zone, or the phone's while the
  User is not loaded, as on screen. Every attempt sends the same one, because the server refuses a
  key that comes back with other data.
- A recording the server found invalid gets a new key, or the server would repeat that refusal.
- A stored recording that this version cannot read is logged and dropped.
- An attempt runs only while its WebSession is current: a later one would carry the bearer of
  whoever logged in.
- Once a recording is saved Inicio reloads; until then it does not show the Transaction.
- The Categories load when the tabs open and again when "Categoría" opens without them; `categoriesFailed`
  tells the User that the list is incomplete.
- A `401` ends the WebSession. The draft lives in the WebSession's registry, so it ends with it, as do the
  pending recordings.

Commands: `detail` with `day`, `category`, `counterparty`, `notes` or `close`; `draft` with any of
`--direction`, `--amount`, `--day`, `--category`, `--counterparty` and `--notes` (`--day today` and
`--category automatic` go back to the initial choice), `record`, `retry-recording`,
which is the toast's "Reintentar", and `hide-failure` with a `retryKey`, which is swiping it up.
