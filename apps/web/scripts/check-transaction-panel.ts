import assert from "node:assert/strict";
import { Config, Effect, Option } from "effect";

const { chromium } = await import("@playwright/test");

const stylesheet = (name: string): string =>
  Bun.fileURLToPath(new URL(`../src/ui/components/${name}`, import.meta.url));

const executable = await Config.String("ASSESSMENT_CHROMIUM").pipe(
  Config.option,
  Effect.runPromise
);

const browser = await chromium.launch({ executablePath: Option.getOrUndefined(executable) });

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.setContent(`
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; }
      #rows { height: 300vh; }
      fieldset { height: 120vh; }
    </style>
    <div class="application-shell"><div class="application-workspace">
      <main data-transaction-slot="transaction-workspace" data-panel-open="true">
        <h1>Transacciones</h1>
        <div data-transaction-slot="transaction-columns">
          <div id="rows" data-transaction-slot="transaction-records">Historial</div>
          <dialog open data-transaction-slot="transaction-context-panel">
            <form aria-label="Corregir transacción">
              <fieldset><input aria-label="Contraparte"></fieldset>
              <div data-transaction-slot="transaction-form-actions"><button>Guardar</button></div>
            </form>
          </dialog>
        </div>
      </main>
    </div></div>`);
  await page.addStyleTag({ path: stylesheet("application.css") });
  await page.addStyleTag({ path: stylesheet("transactions.css") });

  const pointer = { x: 400, y: 500, scroll: 10_000 };
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.wheel(0, pointer.scroll);
  await page
    .waitForFunction(
      () =>
        (document.querySelector("#rows")?.getBoundingClientRect().bottom ?? Infinity) <=
        window.innerHeight,
      undefined,
      { timeout: 5000 }
    )
    .catch(() => assert.fail("The wheel must reach the last Transaction on a desktop viewport"));

  const reachable = (control: ReturnType<typeof page.getByRole>): Promise<boolean> =>
    control.evaluate((element) => {
      element.scrollIntoView({ block: "center", behavior: "instant" });
      const rect = element.getBoundingClientRect();

      return element.contains(
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      );
    });

  assert.ok(
    await reachable(page.getByRole("button", { name: "Guardar" })),
    "Save must be reachable in one scroll"
  );
  assert.ok(
    await reachable(page.getByRole("textbox")),
    "The user must be able to scroll back to Counterparty"
  );
} finally {
  await browser.close();
}
