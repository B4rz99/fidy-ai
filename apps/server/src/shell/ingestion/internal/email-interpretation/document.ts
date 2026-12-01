import { Array as EffectArray, Option } from "effect";
import { type DefaultTreeAdapterMap, defaultTreeAdapter, parse } from "parse5";

type Node = DefaultTreeAdapterMap["node"];

type Element = DefaultTreeAdapterMap["element"];

const maximumNodes = 4_000;

const maximumDepth = 64;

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

type TraversalState = {
  nodes: number;
  cellNodes: number;
  overflow: boolean;
};

type PendingNode = Readonly<{ node: Node; depth: number }>;

const exceedsTraversalBounds = (nodes: number, depth: number): boolean =>
  nodes > maximumNodes || depth > maximumDepth;

const isHidden = (element: Element): boolean =>
  defaultTreeAdapter
    .getAttrList(element)
    .some(
      ({ name, value }) =>
        name === "hidden" ||
        (name === "aria-hidden" && value.trim().toLowerCase() === "true") ||
        (name === "style" && hiddenStyle.test(value))
    );

export type EmailDocument = Readonly<{
  text: string;
  readableText: string;
  rows: ReadonlyArray<ReadonlyArray<string>>;
  readableRows: ReadonlyArray<ReadonlyArray<string>>;
}>;

const readableDocumentText = (text: string): string =>
  text
    .normalize("NFKC")
    .replaceAll(/\p{White_Space}+/gu, " ")
    .trim();

export const normalizeDocumentText = (text: string): string =>
  readableDocumentText(text).toLowerCase();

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
  state.traversal.cellNodes += 1;

  if (exceedsTraversalBounds(state.traversal.cellNodes, current.depth)) {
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
        if (!isHidden(element) && !ignoredElements.has(element.tagName)) {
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
): ReadonlyArray<string> => {
  const cells = defaultTreeAdapter
    .getChildNodes(row)
    .filter((node) => defaultTreeAdapter.isElementNode(node))
    .filter((child) => child.tagName === "td" || child.tagName === "th");

  return cells.length === 2
    ? cells.map((cell) => readableDocumentText(boundedNodeText(cell, depth + 1, traversal)))
    : [];
};

export const parseEmailDocument = (html: string): Option.Option<EmailDocument> => {
  const root = parse(html);

  const traversal: TraversalState = {
    nodes: 0,
    cellNodes: 0,
    overflow: false,
  };

  const text: Array<string> = [];
  const readableRows: Array<ReadonlyArray<string>> = [];

  const visitElement = (element: Element, depth: number): void => {
    if (isHidden(element) || ignoredElements.has(element.tagName)) {
      return;
    }

    if (element.tagName === "tr") {
      const cells = directCells(element, depth, traversal);

      if (cells.length > 0) {
        readableRows.push(cells);
      }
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

  const readableText = readableDocumentText(text.join(" "));
  const normalized = readableText.toLowerCase();

  const unsafe = traversal.overflow || normalized.length > maximumNormalizedText;

  const rows = readableRows.map((row) => row.map((cell) => cell.toLowerCase()));

  return unsafe
    ? Option.none()
    : Option.some({ text: normalized, readableText, rows, readableRows });
};
