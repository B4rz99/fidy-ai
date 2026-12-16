type Waiter<Item> = Readonly<{
  ready: (items: ReadonlyArray<Item>) => boolean;
  resolve: (items: ReadonlyArray<Item>) => void;
}>;

export type Recording<Item> = Readonly<{
  items: ReadonlyArray<Item>;
  push: (item: Item) => void;
  atLeast: (count: number) => Promise<ReadonlyArray<Item>>;
  until: (ready: (items: ReadonlyArray<Item>) => boolean) => Promise<ReadonlyArray<Item>>;
  answer: (url: URL) => Promise<Response>;
}>;

/** An in-memory record a fixture appends to; readers can wait until it holds at least N items. */
export const recording = <Item>(): Recording<Item> => {
  const items: Item[] = [];
  const waiters = new Set<Waiter<Item>>();

  const push = (item: Item): void => {
    items.push(item);

    for (const waiter of waiters) {
      if (!waiter.ready(items)) continue;
      waiters.delete(waiter);
      waiter.resolve([...items]);
    }
  };

  const until = (
    ready: (recorded: ReadonlyArray<Item>) => boolean
  ): Promise<ReadonlyArray<Item>> => {
    if (ready(items)) return Promise.resolve([...items]);
    const { promise, resolve } = Promise.withResolvers<ReadonlyArray<Item>>();
    waiters.add({ ready, resolve });

    return promise;
  };

  const atLeast = (count: number): Promise<ReadonlyArray<Item>> =>
    until((recorded) => recorded.length >= count);

  const answer = (url: URL): Promise<Response> =>
    atLeast(Number(url.searchParams.get("atLeast") ?? "0")).then((recorded) =>
      Response.json(recorded)
    );

  return { items, push, atLeast, until, answer };
};
