import { Option, Schema } from "effect";
import { useLocalSearchParams } from "expo-router";
import type { JSX } from "react";
import { MovimientosFilter } from "../../navigation/routes";
import { Placeholder } from "../../ui/placeholder";

const decodeFilter = Schema.decodeUnknownOption(MovimientosFilter);

export default function MovimientosRoute(): JSX.Element {
  return (
    <Placeholder
      title="Movimientos"
      detail={
        Option.exists(decodeFilter(useLocalSearchParams()), (filter) => "category" in filter)
          ? "Tus transacciones de esta categoría llegarán aquí pronto."
          : "Tus transacciones llegarán aquí pronto."
      }
    />
  );
}
