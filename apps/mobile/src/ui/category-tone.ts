import { type CategoryId, categoryIds } from "@fidy/server/client";
import { Schema } from "effect";

export const ChartTone = Schema.Literals(["sage", "sky", "peach", "lavender", "butter", "rose"]);

export type ChartTone = typeof ChartTone.Type;

const categoryTones = new Map<CategoryId, ChartTone>([
  [categoryIds.restaurantes, "rose"],
  [categoryIds.domicilios, "peach"],
  [categoryIds.mercado, "sage"],
  [categoryIds.transporte, "lavender"],
  [categoryIds.vivienda, "butter"],
  [categoryIds.servicios, "sky"],
  [categoryIds.salud, "sage"],
  [categoryIds.educacion, "lavender"],
  [categoryIds.compras, "sage"],
  [categoryIds.entretenimiento, "sky"],
  [categoryIds.viajes, "butter"],
  [categoryIds.impuestos, "rose"],
  [categoryIds.transferencias, "sky"],
  [categoryIds.retirosDeEfectivo, "peach"],
  [categoryIds.ingresos, "sage"],
  [categoryIds.otros, "peach"],
]);

export const categoryTone = (categoryId: CategoryId): ChartTone =>
  categoryTones.get(categoryId) ?? "peach";
