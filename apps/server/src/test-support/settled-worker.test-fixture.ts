import { Option } from "effect";
import { UserStore as ProductionUserStore } from "~/workers/core-worker";
import { settledRowsOf } from "./settled-rows.test-fixture";

export { default } from "~/workers/core-worker";

export * from "~/workers/core-worker";

export class UserStore extends ProductionUserStore {
  private readonly settledRows = settledRowsOf(this.ctx.storage.sql);

  override fetch(request: Request): Promise<Response> {
    const settled = this.settledRows.answer(request);

    if (Option.isSome(settled)) return settled.value;

    return super.fetch(request).finally(() => this.settledRows.recheck());
  }

  override alarm(): Promise<void> {
    return super.alarm().finally(() => this.settledRows.recheck());
  }
}
