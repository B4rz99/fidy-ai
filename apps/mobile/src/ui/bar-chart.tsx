import { Poppins_400Regular } from "@expo-google-fonts/poppins/400Regular";
import type { JSX } from "react";
import { View } from "react-native";
import { useFont } from "react-native-skia";
import { Bar, CartesianChart } from "victory-native";
import type { ChartTone } from "./category-tone";
import { usePalette } from "./theme";
import { typography } from "./tokens";

export type ChartBarDatum = Readonly<{
  key: string;
  label: string;
  share: number;
  tone: ChartTone;
}>;

const chartHeight = 168;

const maximumTicks = 6;

export const BarChart = ({
  bars,
  labelled,
  accessibilityLabel,
}: Readonly<{
  bars: ReadonlyArray<ChartBarDatum>;
  labelled: boolean;
  accessibilityLabel: string;
}>): JSX.Element => {
  const palette = usePalette();
  const font = useFont(Poppins_400Regular, typography.caption.fontSize);
  const data = bars.map((bar, index) => ({ index, share: bar.share }));

  return (
    <View
      style={{ height: chartHeight }}
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
    >
      <CartesianChart
        data={data}
        xKey="index"
        yKeys={["share"]}
        domain={{ y: [0, 1] }}
        domainPadding={{ left: 16, right: 16 }}
        xAxis={{
          font: labelled ? font : null,
          lineWidth: 0,
          labelColor: palette.textSecondary,
          tickCount: Math.min(bars.length, maximumTicks),
          formatXLabel: (index) => bars[index]?.label ?? "",
        }}
        yAxis={[{ font: null, lineWidth: 0, tickCount: 0 }]}
      >
        {({ points, chartBounds }) =>
          points.share.map((point, index) => (
            <Bar
              key={bars[index]?.key ?? index}
              points={[point]}
              chartBounds={chartBounds}
              barCount={bars.length}
              color={palette.chart[bars[index]?.tone ?? "sage"]}
              roundedCorners={{ topLeft: 4, topRight: 4 }}
            />
          ))
        }
      </CartesianChart>
    </View>
  );
};
