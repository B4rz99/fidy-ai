import { type CategoryId, DashboardPeriod } from "@fidy/server/client";
import { Host, Picker } from "@expo/ui";
import { Array as Arr, Match, Option, Predicate, Schema } from "effect";
import { type JSX, type ReactNode, useState } from "react";
import {
  type AccessibilityActionInfo,
  ActivityIndicator,
  type NativeScrollEvent,
  Platform,
  RefreshControl,
  SectionList,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { categoryEmoji } from "../../ui/category-tone";
import { Control } from "../../ui/control";
import { Amount, Text } from "../../ui/text";
import { usePalette } from "../../ui/theme";
import { control, rounded, spacing } from "../../ui/tokens";
import {
  type CurrencySummary,
  type DashboardState,
  type FeedRow,
  type FeedState,
  type InicioSummary,
  periodChoices,
} from "./contract";
import { feedDays } from "./presentation";

export type DashboardScreenProps = Readonly<{
  state: DashboardState;
  feed: FeedState;
  refreshing: boolean;
  onRefresh: () => void;
  onRetryFeed: () => void;
  onLoadMore: () => void;
  onSelectPeriod: (period: DashboardPeriod) => void;
  onOpenCategory: (category: CategoryId) => void;
  onOpenHistory: () => void;
}>;

const stackedFontScale = 1.5;

const useStacked = (): boolean => useWindowDimensions().fontScale >= stackedFontScale;

const Overline = ({ children }: Readonly<{ children: string }>): JSX.Element => (
  <Text variant="label" tone="secondary" style={{ letterSpacing: 1, textTransform: "uppercase" }}>
    {children}
  </Text>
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

const Header = ({
  caption,
  trailing,
}: Readonly<{ caption: Option.Option<string>; trailing: ReactNode }>): JSX.Element => {
  const stacked = useStacked();

  return (
    <View
      style={{
        flexDirection: stacked ? "column" : "row",
        alignItems: stacked ? "flex-start" : "center",
        gap: spacing.sm,
      }}
    >
      <View style={{ flexGrow: 1, flexShrink: stacked ? 0 : 1 }}>
        <Text variant="screenTitle" tone="primary" accessibilityRole="header">
          Inicio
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
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          alignSelf: stacked ? "flex-end" : "auto",
          gap: spacing.sm,
        }}
      >
        {trailing}
      </View>
    </View>
  );
};

const Retry = ({
  title,
  onRetry,
}: Readonly<{ title: string; onRetry: () => void }>): JSX.Element => {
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
        {title}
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

const barsHeight = 112;

const barGap = spacing.xs;

const barTileHeight = 32;

const barAreaHeight = barsHeight - barTileHeight - barGap;

const barSliverHeight = 4;

const shownBars = 6;

const pressedBarOpacity = 0.7;

const wideAmountLength = 18;

const activate: ReadonlyArray<AccessibilityActionInfo> = [{ name: "activate" }];

const spendLabels: Readonly<Record<DashboardPeriod, string>> = {
  "this-week": "Gasto de la semana",
  "this-month": "Gasto del mes",
  "last-week": "Gasto de la semana pasada",
  "last-month": "Gasto del mes pasado",
  "last-7-days": "Gasto de los últimos 7 días",
  "last-30-days": "Gasto de los últimos 30 días",
};

const decorative = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

const BarColumn = ({
  label,
  hint,
  onPress,
  onLongPress,
  children,
}: Readonly<{
  label: string;
  hint: string;
  onPress: () => void;
  onLongPress: () => void;
  children: ReactNode;
}>): JSX.Element => (
  <Control
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityHint={hint}
    onPress={onPress}
    onLongPress={onLongPress}
    style={({ pressed }) => ({
      flex: 1,
      height: barsHeight,
      justifyContent: "flex-end",
      gap: barGap,
      opacity: pressed ? pressedBarOpacity : 1,
    })}
  >
    {children}
  </Control>
);

const BarTile = ({
  selected,
  children,
}: Readonly<{ selected: boolean; children: string }>): JSX.Element => {
  const palette = usePalette();

  return (
    <View
      {...decorative}
      style={{
        height: barTileHeight,
        borderRadius: rounded.control,
        backgroundColor: selected ? palette.secondaryPressed : palette.canvas,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text variant="caption" tone="secondary" maxFontSizeMultiplier={1}>
        {children}
      </Text>
    </View>
  );
};

const CategoryDetail = ({
  detail,
}: Readonly<{ detail: Option.Option<CurrencySummary["bars"][number]> }>): JSX.Element =>
  Option.match(detail, {
    onNone: () => <></>,
    onSome: (bar) => (
      <Text variant="body" tone="secondary" accessibilityLiveRegion="polite">
        {`${bar.category.label} `}
        <Amount variant="label" tone="primary">
          {bar.amount}
        </Amount>
      </Text>
    ),
  });

const CategoryBars = ({
  summary,
  onOpenCategory,
  onOpenHistory,
}: Readonly<{
  summary: CurrencySummary;
  onOpenCategory: (category: CategoryId) => void;
  onOpenHistory: () => void;
}>): JSX.Element => {
  const palette = usePalette();
  const [selected, setSelected] = useState<Option.Option<CategoryId>>(Option.none());
  const hidden = summary.bars.length - shownBars;

  const detail = Option.flatMap(selected, (id) =>
    Arr.findFirst(summary.bars, (bar) => bar.category.id === id)
  );

  return (
    <View style={{ gap: spacing.sm }}>
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        {summary.bars.slice(0, shownBars).map((bar) => (
          <BarColumn
            key={bar.category.id}
            label={`${bar.category.label} ${bar.amount}`}
            hint="Abre sus movimientos"
            onPress={() => onOpenCategory(bar.category.id)}
            onLongPress={() => setSelected(Option.some(bar.category.id))}
          >
            <View
              style={{
                height: Math.max(barSliverHeight, bar.share * barAreaHeight),
                borderRadius: rounded.control,
                backgroundColor: palette.chart[bar.tone],
              }}
            />
            <BarTile selected={Option.contains(selected, bar.category.id)}>
              {categoryEmoji(bar.category.id)}
            </BarTile>
          </BarColumn>
        ))}
        {hidden > 0 ? (
          <BarColumn
            label={`${hidden} categorías más`}
            hint="Abre todos tus movimientos"
            onPress={onOpenHistory}
            onLongPress={() => setSelected(Option.none())}
          >
            <BarTile selected={false}>{`+${hidden}`}</BarTile>
          </BarColumn>
        ) : null}
      </View>
      <CategoryDetail detail={detail} />
    </View>
  );
};

const SpendCard = ({
  summary,
  label,
  onOpenCategory,
  onOpenHistory,
}: Readonly<{
  summary: CurrencySummary;
  label: string;
  onOpenCategory: (category: CategoryId) => void;
  onOpenHistory: () => void;
}>): JSX.Element => {
  const palette = usePalette();

  return (
    <Control
      testID="month-spend"
      accessible={false}
      onPress={onOpenHistory}
      style={({ pressed }) => ({
        backgroundColor: pressed ? palette.secondaryPressed : palette.surface,
        borderRadius: rounded.card,
        padding: spacing.md,
        gap: spacing.md,
      })}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={`${label} ${summary.spent}`}
        accessibilityHint="Abre todos tus movimientos"
        accessibilityActions={activate}
        onAccessibilityAction={onOpenHistory}
        style={{ gap: spacing.xs }}
      >
        <Overline>{label}</Overline>
        <Amount variant="amount" tone="primary">
          {summary.spent}
        </Amount>
      </View>
      {summary.bars.length > 0 ? (
        <CategoryBars
          summary={summary}
          onOpenCategory={onOpenCategory}
          onOpenHistory={onOpenHistory}
        />
      ) : (
        <Text variant="body" tone="secondary">
          No hay gastos en este periodo.
        </Text>
      )}
      <Text variant="body" tone="secondary">
        {"Ingresos "}
        <Amount variant="label" tone="primary">
          {summary.inflow}
        </Amount>
      </Text>
    </Control>
  );
};

const Summary = ({
  summary,
  onOpenCategory,
  onOpenHistory,
}: Readonly<{
  summary: InicioSummary;
  onOpenCategory: (category: CategoryId) => void;
  onOpenHistory: () => void;
}>): JSX.Element =>
  summary.currencies.length === 0 ? (
    <Text variant="body" tone="secondary">
      No hay movimientos en este periodo.
    </Text>
  ) : (
    <>
      {summary.currencies.map((currency) => (
        <SpendCard
          key={currency.currency}
          summary={currency}
          label={spendLabels[summary.requested]}
          onOpenCategory={onOpenCategory}
          onOpenHistory={onOpenHistory}
        />
      ))}
    </>
  );

const SignedOutTop = (): JSX.Element => (
  <>
    <Header caption={Option.none()} trailing={<></>} />
    <Text variant="body" tone="secondary">
      Inicia sesión para ver tu resumen.
    </Text>
  </>
);

const Top = ({
  state,
  onRefresh,
  onSelectPeriod,
  onOpenCategory,
  onOpenHistory,
}: Pick<
  DashboardScreenProps,
  "state" | "onRefresh" | "onSelectPeriod" | "onOpenCategory" | "onOpenHistory"
>): JSX.Element => {
  const palette = usePalette();

  const picker = (period: DashboardPeriod): JSX.Element => (
    <PeriodPicker period={period} onSelectPeriod={onSelectPeriod} />
  );

  const loaded = (
    summary: InicioSummary,
    trailing: ReactNode,
    refreshFailed: boolean
  ): JSX.Element => (
    <>
      <Header caption={Option.some(summary.period)} trailing={trailing} />
      {refreshFailed ? (
        <Retry title="No pudimos actualizar tu resumen." onRetry={onRefresh} />
      ) : null}
      <Summary summary={summary} onOpenCategory={onOpenCategory} onOpenHistory={onOpenHistory} />
    </>
  );

  return Match.value(state).pipe(
    Match.tagsExhaustive({
      SignedOut: () => <SignedOutTop />,
      Loading: ({ period, previous }) =>
        Option.match(previous, {
          onNone: () => (
            <>
              <Header caption={Option.none()} trailing={picker(period)} />
              <ActivityIndicator accessibilityLabel="Cargando resumen" color={palette.text} />
            </>
          ),
          onSome: (summary) =>
            loaded(
              summary,
              <>
                <ActivityIndicator accessibilityLabel="Actualizando resumen" color={palette.text} />
                {picker(period)}
              </>,
              false
            ),
        }),
      Failed: ({ period }) => (
        <>
          <Header caption={Option.none()} trailing={picker(period)} />
          <Retry title="No pudimos cargar tu resumen." onRetry={onRefresh} />
        </>
      ),
      Ready: ({ period, summary, refreshFailed }) => loaded(summary, picker(period), refreshFailed),
    })
  );
};

const CategoryTile = ({ row }: Readonly<{ row: FeedRow }>): JSX.Element => {
  const palette = usePalette();

  return (
    <View
      {...decorative}
      style={{
        width: 40,
        height: 40,
        borderRadius: rounded.control,
        backgroundColor: palette.chart[row.tone],
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text variant="body" tone="primary" maxFontSizeMultiplier={1}>
        {categoryEmoji(row.categoryId)}
      </Text>
    </View>
  );
};

const TransactionCard = ({ row }: Readonly<{ row: FeedRow }>): JSX.Element => {
  const palette = usePalette();
  const stacked = useStacked() || row.amount.length >= wideAmountLength;

  const amount = (
    <Amount variant="label" tone="primary">
      {`${row.direction === "inflow" ? "+" : "−"}${row.amount}`}
    </Amount>
  );

  return (
    <View
      testID="feed-transaction"
      style={{
        minHeight: control.recordRowHeight,
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.sm,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
        borderRadius: rounded.card,
        backgroundColor: palette.surface,
      }}
    >
      <CategoryTile row={row} />
      <View style={{ flex: 1, gap: stacked ? spacing.xs : 0 }}>
        <Text variant="label" tone="primary">
          {Option.getOrElse(row.counterparty, () => row.categoryLabel)}
        </Text>
        {Option.isSome(row.counterparty) ? (
          <Text variant="caption" tone="secondary">
            {row.categoryLabel}
          </Text>
        ) : null}
        {stacked ? amount : null}
      </View>
      {stacked ? null : amount}
    </View>
  );
};

const FeedStatus = ({
  feed,
  onRetry,
}: Readonly<{ feed: FeedState; onRetry: () => void }>): JSX.Element => {
  const palette = usePalette();

  return Match.value(feed).pipe(
    Match.tagsExhaustive({
      SignedOut: () => <></>,
      Loading: () => (
        <ActivityIndicator accessibilityLabel="Cargando movimientos" color={palette.text} />
      ),
      Failed: () => <Retry title="No pudimos cargar tus movimientos." onRetry={onRetry} />,
      Ready: () => (
        <Text variant="body" tone="secondary">
          Aún no hay movimientos.
        </Text>
      ),
    })
  );
};

const prefetchScreens = 3;

const nearEnd = ({ layoutMeasurement, contentOffset, contentSize }: NativeScrollEvent): boolean =>
  contentSize.height - contentOffset.y - layoutMeasurement.height <
  layoutMeasurement.height * prefetchScreens;

const DaySeparator = (): JSX.Element => <View style={{ height: spacing.sm }} />;

const DayHeader = ({ day }: Readonly<{ day: string }>): JSX.Element => (
  <View style={{ paddingTop: spacing.md, paddingBottom: spacing.sm }}>
    <Overline>{day}</Overline>
  </View>
);

const CanvasInset = ({ height }: Readonly<{ height: number }>): JSX.Element => {
  const palette = usePalette();

  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height,
        backgroundColor: palette.canvas,
      }}
    />
  );
};

const FeedRefreshNotice = ({
  feed,
  onRetry,
}: Readonly<{ feed: FeedState; onRetry: () => void }>): JSX.Element =>
  Predicate.isTagged(feed, "Ready") && feed.refreshFailed ? (
    <Retry title="No pudimos actualizar tus movimientos." onRetry={onRetry} />
  ) : (
    <></>
  );

const feedSections = (
  feed: FeedState
): ReadonlyArray<{ day: string; data: ReadonlyArray<FeedRow> }> =>
  Predicate.isTagged(feed, "Ready")
    ? feedDays(feed.rows).map(({ day, rows }) => ({ day, data: rows }))
    : [];

export const DashboardScreen = ({
  feed,
  refreshing,
  onRefresh,
  onRetryFeed,
  onLoadMore,
  ...top
}: DashboardScreenProps): JSX.Element => {
  const palette = usePalette();
  const insets = useSafeAreaInsets();

  return (
    <View style={{ flex: 1, backgroundColor: palette.canvas }}>
      <SectionList
        testID="inicio"
        sections={feedSections(feed)}
        keyExtractor={(row) => row.id}
        stickySectionHeadersEnabled={false}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          padding: spacing.md,
          paddingTop: Platform.OS === "android" ? insets.top + spacing.md : spacing.md,
        }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        onEndReached={onLoadMore}
        onEndReachedThreshold={prefetchScreens}
        onMomentumScrollEnd={({ nativeEvent }) => {
          if (nearEnd(nativeEvent)) onLoadMore();
        }}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, paddingBottom: spacing.sm }}>
            <Top {...top} onRefresh={onRefresh} />
            <FeedRefreshNotice feed={feed} onRetry={onRetryFeed} />
          </View>
        }
        ListEmptyComponent={<FeedStatus feed={feed} onRetry={onRetryFeed} />}
        renderSectionHeader={({ section }) => <DayHeader day={section.day} />}
        renderItem={({ item }) => <TransactionCard row={item} />}
        ItemSeparatorComponent={DaySeparator}
      />
      <CanvasInset height={insets.top} />
    </View>
  );
};
