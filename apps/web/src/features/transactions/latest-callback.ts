import { useLayoutEffect, useRef, useState } from "react";

export const useLatestCallback = (callback: (id: string) => void): ((id: string) => void) => {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  });

  const [stable] = useState(
    () =>
      (id: string): void =>
        latest.current(id)
  );

  return stable;
};
