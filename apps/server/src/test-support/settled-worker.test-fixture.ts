import { Option } from "effect";
import {
  Directory as ProductionDirectory,
  Erasure as ProductionErasure,
  Maintenance as ProductionMaintenance,
  UserStore as ProductionUserStore,
} from "~/workers/core-worker";
import { type SettledRows, settledRowsOf } from "./settled-rows.test-fixture";
import {
  answerVirtualTimers,
  installVirtualTimers,
  virtualTimersMinDelay,
} from "./virtual-timers.test-fixture";

export { default } from "~/workers/core-worker";

export * from "~/workers/core-worker";

const settledFetch = (
  settled: SettledRows,
  request: Request,
  next: (request: Request) => Promise<Response>
): Promise<Response> => {
  const answer = Option.orElse(settled.answer(request), () => answerVirtualTimers(request));

  return Option.isSome(answer) ? answer.value : next(request);
};

export class UserStore extends ProductionUserStore {
  private readonly settledRows = settledRowsOf(this.ctx.storage);
  constructor(...args: ConstructorParameters<typeof ProductionUserStore>) {
    super(...args);

    const minDelay = virtualTimersMinDelay(args[1]);

    if (Option.isSome(minDelay)) installVirtualTimers(minDelay.value);
  }

  override fetch(request: Request): Promise<Response> {
    return settledFetch(this.settledRows, request, (next) => super.fetch(next));
  }
}

export class Directory extends ProductionDirectory {
  private readonly settledRows = settledRowsOf(this.ctx.storage);
  constructor(...args: ConstructorParameters<typeof ProductionDirectory>) {
    super(...args);

    const minDelay = virtualTimersMinDelay(args[1]);

    if (Option.isSome(minDelay)) installVirtualTimers(minDelay.value);
  }

  override fetch(request: Request): Promise<Response> {
    return settledFetch(this.settledRows, request, (next) => super.fetch(next));
  }
}

export class Maintenance extends ProductionMaintenance {
  private readonly settledRows = settledRowsOf(this.ctx.storage);

  override fetch(request: Request): Promise<Response> {
    return settledFetch(this.settledRows, request, (next) => super.fetch(next));
  }
}

export class Erasure extends ProductionErasure {
  private readonly settledRows = settledRowsOf(this.ctx.storage);

  override fetch(request: Request): Promise<Response> {
    return settledFetch(this.settledRows, request, (next) => super.fetch(next));
  }
}
