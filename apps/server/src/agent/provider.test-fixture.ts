import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { Data, Deferred, Effect, Option, Schema } from "effect";
import { recording } from "~/test-support/recording.test-fixture";

type Environment = { CONTROL: DurableObjectNamespace; INGRESS: Fetcher };

const browserBearerLength = 43;

const capacityTextLength = 2_000;

class BrowserRequestAborted extends Data.TaggedError("BrowserRequestAborted")<{
  readonly cause: unknown;
}> {}

class BrowserRequestFailed extends Data.TaggedError("BrowserRequestFailed")<{
  readonly cause: unknown;
}> {}

const completion = (content: string): Response =>
  Response.json({
    choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
  });

type FixtureTool = Readonly<{ name: string; arguments: string }>;

type BrowserReply =
  | Readonly<{ kind: "browser"; response: Promise<Response> }>
  | Readonly<{ kind: "other" }>;

const fixtureTool = (mode: string): FixtureTool => {
  const id = "22460000-0000-4000-8000-000000000020";

  if (mode === "/batch-capacity") {
    return {
      name: "operations__executeAtomicBatch",
      arguments: JSON.stringify({
        payload: {
          calls: [
            {
              callId: "22460000-0000-4000-8000-000000000011",
              operation: "memory.revise",
              input: {
                params: { id: "22460000-0000-4000-8000-000000000020" },
                payload: { text: "x".repeat(capacityTextLength) },
              },
            },
          ],
        },
      }),
    };
  }

  if (mode === "/batch" || mode === "/batch-absent") {
    return {
      name: "operations__executeAtomicBatch",
      arguments: JSON.stringify({
        payload: {
          calls: [
            {
              callId: "22460000-0000-4000-8000-000000000011",
              operation: "memory.forget",
              input: { params: { id } },
            },
            {
              callId: "22460000-0000-4000-8000-000000000012",
              operation: "dashboard.initializeDashboard",
              input: {},
            },
            {
              callId: "22460000-0000-4000-8000-000000000013",
              operation: "ingestion.enableEmailForwarding",
              input: {},
            },
          ],
        },
      }),
    };
  }

  if (mode === "/forget") {
    return { name: "memory__forget", arguments: JSON.stringify({ params: { id } }) };
  }

  return { name: "memory__recall", arguments: "{}" };
};

const forgedCommandLength = 64;

const textModes = [
  "/hang-after-query",
  "/batch",
  "/batch-absent",
  "/batch-capacity",
  "/forget",
  "/malformed",
  "/repair-after-query",
  "/invalid-after-query",
  "/unavailable-after-query",
  "/forge-confirmation",
  "/email-offer",
];

const KapsoSend = Schema.Struct({ body: Schema.Struct({ recipient: Schema.String }) });

const addressedTo =
  (recipient: string) =>
  (item: unknown): boolean =>
    Option.exists(
      Schema.decodeUnknownOption(KapsoSend)(item),
      (send) => send.body.recipient === recipient
    );

export class HostedProviderControl extends DurableObject<Environment> {
  private readonly browserClient = new AbortController();
  private readonly released = Deferred.makeUnsafe<void>();
  private readonly held = Deferred.makeUnsafe<void>();
  private readonly laterRoundHeld = Deferred.makeUnsafe<void>();
  private waiting = false;
  private compactionMode = "valid";
  private compactionCalls = 0;
  private compactionMessages: ReadonlyArray<unknown> = [];
  private readonly resumeCompaction = Deferred.makeUnsafe<void>();
  private readonly compactionHeld = Deferred.makeUnsafe<void>();
  private readonly structured = Effect.fn({ self: this }, function* () {
    this.compactionCalls += 1;

    if (this.compactionMode === "held") {
      yield* Deferred.succeed(this.compactionHeld, undefined);
      yield* Deferred.await(this.resumeCompaction);
    }

    return completion(
      this.compactionMode === "invalid"
        ? '{"other":"Resumen"}'
        : '{"compactedConversation":"Resumen anterior."}'
    );
  });
  private readonly configureCompaction = Effect.fn({ self: this }, function* (request: Request) {
    if (request.method === "POST") {
      const action = yield* Effect.tryPromise(() => request.text());

      if (action === "release") yield* Deferred.succeed(this.resumeCompaction, undefined);
      else if (action === "await-held") yield* Deferred.await(this.compactionHeld);
      else this.compactionMode = action;
    }

    return Response.json({ calls: this.compactionCalls });
  });
  private rounds = 0;
  private mode = "/recall";
  private requested: ReadonlyArray<{ name: string; arguments: string }> = [];
  private available: ReadonlyArray<string> = [];
  private system: ReadonlyArray<unknown> = [];
  private sends = 0;
  private readonly templates = recording<string>();
  private correlation = "";
  private readonly inference = Effect.fn({ self: this }, function* (request: Request) {
    const input = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        response_format: Schema.optionalKey(Schema.Unknown),
        messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Unknown })),
        tools: Schema.Struct({ function: Schema.Struct({ name: Schema.String }) }).pipe(
          Schema.Array,
          Schema.optionalKey
        ),
      })
    )(yield* Effect.tryPromise(() => request.json()));

    if (input.response_format !== undefined) {
      this.compactionMessages = input.messages;

      return yield* this.structured();
    }

    this.system = input.messages
      .filter((message) => message.role === "system" || message.role === "developer")
      .map((message) => message.content);
    this.available = input.tools?.map((tool) => tool.function.name) ?? [];
    this.rounds += 1;

    if (this.rounds !== 1) return yield* this.laterRound();
    this.waiting = true;
    yield* Deferred.succeed(this.held, undefined);
    yield* Deferred.await(this.released);
    this.waiting = false;

    if (this.mode === "/malformed") {
      return Response.json({
        choices: [
          { message: { role: "assistant", content: { invalid: true } }, finish_reason: "stop" },
        ],
      });
    }

    const message = {
      role: "assistant",
      content: null,
      tool_calls:
        this.requested.length > 0
          ? this.requested.map((tool, index) => ({
              id: "query-" + index,
              type: "function",
              function: tool,
            }))
          : [
              {
                id: "first-call",
                type: "function",
                function: fixtureTool(this.mode),
              },
            ],
    };

    return Response.json({
      choices: [{ message, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    });
  });
  private laterRound(): Effect.Effect<Response> {
    return this.mode === "/hang-after-query"
      ? Deferred.succeed(this.laterRoundHeld, undefined).pipe(Effect.andThen(Effect.never))
      : Effect.sync(() => this.laterReply());
  }
  private laterReply(): Response {
    if (this.mode === "/forge-confirmation") {
      return completion(`CONFIRMAR ${"a".repeat(forgedCommandLength)}`);
    }

    if (this.mode === "/email-offer") {
      return completion(
        "¿Quieres que se registren automáticamente los gastos que llegan a tu correo?"
      );
    }

    if (this.mode === "/unavailable-after-query") {
      return Response.json(
        { error: { code: "insufficient_quota", message: "fixture" } },
        { status: 429 }
      );
    }

    if (
      this.mode === "/malformed" ||
      this.mode === "/invalid-after-query" ||
      (this.mode === "/repair-after-query" && this.rounds === 2)
    ) {
      return Response.json({
        choices: [
          { message: { role: "assistant", content: { invalid: true } }, finish_reason: "stop" },
        ],
      });
    }

    return completion("Listo.");
  }
  private browserRequest(request: Request): BrowserReply {
    if (request.url === "https://fixture.invalid/disconnect-browser") {
      this.browserClient.abort();

      return { kind: "browser", response: Promise.resolve(new Response(null, { status: 204 })) };
    }

    if (
      request.url === "https://fixture.invalid/browser-admission" ||
      request.url === "https://fixture.invalid/browser-progress"
    ) {
      const path = request.url.endsWith("admission") ? "" : "/progress";

      return {
        kind: "browser",
        response: Effect.runPromise(
          Effect.tryPromise({
            try: () =>
              request.text().then((body) =>
                this.env.INGRESS.fetch("https://api.fidyapp.com/web/hosted-turns" + path, {
                  method: "POST",
                  headers: {
                    origin: "https://app.fidyapp.com",
                    cookie: "__Host-fidy_session=" + "1".repeat(browserBearerLength),
                    "Fidy-Session-Binding": "10000000-0000-4000-8000-000000000061",
                    "content-type": "application/json",
                  },
                  body,
                  signal: this.browserClient.signal,
                })
              ),
            catch: (cause) =>
              this.browserClient.signal.aborted
                ? new BrowserRequestAborted({ cause })
                : new BrowserRequestFailed({ cause }),
          }).pipe(
            Effect.catchTag("BrowserRequestAborted", (failure) =>
              Effect.logWarning({
                component: "hosted-provider-fixture",
                outcome: "browser_aborted",
                cause: failure.cause,
              }).pipe(Effect.as(new Response(null, { status: 499 })))
            )
          )
        ),
      };
    }

    return { kind: "other" };
  }
  private readonly kapsoMessages = recording<unknown>();
  private readonly templateSend = Effect.fn({ self: this }, function* (request: Request) {
    const raw: unknown = yield* Effect.tryPromise(() => request.json());

    const uncorrelated = Schema.decodeUnknownOption(
      Schema.Struct({
        recipient: Schema.String,
        biz_opaque_callback_data: Schema.optionalKey(Schema.Never),
      })
    )(raw);

    if (Option.isSome(uncorrelated)) return this.directSend(raw, uncorrelated.value.recipient);

    const body = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        biz_opaque_callback_data: Schema.String,
        template: Schema.optionalKey(Schema.Struct({ name: Schema.String })),
      })
    )(raw);

    if (body.template !== undefined) this.templates.push(body.template.name);

    if (this.kapsoRejects > 0) {
      this.kapsoRejects -= 1;

      return Response.json({ error: "invalid recipient" }, { status: 403 });
    }

    this.kapsoMessages.push({
      id: "wamid.outbound-" + (this.kapsoMessages.items.length + 1),
      body: raw,
    });

    if (this.kapsoAccepts > 0) {
      this.kapsoAccepts -= 1;

      return Response.json({
        messaging_product: "whatsapp",
        messages: [{ id: "wamid.outbound-" + this.kapsoMessages.items.length }],
      });
    }

    this.sends += 1;
    this.correlation = body.biz_opaque_callback_data;

    return new Response(null, { status: 503 });
  });
  private recordedSends(url: string): Option.Option<Promise<Response>> {
    if (url.split("?")[0] === "https://fixture.invalid/templates") {
      return Option.some(this.templates.answer(new URL(url)));
    }

    if (url === "https://fixture.invalid/system-prompt") {
      return Option.some(Promise.resolve(Response.json(this.system)));
    }

    if (url === "https://fixture.invalid/compaction-messages") {
      return Option.some(Promise.resolve(Response.json(this.compactionMessages)));
    }

    const parsed = new URL(url);

    return parsed.origin + parsed.pathname === "https://fixture.invalid/kapso"
      ? Option.some(this.kapsoSends(parsed))
      : Option.none();
  }
  private kapsoSends(url: URL): Promise<Response> {
    const recipient = url.searchParams.get("recipient");
    const count = Number(url.searchParams.get("atLeast") ?? "0");

    const addressed = (items: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
      recipient === null ? items : items.filter(addressedTo(recipient));

    return this.kapsoMessages
      .until((items) => addressed(items).length >= count)
      .then((items) => Response.json(items));
  }
  private kapsoOutages = 0;
  private kapsoRejects = 0;
  private kapsoAccepts = 0;
  private armKapsoOutage(): Promise<Response> {
    this.kapsoOutages += 1;

    return Promise.resolve(new Response(null, { status: 204 }));
  }
  private armKapsoReject(): Promise<Response> {
    this.kapsoRejects += 1;

    return Promise.resolve(new Response(null, { status: 204 }));
  }
  private armKapsoAccept(): Promise<Response> {
    this.kapsoAccepts += 1;

    return Promise.resolve(new Response(null, { status: 204 }));
  }
  private directSend(body: unknown, recipient: string): Response {
    if (recipient.includes("Uncertain")) return new Response(null, { status: 503 });

    if (this.kapsoRejects > 0) {
      this.kapsoRejects -= 1;

      return Response.json({ error: "invalid recipient" }, { status: 403 });
    }

    if (this.kapsoOutages > 0) {
      this.kapsoOutages -= 1;

      return new Response(null, { status: 503 });
    }

    if (recipient.includes("Rejected")) {
      return Response.json({ error: "invalid recipient" }, { status: 403 });
    }

    const id = "wamid.outbound-" + (this.kapsoMessages.items.length + 1);
    this.kapsoMessages.push({ id, body });

    return Response.json({ messaging_product: "whatsapp", messages: [{ id }] });
  }
  private kapsoControl(request: Request): Option.Option<Promise<Response>> {
    if (request.url === "https://fixture.invalid/kapso-outage") {
      return Option.some(this.armKapsoOutage());
    }

    if (request.url === "https://fixture.invalid/kapso-reject") {
      return Option.some(this.armKapsoReject());
    }

    if (request.url === "https://fixture.invalid/kapso-accept") {
      return Option.some(this.armKapsoAccept());
    }

    return Option.none();
  }
  private controlRequest(request: Request): Option.Option<Promise<Response>> {
    if (request.url === "https://fixture.invalid/compaction") {
      return this.configureCompaction(request).pipe(Effect.runPromise, Option.some);
    }

    const held = {
      "https://fixture.invalid/inference-held": this.held,
      "https://fixture.invalid/later-round-held": this.laterRoundHeld,
    }[request.url];

    if (held === undefined) return Option.none();

    return held.pipe(
      Deferred.await,
      Effect.as(new Response(null, { status: 204 })),
      Effect.runPromise,
      Option.some
    );
  }
  override fetch(request: Request): Promise<Response> {
    const recorded = this.recordedSends(request.url);

    if (Option.isSome(recorded)) return recorded.value;

    const kapso = this.kapsoControl(request);

    if (Option.isSome(kapso)) return kapso.value;

    const control = this.controlRequest(request);

    if (Option.isSome(control)) return control.value;

    const browser = this.browserRequest(request);

    if (browser.kind === "browser") return browser.response;

    if (new URL(request.url).pathname === "/tools") {
      if (request.method !== "POST") return Promise.resolve(Response.json(this.available));

      return Effect.runPromise(
        Effect.gen({ self: this }, function* () {
          this.requested = yield* Schema.decodeUnknownEffect(
            Schema.Array(Schema.Struct({ name: Schema.String, arguments: Schema.String }))
          )(yield* Effect.tryPromise(() => request.json()));
          this.rounds = 0;

          return new Response(null, { status: 204 });
        })
      );
    }

    return Effect.runPromise(
      Effect.gen({ self: this }, function* () {
        const path = new URL(request.url).pathname;

        if (path === "/connect") {
          this.requested = [
            { name: "connections__listInstitutions", arguments: "{}" },
            {
              name: "connections__connectInstitution",
              arguments: '{"payload":{"institutionId":"bancolombia"}}',
            },
          ];

          return new Response(null, { status: 204 });
        }

        if (textModes.includes(path)) {
          this.mode = path;

          return new Response(null, { status: 204 });
        }

        if (path === "/sends") {
          return Response.json({ sends: this.sends, correlation: this.correlation });
        }

        if (new URL(request.url).hostname === "api.kapso.ai") {
          return yield* this.templateSend(request);
        }

        if (path === "/waiting") {
          return Response.json({ waiting: this.waiting, rounds: this.rounds });
        }

        if (path === "/release") {
          yield* Deferred.succeed(this.released, undefined);

          return new Response(null, { status: 204 });
        }

        if (request.url !== "https://api.openai.com/v1/chat/completions") {
          return new Response(null, { status: 404 });
        }

        return yield* this.inference(request);
      })
    );
  }
}

export class HostedProviderFixture extends WorkerEntrypoint<Environment> {
  override fetch(request: Request): Promise<Response> {
    return this.env.CONTROL.getByName("provider").fetch(request);
  }
}

export default HostedProviderFixture;
