import { CategoryId } from "@fidy/server/client";
import { Match, Option, Schema } from "effect";

export const Inicio = Schema.TaggedStruct("inicio", {});

export const Movimientos = Schema.TaggedStruct("movimientos", {
  category: Schema.optionalKey(CategoryId),
});

export const Registrar = Schema.TaggedStruct("registrar", {});

export const Presupuestos = Schema.TaggedStruct("presupuestos", {});

export const Asistente = Schema.TaggedStruct("asistente", {});

export const AppRoute = Schema.Union([Inicio, Movimientos, Registrar, Presupuestos, Asistente]);

export type AppRoute = typeof AppRoute.Type;

export type TabName = AppRoute["_tag"];

export const TabName = Schema.Literals([
  "inicio",
  "movimientos",
  "registrar",
  "presupuestos",
  "asistente",
]);

type TabEntry = Readonly<{
  name: TabName;
  pathname: `/${string}`;
  label: string;
  hiddenLabel: boolean;
  symbol: Readonly<{ default: string; selected: string }>;
  material: string;
}>;

export const tabs = [
  {
    name: "inicio",
    pathname: "/",
    label: "Inicio",
    hiddenLabel: false,
    symbol: { default: "house", selected: "house.fill" },
    material: "home",
  },
  {
    name: "movimientos",
    pathname: "/movimientos",
    label: "Movimientos",
    hiddenLabel: false,
    symbol: { default: "list.bullet.rectangle", selected: "list.bullet.rectangle.fill" },
    material: "receipt_long",
  },
  {
    name: "registrar",
    pathname: "/registrar",
    label: "Registrar",
    hiddenLabel: true,
    symbol: { default: "plus.circle", selected: "plus.circle.fill" },
    material: "add_circle",
  },
  {
    name: "presupuestos",
    pathname: "/presupuestos",
    label: "Presupuestos",
    hiddenLabel: false,
    symbol: { default: "chart.pie", selected: "chart.pie.fill" },
    material: "pie_chart",
  },
  {
    name: "asistente",
    pathname: "/asistente",
    label: "Asistente",
    hiddenLabel: false,
    symbol: { default: "bubble.left", selected: "bubble.left.fill" },
    material: "chat_bubble",
  },
] as const satisfies readonly [TabEntry, TabEntry, TabEntry, TabEntry, TabEntry];

export type Tab = (typeof tabs)[number];

const tabOf = (name: TabName): Tab => tabs.find((tab) => tab.name === name) ?? tabs[0];

export const routeHref = (route: AppRoute): string =>
  Match.value(route).pipe(
    Match.tag("movimientos", ({ category }) =>
      category === undefined
        ? tabOf("movimientos").pathname
        : `${tabOf("movimientos").pathname}?${new URLSearchParams({ category }).toString()}`
    ),
    Match.orElse(({ _tag }) => tabOf(_tag).pathname)
  );

const decodeCategory = Schema.decodeUnknownOption(CategoryId);

const tabRoutes: Readonly<Record<TabName, AppRoute>> = {
  inicio: Inicio.make({}),
  movimientos: Movimientos.make({}),
  registrar: Registrar.make({}),
  presupuestos: Presupuestos.make({}),
  asistente: Asistente.make({}),
};

export const tabRoute = (tab: TabName): AppRoute => tabRoutes[tab];

export const routeAt = (
  location: Readonly<{ pathname: string; category: Option.Option<string> }>
): Option.Option<AppRoute> =>
  Option.map(
    Option.fromUndefinedOr(tabs.find((tab) => tab.pathname === location.pathname)),
    (tab): AppRoute =>
      tab.name === "movimientos"
        ? Option.match(Option.flatMap(location.category, decodeCategory), {
            onNone: () => Movimientos.make({}),
            onSome: (category) => Movimientos.make({ category }),
          })
        : tabRoutes[tab.name]
  );
