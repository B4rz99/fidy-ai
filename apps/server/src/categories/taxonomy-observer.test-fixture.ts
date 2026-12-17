import { Option, Schema } from "effect";
import { CategoryReference } from "./model.pure";
import { currentCategoryRelease, interpretCategory } from "./decisions.pure";

export const observerWorker = {
  fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === "/release") {
      return Promise.resolve(Response.json(currentCategoryRelease));
    }

    return request.json().then((raw) => {
      const reference = Schema.decodeUnknownSync(CategoryReference)(raw);
      const category = interpretCategory({ release: currentCategoryRelease, reference });

      return Option.isNone(category)
        ? new Response(null, { status: 409 })
        : Response.json(category.value);
    });
  },
};
