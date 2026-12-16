import { UserStore as NativeUserStore } from "~/test-support/settled-worker.test-fixture";

export { default } from "~/test-support/settled-worker.test-fixture";

export * from "~/test-support/settled-worker.test-fixture";

export class UserStore extends NativeUserStore {
  override fetch(request: Request): Promise<Response> {
    if (request.url === "https://fixture.invalid/database-size") {
      return Promise.resolve(Response.json(this.ctx.storage.sql.databaseSize));
    }

    return super.fetch(request);
  }
}
