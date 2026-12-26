import {
  type Category,
  type CategoryId,
  maximumCounterpartyLength,
  maximumTransactionNotesLength,
} from "@fidy/server/client";
import { Option } from "effect";
import { type JSX, type RefCallback, useState } from "react";
import { TextInput, View } from "react-native";
import { categoryTone } from "@/ui/category-tone";
import { Control } from "@/ui/control";
import { NoticeView } from "@/ui/notice";
import { Popup } from "@/ui/popup";
import { Text } from "@/ui/text";
import { usePalette } from "@/ui/theme";
import { control, rounded, spacing, typography } from "@/ui/tokens";
import { Calendar } from "./calendar";
import type { Day, Detail, Draft, DraftChanges } from "./contract";
import { automatic, categoryText, detailLabels } from "./presentation";

const pillText = { fontSize: 14, lineHeight: 20 } as const;

const Pill = ({
  text,
  fill,
  selected,
  onPress,
}: Readonly<{
  text: string;
  fill: string;
  selected: boolean;
  onPress: () => void;
}>): JSX.Element => {
  const palette = usePalette();

  const restingFill = (pressed: boolean): string =>
    pressed ? palette.secondaryPressed : palette.canvas;

  return (
    <Control
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: control.minimumHeight,
        justifyContent: "center",
        paddingHorizontal: spacing.sm + spacing.xs,
        borderRadius: rounded.full,
        borderWidth: 1,
        borderColor: selected ? palette.text : palette.border,
        backgroundColor: selected ? fill : restingFill(pressed),
      })}
    >
      <Text
        variant="body"
        tone="primary"
        style={[pillText, selected ? { color: palette.onPastel } : null]}
      >
        {text}
      </Text>
    </Control>
  );
};

const CategoryPills = ({
  chosen,
  categories,
  onChoose,
}: Readonly<{
  chosen: Draft["category"];
  categories: ReadonlyArray<Category>;
  onChoose: (category: Option.Option<CategoryId>) => void;
}>): JSX.Element => {
  const { chart } = usePalette();

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
      <Pill
        text={automatic}
        fill={chart.butter}
        selected={Option.isNone(chosen)}
        onPress={() => onChoose(Option.none())}
      />
      {categories.map(({ id }) => (
        <Pill
          key={id}
          text={categoryText({ chosen: Option.some(id), categories })}
          fill={chart[categoryTone(id)]}
          selected={Option.contains(chosen, id)}
          onPress={() => onChoose(Option.some(id))}
        />
      ))}
    </View>
  );
};

const focusRing = 2;

const fieldPadding = 11;

const focusInput: RefCallback<Readonly<{ focus: () => void }>> = (input) => {
  input?.focus();
};

const DetailInput = ({
  label,
  initial,
  lines,
  maxLength,
  onChange,
}: Readonly<{
  label: string;
  initial: string;
  lines: number;
  maxLength: number;
  onChange: (text: string) => void;
}>): JSX.Element => {
  const palette = usePalette();
  const [focused, setFocused] = useState(false);

  return (
    <TextInput
      accessibilityLabel={label}
      ref={focusInput}
      multiline
      defaultValue={initial}
      maxLength={maxLength}
      submitBehavior={lines === 1 ? "blurAndSubmit" : "newline"}
      returnKeyType={lines === 1 ? "done" : "default"}
      selectionColor={palette.primaryPressed}
      onChangeText={onChange}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        minHeight: lines * typography.body.lineHeight + 2 * (fieldPadding + 1),
        paddingVertical: fieldPadding,
        paddingHorizontal: spacing.md,
        borderRadius: rounded.control,
        borderWidth: 1,
        borderColor: palette.borderControl,
        outlineColor: palette.focus,
        outlineStyle: "solid",
        outlineWidth: focused ? focusRing : 0,
        outlineOffset: focusRing,
        backgroundColor: palette.canvas,
        color: palette.text,
        fontFamily: typography.body.fontFamily,
        fontSize: typography.body.fontSize,
        textAlignVertical: "top",
      }}
    />
  );
};

const notesLines = 5;

type DetailBodyProps = Readonly<{
  detail: Detail;
  draft: Draft;
  categories: ReadonlyArray<Category>;
  categoriesFailed: boolean;
  today: Day;
  onEdit: (changes: DraftChanges) => void;
  onClose: () => void;
}>;

const detailBodies: Readonly<Record<Detail, (props: DetailBodyProps) => JSX.Element>> = {
  day: ({ draft, today, onEdit }) => (
    <Calendar
      day={Option.getOrElse(draft.day, () => today)}
      today={today}
      onChoose={(day) => onEdit({ day: Option.some(day) })}
    />
  ),
  category: ({ draft, categories, categoriesFailed, onEdit, onClose }) => (
    <View style={{ gap: spacing.md }}>
      <CategoryPills
        chosen={draft.category}
        categories={categories}
        onChoose={(category) => {
          onEdit({ category });
          onClose();
        }}
      />
      {categoriesFailed ? (
        <NoticeView
          tone="error"
          title="No pudimos cargar las categorías"
          body="Revisa tu conexión y vuelve a abrir esta ventana."
        />
      ) : null}
    </View>
  ),
  counterparty: ({ draft, onEdit }) => (
    <DetailInput
      label={detailLabels.counterparty}
      initial={draft.counterparty}
      lines={1}
      maxLength={maximumCounterpartyLength}
      onChange={(counterparty) => onEdit({ counterparty })}
    />
  ),
  notes: ({ draft, onEdit }) => (
    <DetailInput
      label={detailLabels.notes}
      initial={draft.notes}
      lines={notesLines}
      maxLength={maximumTransactionNotesLength}
      onChange={(notes) => onEdit({ notes })}
    />
  ),
};

export const DetailPopup = ({
  covered,
  ...props
}: DetailBodyProps & Readonly<{ covered: boolean }>): JSX.Element => (
  <Popup title={detailLabels[props.detail]} covered={covered} onClose={props.onClose}>
    {detailBodies[props.detail](props)}
  </Popup>
);
