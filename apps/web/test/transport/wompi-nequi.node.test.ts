import { Effect, Exit, Redacted, Schema } from "effect";
import { expect, it, vi } from "vitest";
import { NequiAuthorizationFailed, withApprovedNequiWithWompi } from "@/transport/wompi-nequi";

const isRequest = Schema.is(Schema.instanceOf(Request));

it("refuses rejected authorization without waiting for provider cancellation", () => {
  let cancellations = 0;

  const body = new ReadableStream<Uint8Array>({
    cancel(): Promise<void> {
      cancellations++;

      return Promise.withResolvers<void>().promise;
    },
  });

  return expect(
    Effect.runPromise(
      withApprovedNequiWithWompi(
        {
          publicKey: "pub_test_example",
          phoneNumber: Redacted.make("3991111111"),
          fetchImplementation: () => Promise.resolve(new Response(body, { status: 422 })),
          clearPhone: () => undefined,
          onAwaiting: () => undefined,
        },
        (token) => token.pipe(Redacted.value, Effect.succeed)
      )
    )
  )
    .rejects.toBeInstanceOf(NequiAuthorizationFailed)
    .then(() => {
      expect(cancellations).toBe(1);
      expect(body.locked).toBe(false);
    });
});

it("borrows only the approved Nequi token without retaining account evidence", () => {
  const provider = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
    expect(isRequest(url) ? url.url : url.toString()).toMatch(
      /^https:\/\/sandbox\.wompi\.co\/v1\/tokens\/nequi/u
    );
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("manual");

    return Promise.resolve(
      Response.json({
        data: { id: "nequi_test_example", status: "APPROVED", phone_number: "3991111111" },
      })
    );
  });

  return Effect.runPromise(
    withApprovedNequiWithWompi(
      {
        publicKey: "pub_test_example",
        phoneNumber: Redacted.make("3991111111"),
        fetchImplementation: provider,
        clearPhone: () => undefined,
        onAwaiting: () => undefined,
      },
      (token) => Effect.sync(() => expect(Redacted.value(token)).toBe("nequi_test_example"))
    )
  );
});

it("rejects mismatched, malformed and overflowing provider responses without reflecting their bodies", () =>
  Effect.runPromise(
    Effect.forEach(
      [
        Response.json({ data: { id: "nequi_prod_other", status: "APPROVED" } }),
        Response.json({ data: { id: "nequi_test_example", status: "unknown" } }),
        new Response("CANARY-account".repeat(2000)),
      ],
      Effect.fnUntraced(function* (response) {
        const result = yield* Effect.exit(
          withApprovedNequiWithWompi(
            {
              publicKey: "pub_test_example",
              phoneNumber: Redacted.make("3991111111"),
              fetchImplementation: () => Promise.resolve(response),
              clearPhone: () => undefined,
              onAwaiting: () => undefined,
            },
            (token) => token.pipe(Redacted.value, Effect.succeed)
          )
        );

        expect(Exit.isFailure(result)).toBe(true);
        expect(String(result)).not.toContain("CANARY-account");
      }),
      { discard: true }
    )
  ));
