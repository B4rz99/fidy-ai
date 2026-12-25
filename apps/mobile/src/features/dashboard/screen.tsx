import type { CategoryId, DashboardPeriod } from "@fidy/server/client";
import { Array as Arr, Match, Option, Predicate } from "effect";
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
import Animated, { Easing, Keyframe } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { categoryEmoji } from "@/ui/category-tone";
import { Control } from "@/ui/control";
import { UserCircleIcon } from "@/ui/icon";
import { MenuPicker } from "@/ui/menu-picker";
import { Amount, Text } from "@/ui/text";
import { usePalette } from "@/ui/theme";
import { control, rounded, spacing } from "@/ui/tokens";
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
  onOpenSettings: () => void;
}>;

const stackedFontScale = 1.5;

const datesHeight = 20;

const periodMenu = periodChoices.map(({ period, label }) => ({ value: period, label }));

const useStacked = (): boolean => useWindowDimensions().fontScale >= stackedFontScale;

const Overline = ({ children }: Readonly<{ children: string }>): JSX.Element => (
  <Text variant="label" tone="secondary" style={{ letterSpacing: 1, textTransform: "uppercase" }}>
    {children}
  </Text>
);

const profileIconSize = 24;

const ProfileButton = ({ onPress }: Readonly<{ onPress: () => void }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Control
      testID="open-settings"
      accessibilityRole="button"
      accessibilityLabel="Ajustes"
      onPress={onPress}
      style={({ pressed }) => ({
        width: control.minimumHeight,
        height: control.minimumHeight,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: rounded.full,
        backgroundColor: pressed ? palette.secondaryPressed : "transparent",
      })}
    >
      <UserCircleIcon size={profileIconSize} color={palette.text} />
    </Control>
  );
};

const menuPadding = 32;

const headerFixedWidth = 2 * spacing.md + 2 * spacing.sm + control.minimumHeight + menuPadding;

const headerTextWidth = 220;

const useStackedHeader = (): boolean => {
  const { width, fontScale } = useWindowDimensions();

  return width < headerFixedWidth + headerTextWidth * fontScale;
};

const Dates = ({
  children,
  reloading,
}: Readonly<{ children: string; reloading: boolean }>): JSX.Element => (
  <View
    style={{
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
      minHeight: datesHeight,
    }}
  >
    <Text variant="caption" tone="secondary" style={{ flexShrink: 1 }}>
      {children}
    </Text>
    {reloading ? <Loading label="Actualizando resumen" /> : null}
  </View>
);

const Header = ({
  dates,
  menu,
  onOpenSettings,
}: Readonly<{
  dates: ReactNode;
  menu: ReactNode;
  onOpenSettings: () => void;
}>): JSX.Element => {
  const stacked = useStackedHeader();

  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
        <Text
          variant="screenTitle"
          tone="primary"
          accessibilityRole="header"
          style={{ flexGrow: 1, flexShrink: 1 }}
        >
          Inicio
        </Text>
        {stacked ? null : menu}
        <ProfileButton onPress={onOpenSettings} />
      </View>
      {dates}
      {stacked ? <View style={{ alignSelf: "flex-end" }}>{menu}</View> : null}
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

const barMinimumHeight = 32;

const barGrowth = barsHeight - barMinimumHeight;

const shownBars = 6;

const dimmedBarOpacity = 0.35;

const pressedBarOpacity = 0.7;

const wideAmountLength = 18;

const activate: ReadonlyArray<AccessibilityActionInfo> = [{ name: "activate" }];

const popDuration = 150;

const popStartScale = 0.97;

const popCurveStart = 0.23;

const popCurveEnd = 0.32;

const popIn = new Keyframe({
  0: { opacity: 0, transform: [{ scale: popStartScale }] },
  100: {
    opacity: 1,
    transform: [{ scale: 1 }],
    easing: Easing.bezier(popCurveStart, 1, popCurveEnd, 1),
  },
}).duration(popDuration);

const bubbleGap = spacing.xs;

const decorative = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

const BarColumn = ({
  label,
  hint,
  selected,
  onPress,
  children,
}: Readonly<{
  label: string;
  hint: string;
  selected: boolean;
  onPress: () => void;
  children: ReactNode;
}>): JSX.Element => (
  <Control
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityHint={hint}
    accessibilityState={{ selected }}
    onPress={onPress}
    style={({ pressed }) => ({
      flex: 1,
      height: barsHeight,
      justifyContent: "flex-end",
      opacity: pressed ? pressedBarOpacity : 1,
    })}
  >
    {children}
  </Control>
);

const Bar = ({
  height,
  color,
  dimmed,
  children,
}: Readonly<{
  height: number;
  color: string;
  dimmed: boolean;
  children: string;
}>): JSX.Element => (
  <View
    {...decorative}
    style={{
      height,
      borderRadius: rounded.control,
      backgroundColor: color,
      opacity: dimmed ? dimmedBarOpacity : 1,
      alignItems: "center",
      justifyContent: "flex-end",
      paddingBottom: spacing.xs,
    }}
  >
    <Text variant="caption" tone="secondary" maxFontSizeMultiplier={1}>
      {children}
    </Text>
  </View>
);

type BarAnchor = Readonly<{ left: number; right: number; width: number; height: number }>;

const CategoryBubble = ({
  bar,
  anchor,
  onOpenCategory,
}: Readonly<{
  bar: CurrencySummary["bars"][number];
  anchor: BarAnchor;
  onOpenCategory: (category: CategoryId) => void;
}>): JSX.Element => {
  const palette = usePalette();
  const leftSide = anchor.left + (anchor.right - anchor.left) / 2 <= anchor.width / 2;

  const side = leftSide
    ? { left: anchor.left, maxWidth: anchor.width - anchor.left, transformOrigin: "bottom left" }
    : {
        right: anchor.width - anchor.right,
        maxWidth: anchor.right,
        transformOrigin: "bottom right",
      };

  return (
    <Animated.View
      entering={popIn}
      style={[
        {
          position: "absolute",
          bottom: Math.min(anchor.height + bubbleGap, barsHeight - control.minimumHeight),
        },
        side,
      ]}
    >
      <Control
        testID="category-bubble"
        accessibilityRole="button"
        accessibilityLabel={`${bar.category.label} ${bar.amount}`}
        accessibilityHint="Abre sus movimientos"
        accessibilityLiveRegion="polite"
        onPress={() => onOpenCategory(bar.category.id)}
        style={({ pressed }) => ({
          minHeight: control.minimumHeight,
          justifyContent: "center",
          paddingHorizontal: spacing.sm,
          borderRadius: rounded.control,
          backgroundColor: pressed ? palette.secondaryPressed : palette.raised,
          shadowColor: "#000000",
          shadowOpacity: 0.12,
          shadowRadius: 8,
          shadowOffset: { width: 0, height: 2 },
          elevation: 4,
        })}
      >
        <Text variant="caption" tone="secondary">
          {`${bar.category.label} `}
          <Amount variant="label" tone="primary">
            {bar.amount}
          </Amount>
          {" ›"}
        </Text>
      </Control>
    </Animated.View>
  );
};

const barHeight = (share: number, largest: number): number =>
  barMinimumHeight + (largest > 0 ? share / largest : 0) * barGrowth;

const FocusedBubble = ({
  shown,
  largest,
  index,
  column,
  width,
  onOpenCategory,
}: Readonly<{
  shown: CurrencySummary["bars"];
  largest: number;
  index: number;
  column: number;
  width: number;
  onOpenCategory: (category: CategoryId) => void;
}>): JSX.Element => {
  const left = index * (column + spacing.sm);

  return Arr.get(shown, index).pipe(
    Option.filter(() => width > 0),
    Option.match({
      onNone: () => <></>,
      onSome: (bar) => (
        <CategoryBubble
          key={bar.category.id}
          bar={bar}
          anchor={{
            left,
            right: left + column,
            width,
            height: barHeight(bar.share, largest),
          }}
          onOpenCategory={onOpenCategory}
        />
      ),
    })
  );
};

const CategoryBar = ({
  bar,
  largest,
  selected,
  dimmed,
  onPress,
}: Readonly<{
  bar: CurrencySummary["bars"][number];
  largest: number;
  selected: boolean;
  dimmed: boolean;
  onPress: () => void;
}>): JSX.Element => {
  const palette = usePalette();

  return (
    <BarColumn
      label={`${bar.category.label} ${bar.amount}`}
      hint="Muestra su monto"
      selected={selected}
      onPress={onPress}
    >
      <Bar height={barHeight(bar.share, largest)} color={palette.chart[bar.tone]} dimmed={dimmed}>
        {categoryEmoji(bar.category.id)}
      </Bar>
    </BarColumn>
  );
};

const MoreBars = ({
  hidden,
  dimmed,
  onOpenHistory,
}: Readonly<{ hidden: number; dimmed: boolean; onOpenHistory: () => void }>): JSX.Element => {
  const palette = usePalette();

  return (
    <BarColumn
      label={`${hidden} categorías más`}
      hint="Abre todos tus movimientos"
      selected={false}
      onPress={onOpenHistory}
    >
      <Bar height={barMinimumHeight} color={palette.canvas} dimmed={dimmed}>
        {`+${hidden}`}
      </Bar>
    </BarColumn>
  );
};

const CategoryBars = ({
  summary,
  onOpenCategory,
  onOpenHistory,
}: Readonly<{
  summary: CurrencySummary;
  onOpenCategory: (category: CategoryId) => void;
  onOpenHistory: () => void;
}>): JSX.Element => {
  const [selected, setSelected] = useState<Option.Option<CategoryId>>(Option.none());
  const [width, setWidth] = useState(0);
  const shown = summary.bars.slice(0, shownBars);
  const hidden = summary.bars.length - shownBars;
  const columns = shown.length + (hidden > 0 ? 1 : 0);
  const largest = Math.max(0, ...summary.bars.map((bar) => bar.share));
  const column = (width - spacing.sm * (columns - 1)) / columns;

  const detail = Option.flatMap(selected, (id) =>
    Arr.findFirstIndex(shown, (bar) => bar.category.id === id)
  );

  const focused = Option.isSome(detail);

  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        {shown.map((bar) => (
          <CategoryBar
            key={bar.category.id}
            bar={bar}
            largest={largest}
            selected={Option.contains(selected, bar.category.id)}
            dimmed={focused && !Option.contains(selected, bar.category.id)}
            onPress={() =>
              setSelected(
                Option.contains(selected, bar.category.id)
                  ? Option.none()
                  : Option.some(bar.category.id)
              )
            }
          />
        ))}
        {hidden > 0 ? (
          <MoreBars hidden={hidden} dimmed={focused} onOpenHistory={onOpenHistory} />
        ) : null}
      </View>
      {Option.match(detail, {
        onNone: () => null,
        onSome: (index) => (
          <FocusedBubble
            shown={shown}
            largest={largest}
            index={index}
            column={column}
            width={width}
            onOpenCategory={onOpenCategory}
          />
        ),
      })}
    </View>
  );
};

const Total = ({ label, amount }: Readonly<{ label: string; amount: string }>): JSX.Element => {
  const stacked = useStacked();

  return (
    <View
      style={{
        flexDirection: stacked ? "column" : "row",
        alignItems: stacked ? "flex-start" : "baseline",
        justifyContent: "space-between",
        columnGap: spacing.sm,
      }}
    >
      <Overline>{label}</Overline>
      <Amount variant="sectionTitle" tone="primary">
        {amount}
      </Amount>
    </View>
  );
};

const SpendCard = ({
  summary,
  onOpenCategory,
  onOpenHistory,
}: Readonly<{
  summary: CurrencySummary;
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
        accessibilityLabel={`Gastos ${summary.spent}, Ingresos ${summary.inflow}`}
        accessibilityHint="Abre todos tus movimientos"
        accessibilityActions={activate}
        onAccessibilityAction={onOpenHistory}
        style={{ gap: spacing.xs }}
      >
        <Total label="Gastos" amount={summary.spent} />
        <Total label="Ingresos" amount={summary.inflow} />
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
          onOpenCategory={onOpenCategory}
          onOpenHistory={onOpenHistory}
        />
      ))}
    </>
  );

const SignedOutTop = ({
  onOpenSettings,
}: Pick<DashboardScreenProps, "onOpenSettings">): JSX.Element => (
  <>
    <Header dates={null} menu={null} onOpenSettings={onOpenSettings} />
    <Text variant="body" tone="secondary">
      Inicia sesión para ver tu resumen.
    </Text>
  </>
);

const PeriodMenu = ({
  period,
  onSelectPeriod,
}: Readonly<{
  period: DashboardPeriod;
  onSelectPeriod: (period: DashboardPeriod) => void;
}>): JSX.Element => (
  <MenuPicker
    value={period}
    choices={periodMenu}
    accessibilityLabel="Periodo"
    testID="dashboard-period"
    onSelect={onSelectPeriod}
  />
);

const Loading = ({ label }: Readonly<{ label: string }>): JSX.Element => (
  <ActivityIndicator accessibilityLabel={label} color={usePalette().text} />
);

type TopProps = Omit<DashboardScreenProps, "feed" | "refreshing" | "onRetryFeed" | "onLoadMore">;

const Top = ({
  state,
  onRefresh,
  onSelectPeriod,
  onOpenCategory,
  onOpenHistory,
  onOpenSettings,
}: TopProps): JSX.Element => {
  const menu = (period: DashboardPeriod): JSX.Element => (
    <PeriodMenu period={period} onSelectPeriod={onSelectPeriod} />
  );

  const header = (period: DashboardPeriod, dates: ReactNode): JSX.Element => (
    <Header dates={dates} menu={menu(period)} onOpenSettings={onOpenSettings} />
  );

  const loaded = (
    period: DashboardPeriod,
    summary: InicioSummary,
    { reloading, refreshFailed }: Readonly<{ reloading: boolean; refreshFailed: boolean }>
  ): JSX.Element => (
    <>
      {header(period, <Dates reloading={reloading}>{summary.period}</Dates>)}
      {refreshFailed ? (
        <Retry title="No pudimos actualizar tu resumen." onRetry={onRefresh} />
      ) : null}
      <Summary summary={summary} onOpenCategory={onOpenCategory} onOpenHistory={onOpenHistory} />
    </>
  );

  return Match.value(state).pipe(
    Match.tagsExhaustive({
      SignedOut: () => <SignedOutTop onOpenSettings={onOpenSettings} />,
      Loading: ({ period, previous }) =>
        Option.match(previous, {
          onNone: () => (
            <>
              {header(period, null)}
              <Loading label="Cargando resumen" />
            </>
          ),
          onSome: (summary) => loaded(period, summary, { reloading: true, refreshFailed: false }),
        }),
      Failed: ({ period }) => (
        <>
          {header(period, null)}
          <Retry title="No pudimos cargar tu resumen." onRetry={onRefresh} />
        </>
      ),
      Ready: ({ period, summary, refreshFailed }) =>
        loaded(period, summary, { reloading: false, refreshFailed }),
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
