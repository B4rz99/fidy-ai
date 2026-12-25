import { Data, Array as EffectArray, Option, Predicate, Result } from "effect";
import { type DefaultTreeAdapterMap, defaultTreeAdapter, parse } from "parse5";
import { toStreamSafeText } from "~/ingestion/model.pure";

type Node = DefaultTreeAdapterMap["node"];

type Element = DefaultTreeAdapterMap["element"];

const maximumNodes = 4_000;

const maximumDepth = 64;

const maximumOpenElements = 512;

const maximumNormalizedText = 80_000;

const ignoredElements = new Set([
  "script",
  "template",
  "noscript",
  "head",
  "style",
  "title",
  "link",
  "meta",
]);

const hiddenStyle =
  /(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0)(?:\s*!important)?/iu;

type AttributeList = Element["attrs"];

type TraversalState = {
  nodes: number;
  overflow: boolean;
  readonly hiddenAttributes: Map<AttributeList, boolean>;
};

type PendingNode = Readonly<{ node: Node; depth: number }>;

const exceedsTraversalBounds = (nodes: number, depth: number): boolean =>
  nodes > maximumNodes || depth > maximumDepth;

const hidesContent = (attributes: AttributeList): boolean =>
  attributes.some(
    ({ name, value }) =>
      name === "hidden" ||
      (name === "aria-hidden" && value.trim().toLowerCase() === "true") ||
      (name === "style" && hiddenStyle.test(value))
  );

const isHidden = (element: Element, { hiddenAttributes }: TraversalState): boolean => {
  const attributes = defaultTreeAdapter.getAttrList(element);
  const hidden = hiddenAttributes.get(attributes) ?? hidesContent(attributes);
  hiddenAttributes.set(attributes, hidden);

  return hidden;
};

export type EmailText = Readonly<{ normalized: string; readable: string }>;

export type EmailRow = Readonly<{ label: EmailText; value: EmailText }>;

export type EmailDocument = Readonly<{ text: EmailText; rows: ReadonlyArray<EmailRow> }>;

export const readableDocumentText = (text: string): string =>
  toStreamSafeText(text)
    .normalize("NFKC")
    .replaceAll(/\p{White_Space}+/gu, " ")
    .trim();

export const normalizeDocumentText = (text: string): string =>
  readableDocumentText(text).toLowerCase();

const emailText = (text: string): EmailText => {
  const readable = readableDocumentText(text);

  return { normalized: readable.toLowerCase(), readable };
};

const requiredNode = (node: Option.Option<Node>): Node => {
  if (Option.isNone(node)) throw new Error("Expected an email document node");

  return node.value;
};

const requiredPendingNode = (node: Option.Option<PendingNode>): PendingNode => {
  if (Option.isNone(node)) throw new Error("Expected a pending email document node");

  return node.value;
};

const appendChildren = (element: Element, depth: number, pending: Array<PendingNode>): void => {
  const children = defaultTreeAdapter.getChildNodes(element);

  for (let index = children.length - 1; index >= 0; index -= 1) {
    pending.push({ node: requiredNode(EffectArray.get(children, index)), depth: depth + 1 });
  }
};

type CellTextState = Readonly<{
  traversal: TraversalState;
  text: Array<string>;
  pending: Array<PendingNode>;
}>;

const inspectPendingNode = (current: PendingNode, state: CellTextState): void => {
  state.traversal.nodes += 1;

  if (exceedsTraversalBounds(state.traversal.nodes, current.depth)) {
    state.traversal.overflow = true;

    return;
  }

  if (defaultTreeAdapter.isTextNode(current.node)) {
    state.text.push(current.node.value);

    return;
  }

  Option.match(
    Option.liftPredicate(current.node, (node) => defaultTreeAdapter.isElementNode(node)),
    {
      onNone: () => undefined,
      onSome: (element) => {
        if (!isHidden(element, state.traversal) && !ignoredElements.has(element.tagName)) {
          appendChildren(element, current.depth, state.pending);
        }
      },
    }
  );
};

const boundedNodeText = (root: Node, rootDepth: number, traversal: TraversalState): string => {
  const text: Array<string> = [];
  const pending: Array<PendingNode> = [{ node: root, depth: rootDepth }];

  while (pending.length > 0 && !traversal.overflow) {
    inspectPendingNode(requiredPendingNode(Option.fromNullishOr(pending.pop())), {
      traversal,
      text,
      pending,
    });
  }

  return text.join(" ");
};

const directCells = (
  row: Element,
  depth: number,
  traversal: TraversalState
): Option.Option<EmailRow> => {
  const cells = defaultTreeAdapter
    .getChildNodes(row)
    .filter((node) => defaultTreeAdapter.isElementNode(node))
    .filter((child) => child.tagName === "td" || child.tagName === "th");

  const [label, value] = cells;

  return cells.length !== 2 || label === undefined || value === undefined
    ? Option.none()
    : Option.some({
        label: emailText(boundedNodeText(label, depth + 1, traversal)),
        value: emailText(boundedNodeText(value, depth + 1, traversal)),
      });
};

class MarkupBoundsExceeded extends Data.TaggedError("MarkupBoundsExceeded") {}

const parseBounded = (html: string): Option.Option<DefaultTreeAdapterMap["document"]> => {
  const attributeLists = new Set<AttributeList>();
  let reopenedElements = 0;
  let openElements = 0;

  const treeAdapter: typeof defaultTreeAdapter = {
    ...defaultTreeAdapter,
    createElement: (tag, namespace, attributes) => {
      if (attributeLists.has(attributes)) reopenedElements += 1;

      if (reopenedElements > maximumNodes) throw new MarkupBoundsExceeded();
      attributeLists.add(attributes);

      return defaultTreeAdapter.createElement(tag, namespace, attributes);
    },
    onItemPush: () => {
      openElements += 1;

      if (openElements > maximumOpenElements) throw new MarkupBoundsExceeded();
    },
    onItemPop: () => {
      openElements -= 1;
    },
  };

  return Result.getSuccess(
    Result.try({
      try: () => parse(html, { treeAdapter }),
      catch: (cause) => {
        if (Predicate.isTagged(cause, "MarkupBoundsExceeded")) return cause;

        throw cause;
      },
    })
  );
};

type TableRow = Readonly<{ element: Element; depth: number }>;

const readDocument = (root: DefaultTreeAdapterMap["document"]): Option.Option<EmailDocument> => {
  const traversal: TraversalState = { nodes: 0, overflow: false, hiddenAttributes: new Map() };
  const text: Array<string> = [];
  const tableRows: Array<TableRow> = [];

  const visitElement = (element: Element, depth: number): void => {
    if (isHidden(element, traversal) || ignoredElements.has(element.tagName)) {
      return;
    }

    if (element.tagName === "tr") {
      tableRows.push({ element, depth });
    }

    for (const child of defaultTreeAdapter.getChildNodes(element)) {
      visit(child, depth + 1);
    }
  };

  const visit = (node: Node, depth: number): void => {
    traversal.nodes += 1;

    if (exceedsTraversalBounds(traversal.nodes, depth)) {
      traversal.overflow = true;

      return;
    }

    if (defaultTreeAdapter.isTextNode(node)) {
      text.push(node.value);

      return;
    }

    if (defaultTreeAdapter.isElementNode(node)) {
      visitElement(node, depth);
    }
  };

  for (const child of defaultTreeAdapter.getChildNodes(root)) {
    visit(child, 1);
  }

  if (traversal.overflow) return Option.none();
  const documentText = emailText(text.join(" "));

  if (documentText.normalized.length > maximumNormalizedText) return Option.none();
  const cells: TraversalState = { ...traversal, nodes: 0 };

  const rows = tableRows.flatMap(({ element, depth }) =>
    Option.toArray(directCells(element, depth, cells))
  );

  return cells.overflow ? Option.none() : Option.some({ text: documentText, rows });
};

export const parseEmailDocument = (html: string): Option.Option<EmailDocument> =>
  Option.flatMap(parseBounded(html), readDocument);
