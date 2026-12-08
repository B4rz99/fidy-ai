import { useLocalSearchParams } from "expo-router";
import type { JSX } from "react";
import { movimientosFilterAt } from "../../navigation/routes";
import { Placeholder } from "../../ui/placeholder";

export default function MovimientosRoute(): JSX.Element {
  return (
    <Placeholder
      title="Movimientos"
      detail={
        "category" in movimientosFilterAt(useLocalSearchParams())
          ? "Tus transacciones de esta categoría llegarán aquí pronto."
          : "Tus transacciones llegarán aquí pronto."
      }
    />
  );
}
