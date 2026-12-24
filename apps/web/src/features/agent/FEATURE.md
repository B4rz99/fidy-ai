# Hosted Agent chat

Local functional control, 22 October 2026, revision `de6cbc88d194c526975005d5e5733375220cf169`:
the complete browser project passed 182 checks with three opt-in cost checks skipped under
reviewed Bun and one worker. This is browser functional evidence, not production availability
or concurrency capacity. The [incident evidence](https://github.com/B4rz99/fidy-ai/blob/8ddab8fedb4f8e62837017f99f0484ca065bd80a/docs/operations/audit-20261022-schema-mismatch.md)
retains the failed parallel diagnostics and the required live recovery checks.

Latest production audit, 22 October 2026: protected reads became unavailable after release
`ff37f818fbf86bc766e090dc5cba8ee746cdd80a`. The deployed standing query requires
`payment_source_context`, which is absent from production D1; read-only preparation reproduces the
missing-view error. This is confirmed code/schema mismatch evidence, not a renewed quota diagnosis.
The guarded rollback failed closed. [Incident evidence and deferred checks](https://github.com/B4rz99/fidy-ai/blob/8ddab8fedb4f8e62837017f99f0484ca065bd80a/docs/operations/audit-20261022-schema-mismatch.md)
record the recovery boundary. Earlier successes below remain dated evidence; they do not establish
availability after this deployment. No further production financial or access mutation was attempted.

A post-incident no-data greeting returned HTTP 503. Its exact editable draft and safe failure
feedback survived Accesos-to-Dashboard navigation, with no automatic hosted resubmission or false
assistant success. The reviewed-runtime hosted Turn/public recovery suite passed all 34 cases.

Current audit status, 22 October 2026: rebased onto deployed trunk
`20fd17a37458f54031c771d0b9e1de24a5e98933`. Fresh production metadata and Recurring
reads work after the D1 reset. A minimal greeting returned processing, and an explicit progress
read recovered exactly one assistant greeting with a successful delivery receipt. This exposes a
browser gap: known processing stopped at a manual check even when the reply became available.
A new built-browser regression failed with zero progress reads before the fix and passed afterward.
The conversation command observes that same Turn through progress reads that the server holds until
it settles; it never resubmits the message. A failed read is repeated within the Turn lifetime. A
settled refusal or an exhausted lifetime retains explicit recovery and blocks a new submission.
Privacy disposal stops pending reads. All twelve selected chat and
Recurring recovery/quiet-read browser checks passed. This change is local until its deployment is
recorded below.

The ordinary-language maintained-plan lookup still is not verified: the first retained read could
not be recovered, and a later lookup returned processing then `503 interrupted` when explicitly
checked after its delivery window. These observations do not prove a model fact error, an AI quota
refusal, or a database regression. The browser must be rerun promptly after deploying automatic
observation. Accepted hosted lifecycle approval, stop persistence and Dashboard title edit/restore
remain separate live checks. No financial mutation, new access grant or deletion was submitted by
chat in this continuation.

Current audit status, 21 October 2026: the latest production greeting and private live-provider
conformance suite passed, so the earlier AI quota refusals below are historical observations.
The User confirmed that the current production database failures are caused by D1 quota exhaustion.
Production testing is paused until database recovery. Maintained-plan lookup guidance has local
and private-provider coverage but still needs a deployed, fresh canonical-read comparison;
natural-language lifecycle approval and Dashboard edit/restore remain live gaps. No production
write or access grant is needed for the continuing local tests.

Local chat-lifetime fix, 21 October 2026: a new built-browser check reproduced a lost closed-chat
reply when navigating from Transactions to Budgets. Those routes mounted different conversation
owners. The application frame now retains one provider while independently authorized routes
continue to control chat visibility. The exact check failed before the fix and passed afterward.
All 23 combined chat/Accesos/OAuth/session browser checks passed, including closed-reply visibility,
Privacy and authentication-replacement disposal, failed and quota-refused drafts across sibling-route
navigation, consecutive replies,
uncertain progress and identical receipt retry without replaying the original message. Hosted
responses are controlled HTTP evidence; these checks neither execute model-driven financial
changes nor establish production recovery during the D1 outage.

Production D1-reset continuation, 20-10-2026 in Bogotá (21-10-2026 UTC):
[deployment 39525764609](https://github.com/B4rz99/fidy-ai/actions/runs/39525764609)
passed and API health reported release `da6dc816e10655f8b21fe13d8e61801d0f9d4c1c`. Before promotion, explicitly retrying
the preserved no-data greeting on the previous release produced one User message and one
assistant greeting, then unlocked the composer. After promotion, the natural-language request
to stop only `PRUEBA QA CHAT RECURRENTE 20261017` from 17 October returned HTTP 429 and
the browser's decoded provider-quota feedback. Its exact draft remained editable; no successful
assistant entry or approval appeared. Dismissing chat, navigating to Dashboard and reopening chat
preserved the exact draft without another hosted submission. Dashboard catalog/view returned 200.
An independent fresh Recurring read still showed the fixture as Activo with its 18 November
occurrence. The merged discovery fix is now deployed, but live lifecycle approval and Dashboard
chat edit/restore remain unverified because Workers AI quota is unavailable. D1 recovery does not
establish AI availability. No financial mutation was approved, and no fixture deletion or access grant was
submitted in this continuation.

Component-suite references below are historical evidence. Current UI verification uses the browser journeys in the rerun commands; component tests have been removed under the repository test policy.

Rebased live audit, 2026-10-14, production `a387f50fb5`: the remote Workers AI conformance probe passed, after 43 deterministic prerequisite checks. A production greeting produced one visible assistant reply. An ordinary Spanish Dashboard title edit failed on three explicit submissions with its draft retained; the observed retry returned HTTP 503. Closed Core telemetry showed a successful provider request followed by `model_response_rejected` on the first model round, before any canonical tool executed. The title remained unchanged. A separate synthetic request using the same installed tool catalog successfully proposed `dashboard.getDashboard`; it did not execute canonical operations. These results establish intermittent first-round output rejection, not quota exhaustion or a successful live Dashboard edit.

The Turn loop now permits exactly one repair of an `InvalidOutput` first round, using the existing one-shot recovery authority and format feedback. Repair runs only before any tool call, retains the original request, and shares the original deadline and iteration budget. Repeated malformed output still terminates safely. Live verification of this patch is pending deployment.

Audit continuation, 2026-10-12, base `8d57b9f42a2`: the non-mutating live remote-binding conformance retry again stopped at `canonical_query` with `ProviderQuotaExceeded`; its 38 deterministic prerequisite checks passed. No canonical tool executed in that probe. The focused rendered chat/application rerun passed all 27 checks, including failed-draft retention, explicit retry, consecutive replies and delivery recovery. This closes the current local rerun but does not resolve or reclassify the earlier ordinary-language Dashboard HTTP 503 or redundant deletion question. Live diagnosis remains blocked by the provider refusal; no speculative prompt/runtime change was made.

Non-AI regression, 2026-10-12: the full 449-check web suite passed with bounded concurrency, including chat draft retention, consecutive replies, visible-delivery acknowledgment and receipt retry. The selected real Worker/D1 Transaction/Dashboard/HostedTurn run passed 302 checks, including hosted authority and exact confirmation scenarios with deterministic inference. This closes the current local regression rerun, not the unresolved live ordinary-language Dashboard edit or redundant deletion question; those still require Workers AI availability.

Quota-reset retry, 2026-10-12: after the User reported a reset, two explicit production greetings still produced the daily-limit failure with the draft retained and no assistant reply. Network inspection of the second request confirmed HTTP 429 from `/web/hosted-turns` with the closed status `provider_quota_exceeded`. The independent remote-binding conformance script, using the approved `@cf/google/gemma-4-26b-a4b-it` model and synthetic inputs, also refused its first live check with `check=canonical_query category=ProviderQuotaExceeded`. Its prerequisite deterministic suite passed all 38 checks. Ordinary-language Dashboard edits and redundant deletion confirmation therefore remain unverified after reset; no new production fixtures or mutations were created in this retry.

This is a capability and verification map for the authenticated floating chat, not a separate specification. Product requirements and fixes remain in GitHub issues.

Production retest, 2026-10-14, release `c9bdf41e721d9d88f93d83ff1f7e9a526d1fd2d5` ([PR #1310](https://github.com/B4rz99/fidy-ai/pull/1310)): greeting and Bogotá today/tomorrow queries each produced one User/assistant pair with no delivery confirmation control. The direct Widget rename still failed, including an explicit retry: both the first and repair provider calls succeeded, but both outputs were rejected before canonical execution. The first-round repair is therefore not a verified resolution of this live failure. A subsequent explicit `dashboard.getDashboard` query succeeded; the next natural-language rename produced the exact host challenge. Confirmation persisted the temporary heading, and a second chat edit restored the original heading and label, verified after reload. No Transaction or Budget changed. A synthetic request with prior Dashboard tool evidence still correctly chose discovery, so it did not reproduce the production rejection. Closed diagnostics now distinguish rejected tool arguments from rejected provider responses; neither records provider content, arguments or chat text. Further direct-request verification remains open.

## Behaviour and verification

Post-rebase diagnosis, 2026-10-14: on `6708a0e76cf9e0c82157c0caa5e3fe12b2231dae`, the direct Spanish Widget rename failed again. Closed trace `2a2dd68b9b3c77c38123566ddf59b987` showed an invalid first round, a successful repair, successful read-only `dashboard.getDashboard`, then rejected output in the following model round. The first-round repair was already consumed; no title change occurred. This is also a continuation-output failure, not only an initial discovery failure. [PR #1314](https://github.com/B4rz99/fidy-ai/pull/1314) deployed as `30f585ceb1a811a97c523251ea6bd0bee13fc07f` with separate closed rejection codes and no raw output logging. Its explicit production retry instead failed with `capacity_exceeded` before tool execution (trace `9fe36bda90571227c97c22f08f0c2e33`); the UI retained the draft and displayed the daily-limit explanation. Deployment passed despite that refusal. The new diagnostics do not establish a root-cause fix; classified malformed-output reproduction still requires available inference.

Effect 4.0.2 retest, 2026-10-14, production `6708a0e76cf9e0c82157c0caa5e3fe12b2231dae`: a brief greeting again produced one User message and one assistant reply with no confirmation control. Dashboard reads temporarily returned HTTP 429 with `rate_limited` and the concurrent/recent-request explanation; a later retry loaded the Widgets, while the catalog retained its separate retry state. This refusal is not evidence of Workers AI quota exhaustion. The local observation/telemetry regression passed all 22 checks on Effect 4.0.2. Ordinary-language title editing still needs the classified live diagnosis above.

| Capability         | Implemented behaviour                                                                                                                                                                                                                                                                                        | Verification and limits                                                                                                                                                                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversation       | One User message followed by one assistant reply. A visible successful reply is acknowledged automatically; ordinary conversation has no receipt confirmation button or success footer.                                                                                                                      | `application.test.tsx` exercises two consecutive replies and exact delivery requests. Production on 2026-10-12 returned one reply per message for a greeting, follow-up and owned test Transaction query on release `d1a1151efb38776ea3c11b257a9db989e3592d5c`.                                                                     |
| Lifetime           | Dismissal and navigation retain the draft and mounted conversation. Logout discards them. Visible history is bounded to 40 entries; the browser does not persist conversation state.                                                                                                                         | Application tests exercise dismissal, navigation, closed replies and logout.                                                                                                                                                                                                                                                        |
| Visibility         | A reply received while closed is acknowledged only once it is visibly rendered in an open chat and visible document.                                                                                                                                                                                         | Application tests plus `visible-reply.test.tsx`; these use controlled transport responses.                                                                                                                                                                                                                                          |
| Failure            | A failed proposal retains the draft, removes its temporary User entry and allows another submission. Processing or uncertain execution blocks a new submission until the retained Turn is checked.                                                                                                           | Code in `conversation.ts`; progress recovery has an application test. Two rendered regressions verify exact draft retention and duplicate-free explicit retry for generic failure and quota exhaustion.                                                                                                                             |
| Delivery recovery  | A failed delivery receipt retains the exact reply and receipt. An explicit connection retry resends the receipt, not the original message or mutation.                                                                                                                                                       | Application test verifies identical receipt bodies and blocks submission until delivery succeeds.                                                                                                                                                                                                                                   |
| Transaction tools  | Hosted inference uses installed canonical operations; Transaction capture, correction, query and deletion retain their authority and Audit checks.                                                                                                                                                           | Core and actual local Worker/D1 tests, with deterministic inference. They do not prove live model decisions.                                                                                                                                                                                                                        |
| Dates              | A date without a time in Bogotá must resolve to local midnight, represented as 05:00 UTC.                                                                                                                                                                                                                    | Hosted inference conformance rejects UTC midnight for that request. Live date-only capture and correction passed on the deployed React artifact, with reload/detail verification below.                                                                                                                                             |
| Sensitive mutation | Exact mutation confirmation is separate from automatic reply delivery. Deletion requires a challenge bound to the observed owned Transaction and is consumed once.                                                                                                                                           | Worker/D1 deletion confirmation regression. Live exact deletion and browser read-after-delete passed on 2026-10-12; unnecessary informal confirmation remains an observed model-behaviour gap.                                                                                                                                      |
| Proposal decline   | A delivered pending confirmation offers an explicit discard. Declining archives the proposal and its outcome into bounded history, resumes the composer, and makes the staged challenge unreachable. Discard is withheld until delivery settles, so a later submission cannot meet an unsettled server Turn. | `conversation-state.test.ts` covers the archive, the withheld discard while a confirmation is in flight or a receipt is unconfirmed, and replies without confirmation.                                                                                                                                                              |
| Provider quota     | Recognized daily-allocation refusal returns safe quota-specific copy. The draft is retained, no reset time is promised and no automatic resubmission occurs.                                                                                                                                                 | Production provider request on 2026-10-11 returned HTTP 429 with daily free allocation exhausted. Adapter and Worker/D1 regressions pass. The patch deployed with release `d1a1151efb38776ea3c11b257a9db989e3592d5c`; successful live inference resumed on 2026-10-12. Live quota-refusal UI is not established by those successes. |

## Owners

- `feature.tsx` composes the chat window, messages, composer and recovery actions. Its provider
  retains the conversation, draft and popup state across product routes inside `ApplicationFrame`.
- `conversation.ts` owns submission, bounded history, pending state and exact delivery receipts.
- `visible-reply.tsx` reports committed visible replies; presentation does not decide receipt transitions.
- Server HostedTurn owns admission, inference, canonical tool execution, confirmation and retained delivery evidence. Workers AI is a provider boundary, not browser authority.

## Evidence and remaining checks

Production continuation, 20-10-2026: the discovery fix is merged in PR #1389, but deployment
remains blocked. The protected signed database proof in [run 39455413477](https://github.com/B4rz99/fidy-ai/actions/runs/39455413477)
reported daily D1 quota exhaustion; live Workers AI conformance had passed independently.
A no-data greeting returned HTTP 503 and preserved its exact editable draft without an assistant
success message, pending submission or automatic retry. Existing conversation entries remained.
The three built-browser recurring host-review checks passed, including recovered review and the
negative model-prose case. Production lifecycle and Dashboard mutation checks remain pending;
see the [recurring release evidence](../recurring/FEATURE.md#release-and-broader-rerun-20-10-2026).

The 20-10-2026 production rerun restored successful signed-in date and recurring reads, with
automatic delivery acknowledgement and retained conversation across month navigation. It exposed
a separate missing discovery step: a recurring stop request asked for `expectedRevision` instead
of reading it. The stricter two-round live check and follow-up are recorded in the
[recurring audit](../recurring/FEATURE.md#quota-reset-verification-20-10-2026). The full synthetic
provider probe passed after the fix; production mutation approval still needs its deployed rerun.

Quota-reset provider check, 2026-10-17: the strict remote Workers AI conformance probe passed
with HTTP 200 and `outcome: conforming`, after all 47 deterministic inference checks passed.
The installed adapter correctly proposed query, capture, Correction, deletion, date-only and
recurring lifecycle operations, retained exact Money/time expectations, recovered bounded
invalid output and produced Colombian Spanish structured output. The probe executes no canonical
mutations. Production health reported `available` at `15a3408c229e9e4365da4c6ccba377a6d8865010`.
This establishes provider availability and the corrected lifecycle schema at the observation time;
it does not establish successful natural-language Dashboard editing, redundant-confirmation
removal or a completed browser lifecycle approval. Those remain separate end-to-end checks.

The same release then completed two consecutive browser Turns: Bogotá today/tomorrow were
17/18 October, and a November planning query correctly returned no plans. Each produced one
User/assistant pair, with automatic delivery acknowledgement and no receipt-confirmation control.
A fictional `PRUEBA QA CHAT RECURRENTE 20261017` plan was created through ordinary controls with
an unknown COP amount, monthly cadence and first date 18 October. Its natural-language stop
request returned `processing`. Both explicit recovery attempts failed at OPTIONS preflight with
404 on `/web/hosted-turns/progress`; no progress POST reached Core, and the composer correctly
remained locked rather than replaying the uncertain request. An independent public OPTIONS
request reproduced 404. Core owned the route, but public ingress omitted it from its route,
preflight and session-forwarding sets. A seven-check public-ingress regression failed four checks
before the fix; all seven passed after sharing the three hosted-browser paths across those sets.
The existing cancellation and telemetry checks also passed (11 checks total). Origin restrictions,
POST-only methods, cookie forwarding, session binding and no-store responses remain enforced.
A scoped read-only D1 diagnostic subsequently found the retained Turn `interrupted`, with two
recorded tool calls and no delivery proposal; it wrote zero rows. This does not establish a
successful lifecycle change. [PR #1358](https://github.com/B4rz99/fidy-ai/pull/1358) contains the
ingress fix. Deployment and recovery of the retained production Turn still need verification;
the synthetic plan has not yet been claimed as stopped.

The merged ingress fix at `6ebada00c01afa5b33acd06f99657a1dc0487099` passed CI, but both
attempts of [production run 39054872325](https://github.com/B4rz99/fidy-ai/actions/runs/39054872325)
failed the stable Worker-pair capture before candidate upload. The live release remained
`15a3408c229e9e4365da4c6ccba377a6d8865010`. Session binding and consent returned HTTP 503;
scoped Core telemetry showed platform outcome `ok`, 4–5 ms CPU and no platform exception.
The independently read D1 and R2 recovery generations matched. D1 analytics over an 18-hour
window reported 102,734 rows written across the ten returned query groups, including 71,018
recovery-assertion writes in the earlier top-five query sample. This suggests D1 write-quota
exhaustion; it does not establish a provider quota error or an exact UTC-day account total.
The authenticated Cloudflare dashboard was unavailable without sign-in. No quota, registry,
deployment safeguard or billing setting was changed.

A native D1 regression reproduced one write for a successful recovery assertion. Replacing its
INSERT with a read-only SQL assertion reduced that batch to zero rows written. The assertion
still runs inside the native atomic batch and aborts on missing or mismatched generations;
an additional regression proves that a later failed assertion rolls back earlier writes and
the generation update. The combined recovery, restore, orchestration and recurring-plan suite
passed 25 checks. This is local evidence; deployment and the retained hosted Turn still require
production verification.

On 2026-10-11 at revision `b131e61435ec63c57470f57ed1ad3409261f0005`, the combined Transactions/chat rendered feature suite passed 50 checks; `application.test.tsx` passed 24 checks; Transactions and hosted-session Core tests passed 33 checks. Counts include neighbouring capabilities and are not all chat tests.

The deterministic hosted inference suite passed 37 checks, including date-only conformance. The combined Transaction/HostedTurn actual local Worker/D1 suite passed 187 checks, including exact once-only deletion confirmation. The built-browser Transactions journeys passed 14 checks. Across these commands, 345 checks passed; no live model call was required.

The quota-feedback patch on release base `a2483f5dd1939fc3c3a37887c4e93c8081893666` passed all 27 current rendered chat/application checks. This includes two consecutive messages, delivery recovery, and exact failed-draft retention followed by explicit retry without duplicate messages. The expanded provider adapter suite passed 38 checks, including raw binding and REST quota formats and capacity refusal.

Earlier deployment attempts for [PR #1204](https://github.com/B4rz99/fidy-ai/pull/1204) were blocked by live Workers AI conformance. Earlier runs reported `ProviderUnavailable`; a direct provider diagnostic confirmed exhausted daily free allocation. Quota classification merged in [PR #1213](https://github.com/B4rz99/fidy-ai/pull/1213), and the sanitized preflight diagnostic was corrected in [PR #1218](https://github.com/B4rz99/fidy-ai/pull/1218). The subsequent [production run](https://github.com/B4rz99/fidy-ai/actions/runs/38148906550) at `55f0e03e4afb22f11848f7f2b5bb7d8cc45a77fb` refused deployment with `check=canonical_query category=ProviderQuotaExceeded`. That historical failure was resolved by [PR #1223](https://github.com/B4rz99/fidy-ai/pull/1223): quota exhaustion defers live AI conformance without blocking deployment. Production release `d1a1151efb38776ea3c11b257a9db989e3592d5c` deployed successfully on 2026-10-11. On 2026-10-12, the existing signed-in browser completed a greeting, follow-up and read-only query for `PRUEBA QA CHAT 20261010`. The reply reported COP 3,456, Mercado and 10 October at local midnight in Bogotá, matching the previously observed fixture. Each exchange had exactly one User entry and one assistant reply with no receipt confirmation control. These reads do not establish new capture, correction or deletion behavior.

Remaining checks:

- Rejected proposal/draft recovery now has two passing rendered regressions: generic unavailability and daily quota exhaustion. Explicit resubmission produces one User/assistant pair; no automatic replay occurs.
- Quota classification is implemented for bounded JSON HTTP 429 provider responses with documented code 3036 or production-observed code 4006. Capacity code 3040 remains generic transient unavailability. The adapter suite passed 38 tests and the actual Worker/D1 regression passed: the Turn is retained as failed, with no assistant reply or raw provider detail. Deployment is complete; the live quota-refusal UI rerun passed below.
- Greeting, follow-up and owned Transaction query passed live on 2026-10-12. Date-only correction also passed on the React artifact described below. New date-only capture also passed below. Exact hosted deletion also passed below, with one assistant response per submitted message.
- Browser history and Dashboard totals exclude the three deleted fixtures, as observed below. A bounded read-only production D1 query subsequently confirmed one retained SourceAttestation for each deleted fixture and three successful deletion Audit entries for the owning User on 2026-10-12 UTC. Audit metadata has no per-Transaction reference, so that count cannot independently attribute each entry to a fixture. The query made no writes.
- The three action-time-approved chat fixtures were cleaned up below. Other pagination/Transactions fixtures were not approved and remain untouched.

## Rerun

```sh
bun run --cwd apps/web test src/features/agent src/application.test.ts
bun run --cwd apps/server test:pure src/agent/hosted-agent-session.pure.test.ts --coverage.enabled=false
bun run --cwd apps/server test:hosted-inference
bun run --cwd apps/server test:cloudflare src/agent --maxWorkers=1
```

Local deterministic inference and transport fixtures do not prove live Workers AI availability or production model behaviour. Record deployment revision and observed outcomes separately when resuming the production checklist.

Production React audit, 2026-10-12, release `274f64ecdb1ff2d2997ecc52202d9e446e361653`: a read-only turn answered today as 12 October 2026 in America/Bogota, and the follow-up answered tomorrow as 13 October. Both User/agent pairs remained visible in order with no delivery-confirmation control. This proves inference availability at the observation time, not remaining daily quota.

For the existing synthetic `PRUEBA QA FECHA CHAT 20261010`, the model proposed `occurredAt: 2026-10-11T05:00:00.000Z` for 11 October in Bogotá, changing no amount/category. Exact mutation challenge confirmation returned “Operación confirmada”. A production reload and Transaction detail showed 11 October 2026 and the unchanged COP 1,234 amount. This establishes date-only correction and read-after-save. The fixture remains at that verified date pending cleanup; it does not establish new capture or deletion. Permanent deletion requires action-time confirmation of the exact current fixture details.

New date-only capture also passed live on the same release: the request created synthetic `PRUEBA QA CAPTURA CHAT 20261012`, Gasto, COP 1, category Otros, for 11 October 2026 in America/Bogota. One User message received one “Operación completada” reply. A browser reload and detail read verified the name, COP 1, Otros and 11 October. This new fixture also requires explicit permanent-deletion confirmation before cleanup.

Production cleanup, 2026-10-12, deployed release `804b122e7f68eec439f165b42cf99b6aedff99f1`: after explicit action-time approval, the agent verified and deleted only `PRUEBA QA CHAT 20261010` (COP 3,456, Mercado, 10 October), `PRUEBA QA FECHA CHAT 20261010` (COP 1,234, Otros, 11 October), and `PRUEBA QA CAPTURA CHAT 20261012` (COP 1, Otros, 11 October). Each deletion used its own host-emitted exact `CONFIRMAR` challenge and returned “Operación confirmada”. Reloaded Transactions contained 99 rows with none of these names, COP 2,500 income and COP 1,697 spending. Reloaded Dashboard monthly totals matched. This establishes browser read-after-delete and aggregation, not direct production Audit/SourceAttestation retention.

Observed live gap: before each host challenge, the model asked an informal “¿Deseas eliminar esta transacción?” question, despite provider guidance assigning confirmation to the host. No deletion occurred from that informal confirmation alone; the exact host challenge still enforced authority. This redundant question remains a UX finding, not a completed fix.

Further production diagnosis, 2026-10-12: an ordinary-language Dashboard-title request failed twice on the earlier audit User and twice after the User reported switching accounts. The failed draft remained available for explicit retry. A greeting and canonical Dashboard-title query succeeded with one User/assistant pair each. Supplying the exact canonical title-edit envelope produced the host challenge; confirmation, reload, restoration and another reload succeeded. These comparisons establish a live failure while handling ordinary-language title requests, but do not identify its cause or establish a fix. A later earlier-account retry also reached a valid challenge, so the failure is intermittent.

A separate synthetic, non-mutating proposal probe used the installed Workers AI adapter and the approved model through Wrangler's remote AI binding. It returned the closed category `ProviderQuotaExceeded`; no canonical mutation executed and no raw model output was recorded. That refusal does not classify the earlier production HTTP 503 failures. Wrangler's local harness initially stalled under Bun and ran after switching to Node. A foreign Dashboard test token subsequently appeared in the newly selected account, so production mutation tests paused pending confirmation that the account is isolated from the other active task.

After the User confirmed the other agent had paused, production testing resumed on release `9aafe8db5498df4f875d65371239d877b6a24abf`. An ordinary-language title request and a separate read-only greeting both received HTTP 429 from `/web/hosted-turns`; the title response contained only the closed status `provider_quota_exceeded`. The UI displayed the daily-limit explanation, retained each failed draft and allowed explicit resubmission. No assistant success message or Dashboard mutation appeared. This closes the live quota-feedback check, while leaving the earlier intermittent ordinary-language edit failure undiagnosed until inference is available.

Recurring planning audit, 2026-10-15: production release `d4a7c1cc0d` answered a November request
with the exact owned COP 2 and USD 3 plans and dates in one assistant reply. The write request
then exposed an informal question followed by an internal JSON/CONFIRMAR challenge. The current
follow-up adds structured, host-issued browser lifecycle approval with a readable owner-supplied
summary, preserves exact confirmation authority and stage/recovery semantics, and prevents model
prose from creating an approval button. Live write verification remains pending its deployment.

Live channel continuation, 20 October 2026: computer use sent exactly one non-mutating audit greeting
in the existing Kapso Sandbox WhatsApp conversation. WhatsApp marked it delivered, and Kapso recorded
the matching inbound message. Its first Fidy callback returned 429 with the closed status
`provider_quota_exceeded`; Kapso retried and recorded 200. No outbound assistant reply appeared in the
observed conversation. This establishes inbound delivery and callback retry, not a successful
back-and-forth or a fix for the earlier intermittent failures. D1 availability did not establish
Workers AI availability. No raw provider payload, credential or unrelated conversation is retained
as audit evidence. Hosted recurring lifecycle approval remains unverified in Production.

Production morning retry, 21-10-2026 Bogotá, release
`d50938e433193ba07e0207f0193f4f8881526f5a`: a single no-data greeting explicitly requested no
financial reads or writes. The browser again displayed the daily-limit feedback, removed the
failed message from successful history, and preserved the exact editable draft. This presentation
is selected only by the declared `HostedTurnQuotaExceeded` response with
`status: provider_quota_exceeded`; the separate capacity refusal does not select it. Successful
inference and remaining natural-language mutation checks are still unverified. No automatic retry
or financial mutation was requested.

Production continuation, 21-10-2026, releases `6f2a14e8cd` and `f2c42e319a`: the no-data greeting
returned exactly one User message and one assistant greeting, with the composer cleared and
available for the next message. Workers AI was available. A read-only request for the visible
`PRUEBA QA CHAT RECURRENTE 20261017` plan first substituted historical recurring detection and
reported no match. An explicit maintained-plan query then described an occurrence as
`unconfirmed` and reported overdue 18 October as its next date; the Recurrentes UI independently
showed an active plan and the upcoming 18 November occurrence. No mutation was approved or executed.

The follow-up guidance distinguishes maintained plans from historical detection and plan lifecycle
from occurrence status, and requires future dates relative to canonical `today`. A new synthetic
live-provider conformance case includes a past unconfirmed occurrence and a future monthly date.
An initial free-prose checker comparison failed with the previous guidance and passed with the
corrected guidance. Review then exposed ambiguous substring acceptance, so the final synthetic
probe uses an exact two-field JSON answer contract and rejects contradictory or extra evidence.
Both previous and corrected guidance passed that final live probe; it is regression coverage,
not causal proof that the intermittent natural-language failure is fixed. The corrected guidance
passed the complete live Workers AI conformance suite. The checker
accepts a future date derived from the complete canonical schedule without requiring an unnecessary
second read. Deterministic regressions reject historical substitution, an overdue next date,
occurrence status as plan lifecycle, and inactive text masquerading as active. These are private
provider/local checks; the corrected behavior still needs deployment and a production browser rerun.
