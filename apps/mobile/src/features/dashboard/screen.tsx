import type { CategoryId, DashboardPeriod } from "@fidy/server/client";
import { Host, Picker } from "@expo/ui";
import { Match, Option } from "effect";
import type { JSX, ReactNode } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BarChart } from "../../ui/bar-chart";
import { Text } from "../../ui/text";
import { usePalette } from "../../ui/theme";
import { control, rounded, spacing } from "../../ui/tokens";
import {
  type BudgetSection,
  type DashboardSection,
  type DashboardState,
  type MetricSection,
  type RecentRow,
  type RecentSection,
  type SpendingSection,
  periodChoices,
} from "./contract";

type OpenCategory = (category: CategoryId) => void;

export type DashboardScreenProps = Readonly<{
  state: DashboardState;
  refreshing: boolean;
  onRefresh: () => void;
  onSelectPeriod: (period: DashboardPeriod) => void;
  onOpenCategory: OpenCategory;
}>;

const Card = ({
  title,
  caption,
  children,
}: Readonly<{
  title: string;
  caption: Option.Option<string>;
  children: ReactNode;
}>): JSX.Element => {
  const palette = usePalette();

  return (
    <View
      style={{
        backgroundColor: palette.surface,
        borderColor: palette.border,
        borderWidth: 1,
        borderRadius: rounded.card,
        padding: spacing.md,
        gap: spacing.sm,
      }}
    >
      <View style={{ gap: spacing.xs }}>
        <Text variant="label" tone="primary" accessibilityRole="header">
          {title}
        </Text>
        {Option.match(caption, {
          onNone: () => <></>,
          onSome: (text) => (
            <Text variant="caption" tone="secondary">
              {text}
            </Text>
          ),
        })}
      </View>
      {children}
    </View>
  );
};

const Swatch = ({ color }: Readonly<{ color: string }>): JSX.Element => (
  <View style={{ width: 12, height: 12, borderRadius: rounded.full, backgroundColor: color }} />
);

const rowStyle = {
  minHeight: control.minimumHeight,
  flexDirection: "row",
  alignItems: "center",
  gap: spacing.sm,
} as const;

const ValueRow = ({
  label,
  value,
  color,
}: Readonly<{ label: string; value: string; color: Option.Option<string> }>): JSX.Element => (
  <View style={rowStyle}>
    {Option.match(color, { onNone: () => <></>, onSome: (tone) => <Swatch color={tone} /> })}
    <Text variant="body" tone="primary" style={{ flex: 1 }} numberOfLines={2}>
      {label}
    </Text>
    <Text variant="label" tone="primary">
      {value}
    </Text>
  </View>
);

const CategoryRow = ({
  label,
  value,
  color,
  onPress,
}: Readonly<{ label: string; value: string; color: string; onPress: () => void }>): JSX.Element => (
  <Pressable
    onPress={onPress}
    accessibilityRole="button"
    accessibilityHint="Abre sus movimientos"
    style={rowStyle}
  >
    <Swatch color={color} />
    <Text variant="body" tone="primary" style={{ flex: 1 }} numberOfLines={2}>
      {label}
    </Text>
    <Text variant="label" tone="primary">
      {value}
    </Text>
  </Pressable>
);

const Empty = ({ children }: Readonly<{ children: string }>): JSX.Element => (
  <Text variant="body" tone="secondary">
    {children}
  </Text>
);

const SpendingCard = ({
  section,
  onOpenCategory,
}: Readonly<{ section: SpendingSection; onOpenCategory: OpenCategory }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Card title={section.title} caption={Option.some(section.period)}>
      {section.groups.length === 0 ? (
        <Empty>No hay gastos en este periodo.</Empty>
      ) : (
        <View style={{ gap: spacing.md }}>
          {section.groups.map((group) => (
            <View key={group.currency} style={{ gap: spacing.sm }}>
              <Text variant="sectionTitle" tone="primary">
                {group.total}
              </Text>
              <BarChart
                bars={group.bars}
                labelled={section.groupBy !== "category"}
                accessibilityLabel={`${section.title}: ${group.bars
                  .map((bar) => `${bar.label} ${bar.amount}`)
                  .join(", ")}`}
              />
              {group.bars.flatMap((bar) =>
                Option.match(bar.category, {
                  onNone: () => [],
                  onSome: (category) => [
                    <CategoryRow
                      key={bar.key}
                      label={bar.label}
                      value={bar.amount}
                      color={palette.chart[bar.tone]}
                      onPress={() => onOpenCategory(category.id)}
                    />,
                  ],
                })
              )}
            </View>
          ))}
        </View>
      )}
    </Card>
  );
};

const BudgetCard = ({ section }: Readonly<{ section: BudgetSection }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Card
      title={`${section.title} · ${section.category.label}`}
      caption={Option.some(section.period)}
    >
      {Match.value(section.progress).pipe(
        Match.tagsExhaustive({
          Missing: () => <Empty>No hay presupuesto para este mes.</Empty>,
          Tracked: (progress) => (
            <View style={{ gap: spacing.sm }}>
              <Text variant="sectionTitle" tone="primary">
                {progress.spent}
                <Text variant="body" tone="secondary">
                  {` de ${progress.cap}`}
                </Text>
              </Text>
              <View
                accessibilityRole="progressbar"
                accessibilityValue={{ min: 0, max: 100, now: Math.round(progress.share * 100) }}
                style={{
                  height: 8,
                  borderRadius: rounded.full,
                  backgroundColor: palette.border,
                  overflow: "hidden",
                }}
              >
                <View
                  style={{
                    width: `${progress.share * 100}%`,
                    height: "100%",
                    backgroundColor: progress.over ? palette.error : palette.chart[section.tone],
                  }}
                />
              </View>
              <Text variant="body" tone="secondary">
                {progress.status}
              </Text>
            </View>
          ),
        })
      )}
    </Card>
  );
};

const RecentItem = ({
  row,
  onOpenCategory,
}: Readonly<{ row: RecentRow; onOpenCategory: OpenCategory }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Pressable
      onPress={() => onOpenCategory(row.category.id)}
      accessibilityRole="button"
      accessibilityHint="Abre los movimientos de esta categoría"
      style={{ ...rowStyle, minHeight: control.recordRowHeight }}
    >
      <Swatch color={palette.chart[row.tone]} />
      <View style={{ flex: 1 }}>
        <Text variant="body" tone="primary" numberOfLines={1}>
          {row.counterparty}
        </Text>
        <Text variant="caption" tone="secondary" numberOfLines={1}>
          {`${row.category.label} · ${row.day}`}
        </Text>
      </View>
      <Text variant="label" tone="primary">
        {`${row.direction === "inflow" ? "+" : "−"}${row.amount}`}
      </Text>
    </Pressable>
  );
};

const RecentCard = ({
  section,
  onOpenCategory,
}: Readonly<{ section: RecentSection; onOpenCategory: OpenCategory }>): JSX.Element => (
  <Card title={section.title} caption={Option.none()}>
    {section.rows.length === 0 ? (
      <Empty>Aún no hay transacciones.</Empty>
    ) : (
      <View>
        {section.rows.map((row) => (
          <RecentItem key={row.id} row={row} onOpenCategory={onOpenCategory} />
        ))}
      </View>
    )}
  </Card>
);

const MetricCard = ({ section }: Readonly<{ section: MetricSection }>): JSX.Element => (
  <Card title={section.title} caption={Option.some(section.period)}>
    {section.groups.length === 0 ? (
      <Empty>No hay transacciones para calcular.</Empty>
    ) : (
      <View>
        {section.groups.map((group) => (
          <View key={group.currency}>
            <ValueRow
              label={`Ingresos ${group.currency}`}
              value={group.inflow}
              color={Option.none()}
            />
            <ValueRow
              label={`Gastos ${group.currency}`}
              value={group.outflow}
              color={Option.none()}
            />
          </View>
        ))}
      </View>
    )}
  </Card>
);

const Section = ({
  section,
  onOpenCategory,
}: Readonly<{ section: DashboardSection; onOpenCategory: OpenCategory }>): JSX.Element =>
  Match.value(section).pipe(
    Match.tagsExhaustive({
      Spending: (spending) => <SpendingCard section={spending} onOpenCategory={onOpenCategory} />,
      Budget: (budget) => <BudgetCard section={budget} />,
      Recent: (recent) => <RecentCard section={recent} onOpenCategory={onOpenCategory} />,
      Metric: (metric) => <MetricCard section={metric} />,
    })
  );

const PeriodPicker = ({
  period,
  onSelectPeriod,
}: Readonly<{
  period: DashboardPeriod;
  onSelectPeriod: (period: DashboardPeriod) => void;
}>): JSX.Element => (
  <Host matchContents>
    <Picker
      appearance="menu"
      accessibilityLabel="Periodo"
      testID="dashboard-period"
      selectedValue={period}
      onValueChange={(value) => {
        const choice = periodChoices.find((candidate) => candidate.period === value);

        if (choice !== undefined) onSelectPeriod(choice.period);
      }}
    >
      {periodChoices.map((choice) => (
        <Picker.Item key={choice.period} label={choice.label} value={choice.period} />
      ))}
    </Picker>
  </Host>
);

const Retry = ({ onRetry }: Readonly<{ onRetry: () => void }>): JSX.Element => {
  const palette = usePalette();

  return (
    <View style={{ gap: spacing.md, paddingVertical: spacing.xl, alignItems: "flex-start" }}>
      <Empty>No pudimos cargar tu tablero.</Empty>
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        style={({ pressed }) => ({
          minHeight: control.minimumHeight,
          paddingHorizontal: spacing.lg,
          justifyContent: "center",
          borderRadius: rounded.control,
          backgroundColor: pressed ? palette.primaryPressed : palette.primary,
        })}
      >
        <Text variant="label" tone="primary" style={{ color: palette.onPrimary }}>
          Reintentar
        </Text>
      </Pressable>
    </View>
  );
};

const Header = ({ title, picker }: Readonly<{ title: string; picker: ReactNode }>): JSX.Element => (
  <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
    <Text variant="screenTitle" tone="primary" accessibilityRole="header" style={{ flex: 1 }}>
      {title}
    </Text>
    {picker}
  </View>
);

const Body = ({
  state,
  onRefresh,
  onSelectPeriod,
  onOpenCategory,
}: Omit<DashboardScreenProps, "refreshing">): JSX.Element => {
  const palette = usePalette();

  const picker = (period: DashboardPeriod): JSX.Element => (
    <PeriodPicker period={period} onSelectPeriod={onSelectPeriod} />
  );

  return Match.value(state).pipe(
    Match.tagsExhaustive({
      SignedOut: () => (
        <>
          <Header title="Inicio" picker={<></>} />
          <Empty>Inicia sesión para ver tu tablero.</Empty>
        </>
      ),
      Loading: ({ period }) => (
        <>
          <Header title="Inicio" picker={picker(period)} />
          <ActivityIndicator accessibilityLabel="Cargando tablero" color={palette.text} />
        </>
      ),
      Failed: ({ period }) => (
        <>
          <Header title="Inicio" picker={picker(period)} />
          <Retry onRetry={onRefresh} />
        </>
      ),
      Ready: ({ period, dashboard }) => (
        <>
          <Header title={dashboard.title} picker={picker(period)} />
          {dashboard.sections.map((section) => (
            <Section key={section.id} section={section} onOpenCategory={onOpenCategory} />
          ))}
          <Text variant="caption" tone="secondary">
            {`Calculado a las ${dashboard.calculatedAt}`}
          </Text>
        </>
      ),
    })
  );
};

export const DashboardScreen = ({ refreshing, ...props }: DashboardScreenProps): JSX.Element => {
  const palette = usePalette();
  const { top } = useSafeAreaInsets();

  return (
    <View style={{ flex: 1, backgroundColor: palette.canvas }}>
      <ScrollView
        testID="inicio"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: spacing.md, gap: spacing.md }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={props.onRefresh} />}
      >
        <Body {...props} />
      </ScrollView>
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          height: top,
          backgroundColor: palette.canvas,
        }}
      />
    </View>
  );
};
