export { isLocalForwardingOperation } from "./internal/native-forwarding";

export { submitForExtractionInput, validationFailed } from "./internal/statement-ingestion";

export {
  dispatchLocalForwarding,
  reserveBatchForwarding,
  prepareLocalForwardingEnable,
  readForwarding as readLocalForwarding,
  forwardingAddressOf,
} from "./internal/native-forwarding";

export {
  dispatchLocalReview,
  isLocalReviewOperation,
  readReviewItem as readLocalReviewItem,
  workspace as readLocalReviewWorkspace,
} from "./internal/local-review";

export { prepareLocalReviewEdit } from "./internal/local-review-edit";

export {
  prepareLocalDecision as prepareLocalStatementDecision,
  prepareLocalAbandon as prepareLocalStatementAbandonment,
  resolveOrigin as localHostedStatementOrigin,
} from "./internal/local-statement-decision";

export { retainDocumentOrigin as retainLocalStatementDocumentOrigin } from "./internal/local-document";

export {
  localSubmission as readLocalSubmission,
  localReviewPage as readLocalReviewPage,
  observeDocumentPublication as readLocalDocumentPublication,
} from "./internal/local-review-list";
