import { Poppins_400Regular } from "@expo-google-fonts/poppins/400Regular";
import { Option } from "effect";
import type { JSX } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { Paint, useFont } from "react-native-skia";
import { Bar, CartesianChart } from "victory-native";
import type { ChartTone } from "./category-tone";
import { usePalette } from "./theme";
import { cappedFontScale, spacing, typography } from "./tokens";

export type ChartBarDatum = Readonly<{
  key: string;
  label: string;
  share: number;
  tone: ChartTone;
  marker: Option.Option<string>;
}>;

const chartHeight = 168;

const maximumTicks = 6;

const boundaryWidth = 1;

const domainPadding = 16;

const halfStep = 0.5;

const Markers = ({
  bars,
  emojis,
}: Readonly<{
  bars: ReadonlyArray<ChartBarDatum>;
  emojis: ReadonlyArray<string>;
}>): JSX.Element => (
  <View
    style={{ flexDirection: "row", paddingTop: spacing.xs }}
    importantForAccessibility="no-hide-descendants"
  >
    {emojis.map((emoji, index) => (
      <Text
        key={bars[index]?.key ?? index}
        style={{ flex: 1, textAlign: "center", fontSize: typography.caption.fontSize }}
      >
        {emoji}
      </Text>
    ))}
  </View>
);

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
  const { fontScale: systemScale } = useWindowDimensions();
  const fontScale = cappedFontScale({ variant: "caption", fontScale: systemScale });
  const font = useFont(Poppins_400Regular, typography.caption.fontSize * fontScale);
  const labelGrowth = labelled ? typography.caption.lineHeight * (fontScale - 1) : 0;
  const data = bars.map((bar, index) => ({ index, share: bar.share }));
  const markers = Option.all(bars.map((bar) => bar.marker));
  const marked = Option.isSome(markers) && bars.length > 0;

  return (
    <View accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
      <View style={{ height: chartHeight + labelGrowth }}>
        <CartesianChart
          data={data}
          xKey="index"
          yKeys={["share"]}
          domain={marked ? { x: [-halfStep, bars.length - halfStep], y: [0, 1] } : { y: [0, 1] }}
          domainPadding={marked ? {} : { left: domainPadding, right: domainPadding }}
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
              >
                <Paint style="stroke" strokeWidth={boundaryWidth} color={palette.borderControl} />
              </Bar>
            ))
          }
        </CartesianChart>
      </View>
      {Option.match(markers, {
        onNone: () => <></>,
        onSome: (emojis) => <Markers bars={bars} emojis={emojis} />,
      })}
    </View>
  );
};
