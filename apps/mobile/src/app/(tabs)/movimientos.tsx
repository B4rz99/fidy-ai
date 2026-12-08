import { CategoryId } from "@fidy/server/client";
import { Option, Schema } from "effect";
import { useLocalSearchParams } from "expo-router";
import type { JSX } from "react";
import { Placeholder } from "../../ui/placeholder";

const MovimientosParams = Schema.Struct({ category: CategoryId });

const filteredCategory = Schema.decodeUnknownOption(MovimientosParams);

export default function MovimientosRoute(): JSX.Element {
  return (
    <Placeholder
      title="Movimientos"
      detail={Option.match(filteredCategory(useLocalSearchParams()), {
        onNone: () => "Tus transacciones llegarán aquí pronto.",
        onSome: () => "Tus transacciones de esta categoría llegarán aquí pronto.",
      })}
    />
  );
}
