import { UserStore as NativeUserStore } from "~/workers/core-worker";

export { default } from "~/workers/core-worker";

export * from "~/workers/core-worker";

export class UserStore extends NativeUserStore {
  override fetch(request: Request): Promise<Response> {
    if (request.url === "https://fixture.invalid/database-size") {
      return Promise.resolve(Response.json(this.ctx.storage.sql.databaseSize));
    }

    return super.fetch(request);
  }
}
