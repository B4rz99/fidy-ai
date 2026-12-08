import { type CategoryId, DashboardPeriod } from "@fidy/server/client";
import { Host, Picker } from "@expo/ui";
import { Match, Option, Predicate, Schema } from "effect";
import type { JSX, ReactNode } from "react";
import {
  ActivityIndicator,
  Platform,
  RefreshControl,
  ScrollView,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BarChart } from "../../ui/bar-chart";
import { categoryEmoji } from "../../ui/category-tone";
import { Control } from "../../ui/control";
import { Amount, Text } from "../../ui/text";
import { usePalette } from "../../ui/theme";
import { cappedFontScale, control, rounded, spacing, typography } from "../../ui/tokens";
import {
  type BudgetSection,
  type DashboardPresentation,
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
        <Text variant="sectionTitle" tone="primary" accessibilityRole="header">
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

const stackedRowStyle = { ...rowStyle, flexDirection: "column", alignItems: "flex-start" } as const;

const stackedFontScale = 1.5;

const useRowStyle = (): typeof rowStyle | typeof stackedRowStyle =>
  useWindowDimensions().fontScale >= stackedFontScale ? stackedRowStyle : rowStyle;

const leadingStyle = {
  flexDirection: "row",
  alignItems: "center",
  flexGrow: 1,
  flexShrink: 1,
  gap: spacing.sm,
} as const;

const ValueRow = ({
  label,
  value,
  color,
}: Readonly<{ label: string; value: string; color: Option.Option<string> }>): JSX.Element => (
  <View style={useRowStyle()}>
    <View style={leadingStyle}>
      {Option.match(color, { onNone: () => <></>, onSome: (tone) => <Swatch color={tone} /> })}
      <Text variant="body" tone="primary" style={{ flexShrink: 1 }}>
        {label}
      </Text>
    </View>
    <Amount variant="label" tone="primary">
      {value}
    </Amount>
  </View>
);

const CategoryRow = ({
  label,
  value,
  color,
  onPress,
}: Readonly<{ label: string; value: string; color: string; onPress: () => void }>): JSX.Element => {
  const palette = usePalette();
  const row = useRowStyle();

  return (
    <Control
      onPress={onPress}
      accessibilityRole="button"
      accessibilityHint="Abre sus movimientos"
      style={({ pressed }) => ({
        ...row,
        borderRadius: rounded.label,
        backgroundColor: pressed ? palette.secondaryPressed : "transparent",
      })}
    >
      <View style={leadingStyle}>
        <Swatch color={color} />
        <Text variant="body" tone="primary" style={{ flexShrink: 1 }}>
          {label}
        </Text>
      </View>
      <Amount variant="label" tone="primary">
        {value}
      </Amount>
    </Control>
  );
};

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
              <Amount variant="sectionTitle" tone="primary">
                {group.total}
              </Amount>
              <BarChart
                bars={group.bars.map((bar) => ({
                  ...bar,
                  marker: Option.map(bar.category, (category) => categoryEmoji(category.id)),
                }))}
                labelled={section.groupBy !== "category"}
                accessibilityLabel={`${section.title}: ${group.bars
                  .map((bar) => `${bar.label} ${bar.amount}`)
                  .join(", ")}`}
              />
              {group.bars.map((bar) =>
                Option.match(bar.category, {
                  onNone: () => (
                    <ValueRow
                      key={bar.key}
                      label={bar.label}
                      value={bar.amount}
                      color={Option.some(palette.chart[bar.tone])}
                    />
                  ),
                  onSome: (category) => (
                    <CategoryRow
                      key={bar.key}
                      label={bar.label}
                      value={bar.amount}
                      color={palette.chart[bar.tone]}
                      onPress={() => onOpenCategory(category.id)}
                    />
                  ),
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
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "baseline",
                  columnGap: spacing.xs,
                }}
              >
                <Amount variant="sectionTitle" tone="primary">
                  {progress.spent}
                </Amount>
                <Amount variant="body" tone="secondary">
                  {`de ${progress.cap}`}
                </Amount>
              </View>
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
                    backgroundColor: Predicate.isTagged(progress.status, "Over")
                      ? palette.error
                      : palette.primary,
                  }}
                />
              </View>
              <Text variant="body" tone="secondary">
                {progress.status.label}
              </Text>
            </View>
          ),
        })
      )}
    </Card>
  );
};

const RecentItem = ({ row }: Readonly<{ row: RecentRow }>): JSX.Element => {
  const palette = usePalette();
  const { fontScale } = useWindowDimensions();
  const rowLayout = useRowStyle();

  return (
    <View
      style={{
        ...rowLayout,
        minHeight: control.recordRowHeight,
        alignItems: "flex-start",
        paddingVertical: spacing.sm,
      }}
    >
      <View style={{ ...leadingStyle, alignItems: "flex-start" }}>
        <View
          style={{
            height: typography.body.lineHeight * cappedFontScale({ variant: "body", fontScale }),
            justifyContent: "center",
          }}
        >
          <Swatch color={palette.chart[row.tone]} />
        </View>
        <View style={{ flexShrink: 1 }}>
          <Text variant="body" tone="primary">
            {row.counterparty}
          </Text>
          <Text variant="caption" tone="secondary">
            {`${row.category.label} · ${row.day}`}
          </Text>
        </View>
      </View>
      <Amount variant="label" tone="primary" style={{ lineHeight: typography.body.lineHeight }}>
        {`${row.direction === "inflow" ? "+" : "−"}${row.amount}`}
      </Amount>
    </View>
  );
};

const RecentCard = ({ section }: Readonly<{ section: RecentSection }>): JSX.Element => (
  <Card title={section.title} caption={Option.none()}>
    {section.rows.length === 0 ? (
      <Empty>Aún no hay transacciones.</Empty>
    ) : (
      <View>
        {section.rows.map((row) => (
          <RecentItem key={row.id} row={row} />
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
      Recent: (recent) => <RecentCard section={recent} />,
      Metric: (metric) => <MetricCard section={metric} />,
    })
  );

const decodePeriod = Schema.decodeUnknownOption(DashboardPeriod);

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
      onValueChange={(value) => Option.map(decodePeriod(value), onSelectPeriod)}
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
    <View
      accessibilityRole="alert"
      style={{
        gap: spacing.md,
        padding: spacing.md,
        alignItems: "flex-start",
        borderRadius: rounded.control,
        backgroundColor: palette.errorSubtle,
      }}
    >
      <Text variant="label" tone="primary" style={{ color: palette.errorForeground }}>
        No pudimos cargar tu tablero.
      </Text>
      <Text variant="body" tone="primary">
        Revisa tu conexión e inténtalo de nuevo.
      </Text>
      <Control
        onPress={onRetry}
        accessibilityRole="button"
        style={({ pressed }) => ({
          minHeight: control.minimumHeight,
          paddingHorizontal: spacing.lg,
          justifyContent: "center",
          borderRadius: rounded.control,
          borderWidth: 1,
          borderColor: pressed ? palette.primaryPressedBorder : palette.primaryBorder,
          backgroundColor: pressed ? palette.primaryPressed : palette.primary,
        })}
      >
        <Text variant="label" tone="primary" style={{ color: palette.onPrimary }}>
          Reintentar
        </Text>
      </Control>
    </View>
  );
};

const untitledDashboard = "Tablero";

const Header = ({ title, picker }: Readonly<{ title: string; picker: ReactNode }>): JSX.Element => (
  <View style={{ ...useRowStyle(), minHeight: undefined }}>
    <Text
      variant="screenTitle"
      tone="primary"
      accessibilityRole="header"
      style={{ flexGrow: 1, flexShrink: 1 }}
    >
      {title}
    </Text>
    {picker}
  </View>
);

const Loaded = ({
  dashboard,
  picker,
  onOpenCategory,
}: Readonly<{
  dashboard: DashboardPresentation;
  picker: ReactNode;
  onOpenCategory: OpenCategory;
}>): JSX.Element => (
  <>
    <Header title={dashboard.title} picker={picker} />
    {dashboard.sections.map((section) => (
      <Section key={section.id} section={section} onOpenCategory={onOpenCategory} />
    ))}
    <Text variant="caption" tone="secondary">
      {`Calculado a las ${dashboard.calculatedAt}`}
    </Text>
  </>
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
          <Header title={untitledDashboard} picker={<></>} />
          <Empty>Inicia sesión para ver tu tablero.</Empty>
        </>
      ),
      Loading: ({ period, previous }) =>
        Option.match(previous, {
          onNone: () => (
            <>
              <Header title={untitledDashboard} picker={picker(period)} />
              <ActivityIndicator accessibilityLabel="Cargando tablero" color={palette.text} />
            </>
          ),
          onSome: (dashboard) => (
            <Loaded
              dashboard={dashboard}
              picker={
                <>
                  <ActivityIndicator
                    accessibilityLabel="Actualizando tablero"
                    color={palette.text}
                  />
                  {picker(period)}
                </>
              }
              onOpenCategory={onOpenCategory}
            />
          ),
        }),
      Failed: ({ period }) => (
        <>
          <Header title={untitledDashboard} picker={picker(period)} />
          <Retry onRetry={onRefresh} />
        </>
      ),
      Ready: ({ period, dashboard }) => (
        <Loaded dashboard={dashboard} picker={picker(period)} onOpenCategory={onOpenCategory} />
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
        contentContainerStyle={{
          padding: spacing.md,
          paddingTop: Platform.OS === "android" ? top + spacing.md : spacing.md,
          gap: spacing.md,
        }}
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
