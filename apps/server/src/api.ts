import { CanonicalTelemetry, ValidationGate } from "~/public-http/declarations";
import { HttpApi, type HttpApiGroup, OpenApi } from "effect/http-api";
import { TokenAuthorization } from "~/authorization/declarations";
import { bindOperationCatalog, makeOperationCatalog } from "~/canonical-catalog/declarations";
import { BrowserLoginGroup } from "~/browser-login/declarations";
import { BudgetsGroup } from "~/budgets/declarations";
import { ConnectionsGroup } from "~/connections/declarations";
import { CategoriesGroup } from "~/categories/declarations";
import { DashboardGroup } from "~/dashboard/declarations";
import { EmailAuthenticationGroup } from "~/email-authentication/declarations";
import { IdentityGroup } from "~/identity/declarations";
import { RecurringPlansGroup } from "~/recurring-plans/declarations";
import { RecurringGroup } from "~/recurring/declarations";
import { InsightsGroup } from "~/insights/declarations";
import { IngestionGroup } from "~/ingestion/declarations";
import { MemoryGroup } from "~/memory/declarations";
import { makeOperationsGroup } from "~/operations/declarations";
import { SubscriptionGroup } from "~/subscription/declarations";
import { PATsGroup } from "~/tokens/declarations";
import { QuotasGroup } from "~/quotas/declarations";
import { RecoveryGroup } from "~/recovery/declarations";
import { TransactionsGroup } from "~/transactions/declarations";
import { NoticesGroup } from "~/shell/notices/contract";
import { OnboardingGroup } from "~/onboarding/declarations";

const OrdinaryFidyApi = HttpApi.make("fidy")
  .add(BrowserLoginGroup)
  .add(IdentityGroup)
  .add(CategoriesGroup)
  .add(BudgetsGroup)
  .add(ConnectionsGroup)
  .add(DashboardGroup)
  .add(EmailAuthenticationGroup)
  .add(TransactionsGroup)
  .add(IngestionGroup)
  .add(InsightsGroup)
  .add(RecurringGroup)
  .add(RecurringPlansGroup)
  .add(MemoryGroup)
  .add(NoticesGroup)
  .add(OnboardingGroup)
  .add(SubscriptionGroup)
  .add(QuotasGroup)
  .add(PATsGroup)
  .add(RecoveryGroup);

const ordinaryOperationCatalog = makeOperationCatalog(OrdinaryFidyApi);

const OperationsGroup = makeOperationsGroup(ordinaryOperationCatalog);

export class FidyApi extends OrdinaryFidyApi.add(OperationsGroup)
  .middleware(ValidationGate)
  .middleware(TokenAuthorization)
  .middleware(CanonicalTelemetry)
  .annotate(OpenApi.Title, "fidy-ai canonical API") {}

export const operationCatalog = makeOperationCatalog(FidyApi);

type ApiGroups<Api> = Api extends HttpApi.HttpApi<infer _Identifier, infer Groups> ? Groups : never;

export type FidyApiGroups = ApiGroups<typeof FidyApi>;

type GroupOperationIds<Group> = Group extends HttpApiGroup.Constraint
  ? `${HttpApiGroup.Identifier<Group>}.${HttpApiGroup.Endpoints<Group>["identifier"]}`
  : never;

export type OperationId = GroupOperationIds<ApiGroups<typeof FidyApi>>;

bindOperationCatalog(operationCatalog);
