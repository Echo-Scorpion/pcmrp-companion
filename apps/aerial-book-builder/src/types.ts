export const TicketType = {
  PURCHASED: 'PURCHASED',
  SUB_ASSEMBLY: 'SUB ASSEMBLY',
  WELD: 'WELD',
  FAB: 'FAB',
  ASSEMBLY: 'ASSEMBLY',
} as const;

export type TicketType = (typeof TicketType)[keyof typeof TicketType];

/** Union type for dynamic part types: built-in enum OR user-defined string */
export type TicketTypeValue = TicketType | string;

export interface BomNode {
  part_number: string;
  description: string;
  model_no: string;
  rev_level: string;
  level: number;
  qty_per: number;
  qty_required: number;
  on_hand: number;
  on_order: number;
  effective_available: number;
  part_assy: string;
  locate: string;
  uom: string;
  item_number: string;
  refdesmemo: string;
  net_needed: number;
  ticket_type: TicketTypeValue;
  is_override: boolean;
  avail: number;
  system_demand: number;
  override_notes: string;
  override_has_print: boolean | null;
  override_print_file: string;
  comment: string;
  children: BomNode[];
  lead_days?: number;
  lead_source?: 'override' | 'pcmrp' | 'type_default' | 'global_default';
}

/** Order type badge for SalesOrderSelector */
export type SoOrderType = 'A' | 'A+K' | 'K' | 'P' | 'D';

/** Ship date status for SalesOrderSelector */
export type SoShipStatus = 'OVERDUE' | 'AT RISK' | 'NO DATE' | 'ON TRACK';

/** Line item within a sales order (from get_so_selector_data IPC) */
export interface SoLineItem {
  partno: string;
  type: 'aerial' | 'kit' | 'part' | 'decal';
  description: string;
}

/** Sales order entry from get_so_selector_data IPC */
export interface SoSelectorOrder {
  sales_order: string;
  order_type: SoOrderType;
  customer: string;
  ship_date: string | null;
  status: SoShipStatus;
  description: string;
  line_items: SoLineItem[];
}

/** Production Orders row item */
export interface ProductionOrderItem {
  part_number: string;
  description: string;
  ticket_type: string;
  qty_required: number;
  on_hand: number;
  net_needed: number;
  lead_days?: number;
  lead_source?: 'override' | 'pcmrp' | 'type_default' | 'global_default';
}

/** Production Orders data response from get_production_orders_data IPC */
export interface ProductionOrdersDataResponse {
  items: ProductionOrderItem[];
  aerial_count: number;
  table_id?: string;
  planning?: {
    mode: 'canonical';
    authoritative_path: 'canonical';
    writes_permitted: false;
    snapshot_id: string;
    as_of_date: string;
    policy_version: string;
    freshness: {
      last_load: string | null;
      is_stale: boolean;
      offline: boolean;
    };
  };
}

/** Part type from the registry */
export interface PartType {
  name: string;
  color: string;
  description: string;
  sort_order: number;
  is_work_order: boolean;
  show_in_production_orders: boolean;
  show_in_shipout: boolean;
  default_lead_time_days: number;
}

/** Staple position options for printing */
export type StaplePosition =
  | 'None'
  | 'StapleTopLeft'
  | 'StapleTopRight'
  | 'StapleDualLeft'
  | 'StapleDualTop';

/** Printer info returned from list_printers IPC */
export interface PrinterInfo {
  name: string;
  is_default: boolean;
  supports_stapling: boolean;
}

/** Report types that support per-report print overrides */
export type ReportType = 'book' | 'make' | 'work_order';

/** Print settings stored in session */
export interface PrintSettings {
  printerName: string;
  staplePosition: StaplePosition;
  copies: number;
  /** Master staple toggle. When false, staple_position is ignored. */
  staple: boolean;
}

/** Per-report-type print settings with shared defaults and per-report overrides */
export interface PrintSettingsStore {
  default: PrintSettings;
  overrides: Partial<Record<ReportType, Partial<PrintSettings>>>;
}

// ─── Print queue ─────────────────────────────────────────────────────────────

/** Print job from the retained print queue storage. */
export interface JobInfo {
  id: number;
  type: 'print_document';
  priority: number;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  data: string | Record<string, unknown>;
  result: string | Record<string, unknown> | null;
  retry_count: number;
  max_retries: number;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
  parent_job_id?: number | null;
}

export interface BookCancellationResult {
  status: string;
  message?: string;
  print_jobs?: JobInfo[];
  job_summary?: Record<
    'total' | 'completed' | 'running' | 'pending' | 'failed' | 'cancelled',
    number
  >;
}

export interface ProductionDocumentPacket {
  output_path: string;
  part_number: string;
}

export interface IndividualWorkOrderDeliverySuccess {
  delivery_id: number;
  idempotency_key: string;
  delivery_mode: 'pdf' | 'print';
  status: 'completed' | 'submitted';
  packets: ProductionDocumentPacket[];
  merged_path: string;
  print_jobs: JobInfo[];
  skipped?: Array<{ part_number: string; reason: string }>;
  drawing_problems?: DrawingProblem[];
  preparation_id?: string;
  accepted_warning_ids?: string[];
  source?: PreflightResult['source'];
  preparation_resource?: {
    path: string;
    artifact: { version: number; artifact_id: string; sha256: string; byte_length: number };
  };
  planning?: {
    snapshot_id: string;
    as_of_date: string;
    policy_version: string;
    source_time: string | null;
  };
  replayed: boolean;
  message?: string;
}

export interface ProductionDocumentFailure {
  status: 'failed' | 'partial';
  message?: string;
  delivery_id?: number;
  idempotency_key?: string;
  delivery_mode?: 'pdf' | 'print';
  retry_allowed?: boolean;
  regenerate_allowed?: boolean;
  idempotency_conflict?: boolean;
  print_jobs?: JobInfo[];
  replayed?: boolean;
}

export interface ProductionDocumentInProgress {
  status: 'pending' | 'running';
  delivery_id: number;
  idempotency_key: string;
  delivery_mode: 'pdf' | 'print';
  message: string;
  print_jobs: JobInfo[];
  replayed: boolean;
}

/** Durable result from deliver_individual_work_orders IPC. */
export type IndividualWorkOrderDeliveryResult =
  | IndividualWorkOrderDeliverySuccess
  | ProductionDocumentInProgress
  | ProductionDocumentFailure;

/** Result from cancel/retry/reprint Production Documents IPC actions. */
export interface ProductionDocumentJobActionResult {
  id?: number;
  status: JobInfo['status'];
  retry_count?: number;
  retry_allowed?: boolean;
  replayed?: boolean;
  idempotency_conflict?: boolean;
  message?: string;
}

/** Inventory change record from get_inventory_history IPC */
export interface InventoryChange {
  id: number;
  part_number: string;
  field: 'onhand' | 'onorder' | 'avail';
  old_value: number;
  new_value: number;
  delta: number;
  snapshot_time: string;
  created_at: string;
}

/** Override audit trail entry from get_override_history IPC */
export interface OverrideHistoryEntry {
  id: number;
  part_number: string;
  old_type: string | null;
  new_type: string;
  timestamp: string;
  user_id: string;
}

export interface DrawingProblem {
  part_number: string;
  reason:
    | 'root_unavailable'
    | 'no_association'
    | 'custom_file_missing'
    | 'file_missing'
    | 'unreadable_file';
  filename: string;
}

/** Pre-flight check result from preflight_check IPC */
export interface PreflightResult {
  missing_drawings: string[];
  drawing_problems?: DrawingProblem[];
  preparation_id?: string;
  warning_ids?: string[];
  source?: { last_load: string | null; is_stale: boolean; offline: boolean };
}

// ─── Wave 10: PostgreSQL Server Setup ────────────────────────────────────────

/** Database connection configuration fields */
export interface DatabaseConfig {
  host: string;
  port: string;
  dbname: string;
  username: string;
  password: string;
}

/** Connection status from test or live check */
export type DatabaseConnectionStatus = 'disconnected' | 'connected' | 'testing' | 'error';

/** Result from validate_pg_connection IPC */
export interface PgConnectionResult {
  connected: boolean;
  schema_ready: boolean;
  version: string;
  latency_ms?: number;
  error?: string;
}

/** Response from refresh_data IPC with explicit offline/failure state. */
export interface ObservationStatus {
  observation_status?: 'applied' | 'pending';
  observation_error?: string;
  observation_maintenance_error?: string;
  publication_state?: 'published' | 'blocked';
}

export interface RefreshDataResponse extends ObservationStatus {
  offline: boolean;
  error?: string;
  partmast?: number;
  bom?: number;
  sales?: number;
  missing_tables?: string[];
}

/** User profile from the users table */
export interface UserProfile {
  id: string;
  display_name: string;
  role: 'admin' | 'scheduler' | 'buyer' | 'engineer';
  default_module: string;
  is_active: boolean;
  created_at: string;
  last_active_at: string | null;
}

/** Canonical Inventory Lookup response from get_inventory_part_planning IPC. */
export interface PurchaseTimingWarning {
  planning_demand_id: string | null;
  need_by_date: string | null;
  reason_codes: string[];
}

export interface PlanningSupplyEvidence extends Record<string, unknown> {
  timing_warnings?: PurchaseTimingWarning[];
}

export interface InventoryPlanningResponse {
  mode: 'canonical';
  authoritative_path: 'canonical';
  writes_permitted: false;
  snapshot_id: string;
  as_of_date: string;
  policy_version: string;
  system_demand: number;
  effective_available: number;
  net_needed: number;
  on_hand: number;
  on_order: number;
  open_purchase_supply: number;
  allocated_supply: number;
  allocated_purchase_supply: number;
  inventory_deficit: number;
  evidence: {
    demands: Array<Record<string, unknown>>;
    supply: PlanningSupplyEvidence[];
    allocations: Array<Record<string, unknown>>;
    shortages: Array<Record<string, unknown>>;
    inventory_deficits: Array<Record<string, unknown>>;
  };
  freshness: {
    last_load: string | null;
    is_stale: boolean;
    offline: boolean;
  };
}
