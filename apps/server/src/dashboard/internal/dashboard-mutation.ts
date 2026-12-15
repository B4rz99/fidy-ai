import { defaultDashboard } from "~/dashboard/decisions.pure";
import { categoryIds } from "~/core/categories/contract";
import { type DashboardDocument, WidgetId } from "~/dashboard/model.pure";
import { transactionId } from "../../../cloudflare/canonical-work/operations";

export const defaultDocument = (): DashboardDocument =>
  defaultDashboard({
    restaurantCategoryId: categoryIds.restaurantes,
    widgetIds: [
      WidgetId.make(transactionId()),
      WidgetId.make(transactionId()),
      WidgetId.make(transactionId()),
      WidgetId.make(transactionId()),
    ],
  });
