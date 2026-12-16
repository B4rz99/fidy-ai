import { DurableObject } from "cloudflare:workers";
import { type Recording, recording } from "./recording.test-fixture";

const recordedStatus = 204,
  entryKeyDigits = 8;

type LedgerEnvironment = Readonly<Record<string, never>>;

export class FixtureLedger extends DurableObject<LedgerEnvironment> {
  private readonly entries: Recording<string> = recording<string>();

  constructor(state: DurableObjectState, env: LedgerEnvironment) {
    super(state, env);
    this.ctx.waitUntil(
      this.ctx.blockConcurrencyWhile(() =>
        this.ctx.storage.list<string>().then((stored) => {
          for (const entry of stored.values()) this.entries.push(entry);
        })
      )
    );
  }

  override fetch(request: Request): Promise<Response> {
    if (request.method !== "PUT") return this.entries.answer(new URL(request.url));

    return request
      .text()
      .then((entry) =>
        this.ctx.storage
          .put(String(this.entries.items.length).padStart(entryKeyDigits, "0"), entry)
          .then(() => this.entries.push(entry))
      )
      .then(() => new Response(null, { status: recordedStatus }));
  }
}

const ledgerUrl = "https://fixture.invalid/ledger";

export const recordEntry =
  (ledger: DurableObjectNamespace) =>
  (entry: Readonly<{ name: string; value: string }>): Promise<void> =>
    ledger
      .getByName(entry.name)
      .fetch(ledgerUrl, { method: "PUT", body: entry.value })
      .then((response) => response.body?.cancel());

export const answerEntries =
  (ledger: DurableObjectNamespace) =>
  (query: Readonly<{ name: string; url: URL }>): Promise<Response> =>
    ledger.getByName(query.name).fetch(ledgerUrl + query.url.search, { method: "GET" });
