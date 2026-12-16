import { Erasure as NativeErasure } from "~/test-support/settled-worker.test-fixture";
import { caseAlarmTable } from "./case-alarm-marker.test-fixture";

export { default } from "~/test-support/settled-worker.test-fixture";

export * from "~/test-support/settled-worker.test-fixture";

export class Erasure extends NativeErasure {
  override alarm(): Promise<void> {
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS ${caseAlarmTable}(id INTEGER PRIMARY KEY)`);

    const { id } = sql
      .exec<{ id: number }>(`INSERT INTO ${caseAlarmTable} DEFAULT VALUES RETURNING id`)
      .one();

    return super.alarm().finally(() => {
      sql.exec(`DELETE FROM ${caseAlarmTable} WHERE id=?`, id);

      if (sql.exec(`SELECT 1 FROM ${caseAlarmTable}`).toArray().length === 0) {
        sql.exec(`DROP TABLE ${caseAlarmTable}`);
      }
    });
  }
}
