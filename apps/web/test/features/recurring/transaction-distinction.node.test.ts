import { Schema } from "effect";
import { expect, it } from "vitest";
import { Transaction } from "@/transport/client";
import { collisionContexts } from "@/features/recurring/transaction-distinction";

const timeZone = "America/Bogota";

let sequence = 0;

const transaction = (overrides: Readonly<Partial<typeof Transaction.Encoded>>): Transaction => {
  sequence += 1;

  return Schema.decodeSync(Transaction)({
    id: `24000000-0000-4000-8000-0000000199${String(sequence).padStart(2, "0")}`,
    money: { amount: "45000", currency: "COP" },
    counterparty: "Internet QA",
    direction: "outflow",
    categoryId: "34000000-0000-4000-8000-000000000001",
    notes: "Pago mensual",
    occurredAt: "2026-11-05T14:32:00Z",
    createdAt: "2026-11-05T15:02:00Z",
    revision: 0,
    ...overrides,
  });
};

const contexts = (transactions: ReadonlyArray<Transaction>): ReadonlyMap<string, string> =>
  collisionContexts({ transactions, timeZone });

it("leaves visually distinct transactions without context", () => {
  const first = transaction({ counterparty: "Claro" });
  const second = transaction({ counterparty: "ETB" });

  expect(contexts([first, second]).size).toBe(0);
});

it("marks rows that share the visible merchant, amount, date and note", () => {
  const first = transaction({
    occurredAt: "2026-11-05T14:32:00Z",
    createdAt: "2026-11-05T15:02:00Z",
  });

  const second = transaction({
    occurredAt: "2026-11-05T08:15:00Z",
    createdAt: "2026-11-05T09:40:00Z",
  });

  const result = contexts([first, second]);

  expect(result.size).toBe(2);
  expect(result.get(first.id)).not.toBe(result.get(second.id));
  expect(result.get(first.id)).toContain("Ocurrió");
  expect(result.get(first.id)).toContain("Registrada el");
});

it("shows only the facts that actually differ within the group", () => {
  const capture = "2026-11-05T15:02:00Z";
  const first = transaction({ occurredAt: "2026-11-05T14:32:00Z", createdAt: capture });
  const second = transaction({ occurredAt: "2026-11-05T08:15:00Z", createdAt: capture });

  const result = contexts([first, second]);

  expect(result.get(first.id)).toContain("Ocurrió");
  expect(result.get(first.id)).not.toContain("Registrada el");
});

it("omits the occurrence time when the whole group shares it", () => {
  const instant = "2026-11-05T14:32:00Z";
  const first = transaction({ occurredAt: instant, createdAt: "2026-11-05T15:02:00Z" });
  const second = transaction({ occurredAt: instant, createdAt: "2026-11-06T07:26:00Z" });

  const result = contexts([first, second]);

  expect(result.get(first.id)).not.toContain("Ocurrió");
  expect(result.get(first.id)).toContain("Registrada el");
  expect(result.get(first.id)).not.toBe(result.get(second.id));
});

it("explains honestly when nothing distinguishes the records", () => {
  const instant = "2026-11-05T14:32:00Z";
  const capture = "2026-11-05T15:02:00Z";
  const first = transaction({ occurredAt: instant, createdAt: capture });
  const second = transaction({ occurredAt: instant, createdAt: capture });

  const result = contexts([first, second]);

  expect(result.get(first.id)).toBe("Sin más datos para distinguirla");
  expect(result.get(second.id)).toBe("Sin más datos para distinguirla");
});

it("separates groups that differ only in notes or direction", () => {
  const noted = transaction({ notes: "Otra nota" });
  const plain = transaction({});
  const inbound = transaction({ direction: "inflow" });

  const result = contexts([noted, plain, inbound]);

  expect(result.size).toBe(0);
});

it("does not collide across different visible dates", () => {
  const first = transaction({ occurredAt: "2026-11-05T14:32:00Z" });
  const second = transaction({ occurredAt: "2026-11-06T14:32:00Z" });

  expect(contexts([first, second]).size).toBe(0);
});
