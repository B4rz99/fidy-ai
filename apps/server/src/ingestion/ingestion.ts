export { isLocalForwardingOperation } from "~/ingestion/internal/native-forwarding";

export {
  submitForExtractionInput,
  validationFailed,
} from "~/ingestion/internal/statement-ingestion";

export {
  dispatchLocalForwarding,
  reserveBatchForwarding,
  prepareLocalForwardingEnable,
  readForwarding as readLocalForwarding,
  syncAnnouncedFilterRevisions as syncLocalFilterRevisions,
  forwardingAddressOf,
} from "~/ingestion/internal/native-forwarding";

export {
  dispatchLocalReview,
  isLocalReviewOperation,
  readReviewItem as readLocalReviewItem,
  workspace as readLocalReviewWorkspace,
} from "~/ingestion/internal/local-review";

export { prepareLocalReviewEdit } from "~/ingestion/internal/local-review-edit";

export {
  prepareLocalDecision as prepareLocalStatementDecision,
  prepareLocalAbandon as prepareLocalStatementAbandonment,
  resolveOrigin as localHostedStatementOrigin,
} from "~/ingestion/internal/local-statement-decision";

export { retainDocumentOrigin as retainLocalStatementDocumentOrigin } from "~/ingestion/internal/local-document";

export {
  localSubmission as readLocalSubmission,
  localReviewPage as readLocalReviewPage,
  observeDocumentPublication as readLocalDocumentPublication,
} from "~/ingestion/internal/local-review-list";
