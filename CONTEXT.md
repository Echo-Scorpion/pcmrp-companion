# PCMRP Companion vocabulary

[Project overview](README.md) · [Planning example](docs/open-source/planning.md) · [Architecture](docs/open-source/architecture.md)

Use this glossary to interpret source names, calculations and design decisions. Some terms describe the wider manufacturing domain or criteria for a future transition. Their presence here does not establish availability in the source preview.

In the [eight-frame example](docs/open-source/planning.md), six seals are **Open Purchase Supply** and all six are allocated. They arrive after the **Need-By Date**, so they contribute no **On-Time Purchase Supply** for that demand.

- [Reading a production order](#reading-a-production-order)
- [Inventory and supply](#inventory-and-supply)
- [Purchase orders and receiving](#purchase-orders-and-receiving)
- [Routing and shop floor execution](#routing-and-shop-floor-execution)
- [Material transactions](#material-transactions)
- [Engineering drawings](#engineering-drawings)
- [People and organizations](#people-and-organizations)
- [Sales and shipping](#sales-and-shipping)
- [Invoicing and accounting](#invoicing-and-accounting)
- [Authority and operating decisions](#authority-and-operating-decisions)
- [Migration and recovery](#migration-and-recovery)

## Reading a production order

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Production Core** | The original book, production report, individual work order, inventory and engineering drawing workflows and their supporting services. | Bare-bones version, minimum viable product |
| **Part Number** | A stable business identifier for a part across workflows and documents. Its database key can differ. | Part ID, database key, SKU |
| **Bill of Materials (BOM)** | A revisioned structure describing the parts and quantities needed to build a parent. The parent part number and revision identify the BOM. | Parts list, recipe, unversioned BOM |
| **Production Classification** | A category describing how a part participates in production, including whether it receives a Work Order and where that Work Order belongs. | Ticket Type, Part Type |
| **Production Book** | A packet of production documents for one or more compatible units. It can be assembled into a physical binder. | Book packet, production packet |
| **Production Orders Report** | A planning report listing the manufactured assemblies and quantities required for a selected production scope. | Work order, production order |
| **Report Table** | Read-only assembly rows for a selected scope. A filter changes which rows appear in a report while preserving their calculated quantities. | Editable quantities, client calculation, generated Report |
| **Document Preparation** | The retained content choices, canonical inputs and source or drawing warnings presented for review before generating a production document. | Generated PDF, print request, live lookup |
| **Verified Original** | The preserved, unaltered generated PDF used for subsequent saving, viewing or printing independently of later calculations or generations. | Preview, temporary download, regenerated copy |
| **Print Submission** | An identified person’s attempt to send a verified original from one device to a specific printer. Physical output needs separate confirmation. | PDF generation, physical printing confirmation, automatic retry |
| **Work Order** | A single-level BOM-based instruction for producing an assembly. It can appear in a production book or be printed individually. | Production Orders Report, production order |
| **Individual Work Order Printing** | The ad-hoc workflow for selecting one or more assemblies and printing their Work Orders outside a Production Book. | One-Off Work Orders |

## Inventory and supply

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Inventory Lookup** | The workflow for finding a part and reviewing its inventory, planning, and production relationships. | Inventory management |
| **Inventory Area** | A named PCMRP storage-area quantity bucket, distinct from a part's bin location and from a manufacturing workstation. | Inventory Location, Warehouse, LOCATE |
| **Inventory Area Policy** | The single approved, versioned classification of which Inventory Areas contribute to Total On Hand and which may satisfy production demand. | Per-report area selection, location override |
| **Inventory Area Classification** | Available stock counts toward total and eligible on hand. Restricted stock counts only toward the total. Excluded and unreviewed areas count toward neither. | Part override, inferred area type |
| **Stores** | The primary Inventory Area for production inventory. | Other inventory areas |
| **Paint** | An example inventory area for parts held during painting. Its configured policy determines whether its stock can cover demand. | Other inventory areas |
| **Total On Hand** | The physical inventory held across the Inventory Areas approved for physical aggregation, whether or not every quantity may satisfy production demand. | Available, Planning Eligible On Hand |
| **Planning Eligible On Hand** | The portion of Total On Hand held in Inventory Areas approved to satisfy production demand. | Total On Hand, Planning Available |
| **Planning Available** | The Planning Eligible On Hand plus applicable supply, less applicable demand and prior allocation adjustments. | Available, Total On Hand, Planning Eligible On Hand |
| **On Order** | The unreceived quantity remaining on active purchase commitments, retained as a visible supply fact independently of Inventory Area classification. | On Hand, planned purchase, available |
| **Open Purchase Supply** | The inventory-unit quantity remaining across issued or released, non-cancelled purchase-order lines, regardless of whether it will arrive in time for a particular demand. | On-Time Purchase Supply, planned purchase |
| **On-Time Purchase Supply** | The portion of Open Purchase Supply scheduled to arrive by a named demand's Need-By Date and not blocked by a hold, missing date, or overdue delivery. | On Order, Open Purchase Supply, available |
| **Planning Allocation** | An assignment of eligible stock or supply to a particular requirement for planning. Physical reservation and movement are separate operations. | Reservation, issue, inventory commitment |
| **Purchase Supply Allocation** | The quantity of a specific purchase line assigned to a requirement. Honor explicit order assignments first, then allocate remaining supply by earliest need-by date. Each unit can serve only one requirement. | On Order, duplicate supply |

## Purchase orders and receiving

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Purchase Order (PO)** | An official commitment to a vendor, identified by PO Number, containing one or more dated lines for specific Part Numbers, quantities, prices, delivery terms, and conditions. | Purchase Request, request for quote, receiver |
| **Need-By Date** | The date a specific demand requires a Part Number to be available for production, determined by the production schedule within customer-commitment constraints. | Customer ship date, Expected Receipt Date, MRP run date |
| **Expected Receipt Date** | The date a purchase line is expected to arrive. Compare this date with the need-by date to judge timeliness. | Need-By Date, customer ship date |
| **Supplier Confirmation** | A supplier's acknowledgment of an issued Purchase Order, with any dates or shipment references the supplier provided. It leaves the issued quantities and requested dates intact. | Purchase Order amendment, Physical Receipt |
| **Split Promise** | A supplier's commitment to deliver the open stock quantity of one issued Purchase Order line in portions on different dates. A later Physical Receipt can reduce the open balance without identifying which portion arrived. | Partial receipt, blanket release, new supply |
| **Supplier Prepayment** | An approved payment against a supplier commitment before delivery. A separate receipt records the goods. | Early receipt, In-Transit receipt, inventory receipt |
| **Physical Receipt** | The recorded physical arrival of goods against a Purchase Order line, creating custody and receiving facts independently of supplier payment timing or later acceptance. | Supplier Prepayment, Receiving Acceptance, invoice approval |
| **Receiving Acceptance** | The decision that physically received goods satisfy applicable inspection or review criteria and may enter their approved Inventory Area classification. | Physical Receipt, delivery, supplier payment |
| **Receiver** | A numbered receiving document recording quantities received or returned, vendor, purchase order, date, cost and destination. Acceptance and payment are separate decisions. | Purchase Order, vendor invoice, Receiving Acceptance |

## Routing and shop floor execution

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Work Order Release** | Authorization for an order to enter shop floor execution. Printing and scanning a traveler are separate actions. | Work Order printing, binder handoff, scheduling |
| **Shop Floor Execution** | The operational workflow in which released Work Orders are assigned, started, paused, completed, and reconciled by production personnel or Work Centers, producing timely labor, quantity, material, and status facts. | Work Order printing, production scheduling, timecard system |
| **Work Center** | A machine, workstation, or production capability to which Work Order Operations may be assigned and through which shop personnel discover authorized work. | Inventory Area, department, employee |
| **Work Order Operation** | A defined production step within a Work Order, assigned to an eligible Work Center or Workflow Participant and carrying its own status, quantities, and time actuals. | Entire Work Order, BOM component, job title |
| **Routing** | The ordered operations, dependencies and eligible work centers for a part revision. A routing can include time standards, instructions and document requirements. | BOM, employee assignment, dispatch list |
| **Routing Snapshot** | The immutable copy of an approved Routing attached to a released Work Order so later Routing revisions do not rewrite active or historical production facts. | Current routing, editable template, BOM snapshot |
| **Routing Deviation** | An audited Work Order-specific change to unfinished Work Order Operations that preserves the original Routing Snapshot and all completed-operation history. | Routing revision, history edit, rework |
| **Observed Time Baseline** | A statistical summary of approved labor sessions for comparable operations. It can inform a proposed change to setup or run standards. | Time standard, latest completion time, payroll hours |
| **Dispatch Queue** | The system-ordered list of eligible released Work Order Operations for a Work Center or Workflow Participant, with the reasons for priority visible and supervisor overrides audited. | Production Schedule, routing, unsorted job list |
| **Default Assignee** | The preferred Workflow Participant initially selected for a Work Order Operation while still permitting an authorized reassignment or Work Center queue assignment. | Exclusive owner, permanent responsibility, employee restriction |
| **Labor Session** | One employee's audited start-to-stop interval on a Work Order Operation, including pauses and an authorized correction history. | Scheduled hours, elapsed Work Order duration, payroll timecard |
| **Production Actual** | A recorded shop-floor fact about completed quantity, scrap, additional quantity, labor time, material use, or status, attributed to the Work Order Operation, employee, and time of entry. | Planned quantity, estimate, reconstructed paperwork date |
| **Production Correction** | An audited reversal or replacement of an incorrect Production Actual that preserves the original fact, reason, requester, approver, and timestamps. | Edit history, delete transaction, Inventory Balance Adjustment |
| **Overproduction** | Completed quantity above the released Work Order quantity, recorded explicitly as a Production Actual and requiring the configured disposition or approval before final Production Receipt. | Quantity correction, hidden yield, automatic order increase |
| **Completion Approval Policy** | A versioned rule that determines which reported Production Actuals may create a Production Receipt automatically, which may be approved in a reviewed batch, and which require individual review. | Universal auto-approval, employee permission, silent posting |
| **Production Scan Code** | A barcode or QR code on a Production Traveler that resolves to one exact released Work Order or Work Order Operation without embedding authority to change it. | Part Number barcode, login credential, direct database key |
| **Production Traveler** | A printed Work Order representation that accompanies shop work and remains integrated with Shop Floor Execution through a Production Scan Code. | Record Authority, disconnected paperwork, Engineering Print |

## Material transactions

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Inventory Balance Adjustment** | A direct correction of stock at a location. Material issues and production receipts have separate effects on work in progress, cost and tracking. | Inventory consumption, production receipt, Stockroom transaction |
| **Inventory Transfer** | One audited transaction that moves a quantity of a Part Number from one Inventory Area to another without changing Total On Hand. | Separate subtraction and addition, Inventory Balance Adjustment, receipt |
| **Material Issue** | An audited movement of components or subassemblies from an Inventory Area into Work In Progress against a specific Work Order, including any authorized non-BOM or shortage issue. | Inventory Balance Adjustment, Planning Allocation, reservation |
| **Production Receipt** | An audited recording of completed assembly quantity against a Work Order that updates Work In Progress, component consumption or backflush, returned material, assembly inventory, and production cost as configured. | Physical Receipt, Convert Parts to Assemblies, Inventory Balance Adjustment |
| **Work In Progress (WIP)** | The quantity and value of material issued to active production that has not yet been completed, returned, scrapped, or otherwise reconciled through an audited production transaction. | Inventory Area, Planning Allocation, unfinished paperwork |
| **Production Scrap** | An audited removal of material or assembly quantity from Work In Progress or an Inventory Area for an approved reason, preserving its Work Order and cost impact where applicable. | Inventory Balance Adjustment, delete, unexplained shrinkage |

## Engineering drawings

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Engineering Drawing Lookup** | The workflow for finding, reviewing, and opening an Engineering Drawing. | Print lookup |
| **Engineering Drawing** | The authoritative digital drawing for a part. | Engineering Print |
| **Engineering Print** | A physical printed copy of an Engineering Drawing. | Engineering Drawing |
| **Drawing Match** | An association between an Engineering Drawing and a part for lookup purposes. | Print Inclusion |
| **Print Inclusion** | The decision that an Engineering Drawing belongs behind a Work Order in a Production Book. | Drawing Match |

## People and organizations

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Workflow Participant** | A person or role evidenced as currently performing or consuming part of a workflow, without implying exclusive or permanent responsibility for it. | Capability Owner, Responsibility Owner |
| **Walkthrough Representative** | A person who describes or demonstrates a workflow. Their participation in discovery does not assign ownership of every task they discuss. | Workflow Owner, Capability Owner |
| **Address Book** | Shared organization and person records, with contacts and addresses used across business workflows. | Contact list, CRM |
| **Party** | The single operational identity for an organization or person that may participate in one or more Party Roles. | Address Book entry, customer record, vendor record, account |
| **Party Number** | The unique, human-facing identifier for a party. Technical keys and identifiers from external systems can differ. | Database key, external accounting ID, legacy Address ID |
| **Party Role** | A capacity such as customer, vendor, employee or carrier, with a lifecycle and controls independent of the party’s other roles. | Separate Party, user permission, job title |
| **Party Alias** | A former, alternate, or commonly used name retained for finding and recognizing one Party without creating another identity. | Duplicate Party, display name, separate customer record |
| **Party Location** | A named physical or postal location associated with a Party that may serve one or more Location Roles. | Inventory Area, transaction address, Contact |
| **Location Role** | A business use assigned to a Party Location, such as Main, Billing, Ship-to, Remit-to, Pickup, or Receiving. | Party Role, Inventory Area, address type |
| **Party Merge** | The audited consolidation of duplicate Parties into one surviving Party while retaining the retired identities as redirects and preserving their history. | Delete Party, overwrite, automatic deduplication |
| **Accounting Party Link** | An audited link between a party role and the corresponding customer or vendor identity in an accounting system. | Name match, address sync, Accounting Posting |
| **Party Role Hold** | An explicit restriction that prevents release or approval of transactions for one Party Role without disabling the Party's other roles. | Inactive Party, warning, universal account lock |
| **Credit Exposure** | The current accounting balance plus applicable uninvoiced and unposted customer commitments considered when evaluating a Customer's credit limit. | Credit limit, sales total, stale accounting balance |
| **Needs Review** | A visible Party state indicating that role-relevant facts remain incomplete without making the Party universally unusable. | Invalid Party, inactive, account hold |
| **Contact** | A person associated with a Party, with one or more communication methods and selectable operational roles. | Party, employee record, single contact field |
| **Contact Role** | A business purpose served by a Contact for a Party, such as Sales, Purchasing, Accounting, Shipping, Receiving, Engineering, or Management. | Party Role, job title, user permission |
| **Part–Vendor Relationship** | The sourcing relationship between one Part Number and one Vendor Party Role, containing vendor-specific identifiers, purchasing units, quantity breaks, lead times, and prices. | Vendor profile, Part master, Purchase Order line |
| **Transactional Party Snapshot** | The immutable customer or vendor identity, address, contact, and applicable commercial facts copied onto a business transaction when that transaction is created or deliberately refreshed. | Live Address Book lookup, current address, shared editable transaction address |

## Sales and shipping

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Quote** | A proposed offer with configuration, price, terms and timing. It becomes an order when accepted. | Sales Order, estimate, invoice |
| **Sales Order (SO)** | The accepted customer order, identified by Sales Order Number, containing customer, commercial terms, and one or more lines for Part Numbers, quantities, prices, and commitments. | Quote, Production Schedule, invoice |
| **Customer Commitment Date** | A date promised to a customer in an accepted quote or order. It constrains the production schedule, which determines when each component is needed. | Need-By Date, Expected Receipt Date, MRP run date |
| **Shipment** | The operational record of goods that left custody, including quantities, dates, packages, carrier and delivery method. | Customer Invoice, Shipment document, Shipout list |
| **Shipment Document** | A shipper, packing list, Bill of Lading, or other document generated for one Shipment according to its delivery method and contents. | Shipment, Customer Invoice, Production Traveler |
| **Shipout Item** | A loose item accompanying the finished assembly and listed in its production book. | Shipment line, BOM component, packing list |
| **Shipment Evidence** | The retained carrier, tracking, dispatch, delivery, attachment, and responsible-participant facts that substantiate a Shipment's physical movement and outcome. | Customer Invoice, verbal confirmation, unlinked tracking number |
| **Shipping Staging** | A Restricted Inventory Area holding packed finished goods awaiting Customer Invoice creation and physical dispatch. | Available inventory, Shipment, Work In Progress |
| **Shipment Package** | One physical box, pallet, crate, or other handling unit within a Shipment, with its own contents, weight, dimensions, labels, and tracking identity where applicable. | Shipment, Shipout Item, package type |
| **Dispatch** | The recorded departure of a shipment by carrier, customer pickup or company delivery. | Customer Invoice, Shipment creation, Work Order Release |
| **Customer Freight Charge** | The amount billed to the customer for freight on a Customer Invoice. | Carrier Freight Cost, freight estimate |
| **Carrier Freight Cost** | The actual amount owed to the carrier for transporting a shipment. | Customer Freight Charge, quoted freight |

## Invoicing and accounting

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Customer Invoice** | A request for payment for billable quantities and charges. Shipping, payment and accounting posting are separate events. | Sales Order, shipper, receipt, payment |
| **Accounting Posting** | The financial recognition of a transaction in the accounting system. Its source can be an invoice or an inventory transaction. | Customer Invoice, payment, export record |
| **Ready to Invoice** | The operational state of a completed quantity that is eligible for inclusion on a Customer Invoice but has not yet been invoiced. | Production complete, shipped, invoice draft |
| **Accounting Publication** | An attributable, repeatable transfer of an approved document or correction to the accounting system. Replaying the same transfer must avoid a duplicate posting. | Accounting Export, sync, manual re-entry |
| **Accounting Blocked** | An approved document awaits resolution of a mapping, validation, connectivity or accounting error before posting. | Operational rejection, payment hold, failed document |
| **Accounting Mapping** | An effective-dated link between an operational classification or identifier and the corresponding accounting identity. | Name match, hard-coded account, Accounting Party Link |
| **Accounting Reconciliation** | A comparison confirming that a published document and its accounting transaction still exist and agree on key facts. | Accounting Publication, balance refresh, silent synchronization |
| **Invoice Delivery Record** | Immutable evidence of the exact Customer Invoice version delivered, including its recipient, method, time, result, and responsible Workflow Participant. | Invoice print count, email draft, scan attachment |
| **Invoice Approval Policy** | A versioned rule that determines which Customer Invoices may be approved automatically, approved in a reviewed batch, or require individual review. | Accounting permission, universal auto-approval, payment approval |
| **Customer Deposit** | Money received from a customer before it is applied to a final Customer Invoice, recorded as a liability until earned or refunded. | Supplier Prepayment, sales line, early invoice |
| **Credit Memo** | An official reduction of a customer's invoiced balance that references the affected Customer Invoice or independent reason without erasing the original billing history. | Invoice edit, refund payment, Sales Return |

## Authority and operating decisions

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Record Authority** | The single system permitted to create or change the official business facts for a defined record and transaction during a given migration stage. | System of record, source of truth |
| **Decision Authority** | The system or rule whose calculated outcome governs a named workflow without thereby owning the source business records. | Record Authority, source of truth |
| **Replica** | A snapshot or cache copied from a Record Authority that cannot independently originate corrections to the copied facts. | Authoritative copy, source of truth |
| **PCMRP Write-Back** | A named, audited business operation initiated by PCMRP Companion that changes a PCMRP record while PCMRP remains that record's Record Authority. | Sync, direct edit |
| **Business Policy** | A named, versioned rule governing a business workflow, with explicit scope, effective timing, validation, and change history. | Configuration option, hidden switch, user preference |
| **Maintenance Operation** | A separately authorized administrative action that can materially repair, migrate, reset, rebuild, or transform operational data and therefore requires safeguards and recovery evidence. | Setting, routine edit, destructive utility |
| **Capability Readiness** | The evidence-backed state in which one replacement capability is complete enough for integration and shadow validation without transferring production Record Authority from PCMRP. | Capability Cutover, partial cutover |
| **Shadow Mode** | A production-observation stage in which Companion exercises and compares ready capabilities while PCMRP remains Record Authority and uncontrolled duplicate transaction entry is prohibited. | Partial cutover, dual authority, production trial |
| **Business Acceptance** | Recorded confirmation by representative Workflow Participants and authorized decision-makers that a capability supports its required real-world outcomes and exceptions. | Developer approval, test completion, individual ownership |
| **Operational Hold** | A visible controlled state that prevents new Companion writes during a critical incident while preserving safe access to information and an approved downtime process. | Application crash, Suite rollback, data repair |

## Migration and recovery

| Term | Meaning | Related concepts to distinguish |
| --- | --- | --- |
| **Hypercare** | A defined period of extra monitoring, support and reconciliation after the transfer of record authority. | Permanent support model, Shadow Mode, observation-only testing |
| **Known-Good Release** | A previously installed version with evidence of its compatibility, health and recovery behavior, retained for rollback. | Latest build, development package, untested installer |
| **Binary Rollback** | The replacement of a defective Companion application release with a compatible Known-Good Release without transferring Record Authority away from Companion. | Suite Authority Rollback, database restore, reinstall |
| **Suite Authority Rollback** | The controlled return of production Record Authority from Companion to PCMRP after Companion writes stop and every Companion-era transaction is reconciled or deliberately transferred. | Binary Rollback, Legacy Archive access, automatic failover |
| **Suite Cutover** | The single production transition when PCMRP Companion becomes Record Authority for every required capability after all Capability Readiness and rollout gates have passed. | Field cutover, table cutover, partial cutover |
| **Active Data** | Migrated, normalized records that may still change, receive activity, create effects, satisfy demand or supply, require decisions, or otherwise participate in future Companion operations. | Historical Data, Raw Archive, open record |
| **Historical Data** | Indexed, searchable closed business records retained for operational reference without permitting their workflows to resume. | Active Data, Raw Archive, editable transaction |
| **Raw Archive** | The preserved final source data and documents retained as original migration evidence independently of their transformation into Active Data or Historical Data. | Historical Data, backup, Replica |
| **Legacy Crosswalk** | The permanent association between a Companion record's technical identity and its source-system keys, business identifiers, external identifiers, and merge or redirect history. | Database key, temporary import mapping, Party Alias |
| **Migration Exception** | A preserved source record or relationship that cannot be transformed as expected and therefore requires an explicit repair, merge, exclusion, or accepted-carry-forward decision. | Silent cleanup, import warning, deleted record |
| **Migration Manifest** | The complete, versioned inventory of migration sources, transformations, exclusions, counts, hashes, crosswalks, documents, exceptions, and reconciliation results associated with one rehearsal or Suite Cutover. | Import log, checklist, database backup |
| **Migration Rehearsal** | A production-sized execution of the intended Suite Cutover extraction, transformation, activation, reconciliation, and recovery runbook using isolated non-production systems. | Unit test, partial import, live production migration |
| **PCMRP Test Copy** | An isolated, resettable copy of PCMRP data and application behavior used for development, migration rehearsal, write-back testing, and destructive-path validation without affecting the running PCMRP system. | Running PCMRP, Raw Archive, repository fixture |
| **Legacy Archive** | The accessible post-cutover PCMRP application, final dataset, and supporting evidence retained under a policy that prohibits treating later legacy edits as authoritative business data. | PCMRP Test Copy, rollback system, Companion Replica |
