import {
  readServicePolicy as generatedPolicy,
  subscribeInventory as generatedSubscribe,
} from './generated/sdk.gen';
import type { EventNotice, EventsResponse } from './generated/types.gen';
import { counter, isContext, ownedEvents, record } from '../lib/remoteProtocol';
import { displayPartTypes } from './displayPartTypes';

export {
  queryScheduleSources,
  previewProductionSchedule,
  listScheduleScenarios,
  openScheduleScenario,
  changeScheduleScenario,
  pollInventoryEvents,
  queryInventory,
  searchServiceAssemblies,
  readReportComponents,
  readWorkOrderComponents,
  searchOpenSalesOrders,
  searchSalesSource,
  searchSalesOrders,
  searchSalesCustomers,
  saveSalesCustomer,
  searchSalesParts,
  listCompanionSales,
  getCompanionSale,
  readSalesReport,
  changeCompanionSale,
  readPartPlanning,
  readCountReviews,
  readLotTrace,
  previewInventoryPolicy,
  recordRecount,
  listInventoryFilterValues,
  readWhereUsed,
  readServiceAccess,
  listCompanySystems,
  lookupWorkspace,
  configureCompanySystem,
  configureCompanyCatalog,
  readOperatorReadiness,
  readOperatorTrace,
  recordBinderCheck,
  readBinderHistory,
  readOperatorRecovery,
  listControlledDocuments,
  readControlledDocument,
  readControlledContent,
  uploadControlledChunk,
  approveControlledDocument,
  withdrawControlledDocument,
  pinControlledDocument,
  listDynamicForms,
  readDynamicForm,
  approveDynamicForm,
  withdrawDynamicForm,
  issueDynamicForm,
  recordDynamicForm,
  listAgentConnections,
  connectAgent,
  revokeAgent,
  readAgentRecords,
  listServiceUsers,
  searchServiceAccounts,
  saveServiceUser,
  savePersonalMenu,
  submitServiceSuggestion,
  listServiceSuggestions,
  listMySuggestions,
  reviewServiceSuggestion,
  listDispatchSources,
  previewDispatchRelease,
  listDispatchQueue,
  readDispatchJob,
  readDispatchReceipt,
  releaseDispatchJob,
  changeDispatchJob,
  openEngineeringBom,
  readEngineeringWorkspace,
  changeEngineeringWorkspace,
  readEngineeringBomAnalysis,
  saveEngineeringBomDraft,
  createSupplierQuoteRequest,
  createSupplierQuoteBatch,
  getSupplierQuoteRequest,
  listSupplierQuoteRequests,
  recordSupplierQuoteReply,
  recordSupplierQuoteReplies,
  savePurchaseDraft,
  updatePurchaseOrder,
  listPurchaseOrders,
  getPurchaseOrder,
  readBuyerReport,
  listPickJobs,
  readPickSheet,
  recordPickMovement,
  readObservedLeads,
  readLeadHistory,
  reviewObservedLead,
  classifyParts,
  setPartLead,
  changeTypeDefault,
  createPartType,
  updatePartType,
  deletePartType,
  readLibraryStatus,
  queryLibrary,
  readLibraryContent,
  prepareServiceReport,
  readServiceReportPreparation,
  calculateServiceReportTable,
  generateServiceReport,
  readServiceReportJob,
  readServiceReportPdf,
  prepareServiceWorkOrders,
  generateServiceWorkOrders,
  readServiceWorkOrders,
  readServiceWorkOrderPdf,
  calculateServiceWorkOrderBom,
  prepareServiceBook,
  generateServiceBook,
  readServiceBook,
  readServiceBookPdf,
} from './generated/sdk.gen';

export async function readServicePolicy(options: Parameters<typeof generatedPolicy<false>>[0]) {
  const reply = await generatedPolicy(options);
  const policy = reply.data;
  if (!policy?.quote_destinations?.length && !policy?.bom_destinations?.length) return reply;
  return {
    ...reply,
    data: {
      ...policy,
      values: {
        ...policy.values,
        part_types: displayPartTypes(
          policy.values.part_types,
          policy.quote_destinations,
          policy.bom_destinations,
        ),
      },
    },
  };
}

function notice(value: unknown): EventNotice | EventsResponse {
  if (
    record(value) &&
    value.contract === 'companion-v1' &&
    isContext(value.context) &&
    counter(value.cursor, true) &&
    (value.policy_revision === null || counter(value.policy_revision)) &&
    (value.generation_id === null ||
      (typeof value.generation_id === 'string' && /^[0-9a-f]{64}$/.test(value.generation_id)))
  ) {
    const keys = Object.keys(value).sort().join();
    if (
      keys === 'context,contract,cursor,generation_id,kind,policy_revision' &&
      (value.kind === 'source_published' || value.kind === 'policy_changed')
    )
      return value as EventNotice;
    if (
      keys === 'context,contract,cursor,events,generation_id,next_cursor,policy_revision,resync' &&
      value.resync === true &&
      value.next_cursor === value.cursor &&
      Array.isArray(value.events) &&
      value.events.length === 0
    )
      return value as EventsResponse;
  }
  throw new Error('Invalid Inventory event payload');
}

export async function subscribeInventory(options: Parameters<typeof generatedSubscribe>[0]) {
  return ownedEvents(
    (signal) => generatedSubscribe({ ...options, signal }),
    notice,
    options.signal,
  );
}
