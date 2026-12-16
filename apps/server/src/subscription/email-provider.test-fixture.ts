import { Effect, Option, Schema } from "effect";

export const emailProviderControl = "https://email-provider.invalid";

const txtType = 16;

const nxdomain = 3;

const DkimRecord = Schema.Struct({ name: Schema.String, txt: Schema.String });

const KapsoText = Schema.Struct({ text: Schema.Struct({ body: Schema.String }) });

const KapsoTemplate = Schema.Struct({ template: Schema.Struct({ name: Schema.String }) });

const prepare = (db: SqlStorage): void => {
  db.exec("CREATE TABLE IF NOT EXISTS dkim_records(name TEXT PRIMARY KEY,txt TEXT NOT NULL)");
  db.exec(
    "CREATE TABLE IF NOT EXISTS email_provider_requests(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,detail TEXT NOT NULL)"
  );
};

const record = (db: SqlStorage, kind: string, detail: string): void => {
  db.exec("INSERT INTO email_provider_requests(kind,detail) VALUES(?,?)", kind, detail);
};

const quoted = (txt: string): string =>
  (txt.match(/.{1,255}/gsu) ?? []).map((part) => `"${part.replaceAll('"', '\\"')}"`).join(" ");

const dnsAnswer = (db: SqlStorage, url: URL): Response => {
  const name = url.searchParams.get("name");
  const type = url.searchParams.get("type");

  if (name === null || type === null) return new Response(null, { status: 400 });
  record(db, "dns", name + " " + type);
  const rows = db.exec("SELECT txt FROM dkim_records WHERE name=?", name).toArray();

  return Response.json(
    {
      Status: rows.length === 0 ? nxdomain : 0,
      Answer: rows.map((row) => ({
        name,
        type: txtType,
        TTL: 60,
        data: quoted(String(row.txt)),
      })),
    },
    { headers: { "content-type": "application/dns-json" } }
  );
};

const control = Effect.fn(function* (request: Request, db: SqlStorage) {
  if (request.method === "PUT") {
    const dkim = yield* Schema.decodeUnknownEffect(DkimRecord)(
      yield* Effect.orDie(Effect.tryPromise(() => request.json()))
    );

    db.exec("INSERT OR REPLACE INTO dkim_records VALUES(?,?)", dkim.name, dkim.txt);

    return new Response(null, { status: 204 });
  }

  return Response.json(
    db.exec("SELECT kind,detail FROM email_provider_requests ORDER BY id").toArray()
  );
});

const kapsoText = Effect.fn(function* (request: Request, db: SqlStorage) {
  const payload = yield* Effect.option(Effect.tryPromise(() => request.clone().json()));

  const text = payload.pipe(
    Option.flatMap(Schema.decodeUnknownOption(KapsoText)),
    Option.map((decoded) => decoded.text.body)
  );

  const template = payload.pipe(
    Option.flatMap(Schema.decodeUnknownOption(KapsoTemplate)),
    Option.map((decoded) => "template:" + decoded.template.name)
  );

  record(
    db,
    "whatsapp",
    text.pipe(
      Option.orElse(() => template),
      Option.getOrElse(() => "<non-text>")
    )
  );

  return Option.filter(text, (body) => body.includes("docs.fidyapp.com/correo/gmail")).pipe(
    Option.map(() =>
      Response.json({ messaging_product: "whatsapp", messages: [{ id: "wamid.gmail-fixture" }] })
    )
  );
});

export const emailProviderResponse = Effect.fn(function* (request: Request, db: SqlStorage) {
  prepare(db);
  const url = new URL(request.url);

  if (url.origin === emailProviderControl) return Option.some(yield* control(request, db));

  if (url.hostname === "cloudflare-dns.com") return Option.some(dnsAnswer(db, url));

  if (url.hostname === "mail-settings.google.com" && request.method !== "POST") {
    return Option.some(
      new Response('<form method="POST"><input type="submit" value="Confirmar"></form>', {
        status: 200,
      })
    );
  }

  if (url.hostname === "mail-settings.google.com") {
    record(db, "gmail-confirmation", url.href);

    return Option.some(new Response("<html>Confirmado</html>", { status: 200 }));
  }

  if (url.hostname === "api.kapso.ai" && request.method === "POST") {
    return yield* kapsoText(request, db);
  }

  return Option.none<Response>();
});
