import { type CategoryId, categoryIds } from "@fidy/server/client";
import { Schema } from "effect";

export const ChartTone = Schema.Literals(["sage", "sky", "peach", "lavender", "butter", "rose"]);

export type ChartTone = typeof ChartTone.Type;

type CategoryVisual = Readonly<{ tone: ChartTone; emoji: string }>;

const categoryVisuals = new Map<CategoryId, CategoryVisual>([
  [categoryIds.restaurantes, { tone: "rose", emoji: "🍽️" }],
  [categoryIds.domicilios, { tone: "peach", emoji: "🛵" }],
  [categoryIds.mercado, { tone: "sage", emoji: "🛒" }],
  [categoryIds.transporte, { tone: "lavender", emoji: "🚌" }],
  [categoryIds.vivienda, { tone: "butter", emoji: "🏠" }],
  [categoryIds.servicios, { tone: "sky", emoji: "💡" }],
  [categoryIds.salud, { tone: "sage", emoji: "🩺" }],
  [categoryIds.educacion, { tone: "lavender", emoji: "🎓" }],
  [categoryIds.compras, { tone: "sage", emoji: "🛍️" }],
  [categoryIds.entretenimiento, { tone: "sky", emoji: "🎮" }],
  [categoryIds.viajes, { tone: "butter", emoji: "✈️" }],
  [categoryIds.impuestos, { tone: "rose", emoji: "🧾" }],
  [categoryIds.transferencias, { tone: "sky", emoji: "↔️" }],
  [categoryIds.retirosDeEfectivo, { tone: "peach", emoji: "🏧" }],
  [categoryIds.ingresos, { tone: "sage", emoji: "💰" }],
  [categoryIds.otros, { tone: "peach", emoji: "📦" }],
]);

const fallbackVisual: CategoryVisual = { tone: "peach", emoji: "🏷️" };

const visualOf = (categoryId: CategoryId): CategoryVisual =>
  categoryVisuals.get(categoryId) ?? fallbackVisual;

export const categoryTone = (categoryId: CategoryId): ChartTone => visualOf(categoryId).tone;

export const categoryEmoji = (categoryId: CategoryId): string => visualOf(categoryId).emoji;
