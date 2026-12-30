using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Companion.BomWriter;

namespace Companion.Purchasing
{
    // Compile the production receiver and validation code with an in-memory
    // store. Provider locking, rollback and restart recovery are exercised by
    // qualify.py separately on a detached copy.
    sealed class ReceiptEvidence
    {
        public string Receiver, Debit, Transfer;
        public decimal AdditionalFreight;
        public string InspectionPart, InspectionHash;
        public readonly Dictionary<string,string> Custody = new Dictionary<string,string>();
        public readonly Dictionary<string,decimal> Held = new Dictionary<string,decimal>();
    }

    sealed class NativeStore
    {
        public readonly Row Stock = new Row();
        public readonly Row Purchase = new Row();
        public readonly List<Row> Documents = new List<Row>();
        public readonly List<Row> OtherOrders = new List<Row>();
        public readonly List<Row> Moves = new List<Row>();
        public readonly List<Row> DeletedOrders = new List<Row>();
        public readonly List<Row> DeletedReceipts = new List<Row>();
        public readonly List<Row> DeletedTransfers = new List<Row>();
        bool includingDeleted;
        public T IncludingDeleted<T>(Func<T> read)
        {
            includingDeleted = true;
            try { return read(); }
            finally { includingDeleted = false; }
        }

        List<Row> Visible(List<Row> active, List<Row> deleted)
        {
            return includingDeleted ? active.Concat(deleted).ToList() : active;
        }

        public List<Row> PartReceipts(string part)
        {
            return Documents.Concat(OtherOrders).Where(row=>row.Text("PARTNO") == part)
                .OrderBy(row=>row.Text("RECEIVENO")).Select(row=>{
                    var projection = new Row();
                    foreach (var key in "RECEIVENO PONO ITEMNO DATERECD QTYREC INTOAREA COST LASTCHANGE".Split(' '))
                        projection.Add(key,row[key]);
                    return projection;
                }).ToList();
        }

        public List<Row> HoldMovements(string part) { return Moves; }
        public List<Row> Transfers(string number) { return Visible(Moves,DeletedTransfers); }
        public List<Row> Orders(string po) { return Visible(new List<Row> { Purchase },DeletedOrders); }
        public List<Row> Receipts(string po) { return Visible(Documents,DeletedReceipts); }
        public Row Part(string part) { return Stock; }

        public void UpdatePart(string part, Row updates)
        {
            foreach (var pair in updates) Stock[pair.Key]=pair.Value;
        }

        public void Order(string po, string item, Row updates, bool insert)
        {
            foreach (var pair in updates) Purchase[pair.Key]=pair.Value;
        }

        public string Next(bool receiver) { return (Documents.Count+OtherOrders.Count+10).ToString("D6",Rules.Inv); }

        public string Transfer(Row values)
        {
            Moves.Add(values);
            return "A00001";
        }

        public void Receipt(string po, string item, string id, Row updates, bool insert)
        {
            if (insert) {
                updates.Add("RECEIVENO",id);
                updates.Add("PONO",po);
                updates.Add("ITEMNO",item);
                foreach (var key in "POSTED COMPLETE QBBILLID CHECKNO DATEPAID VENDORINV FRTBILLNO PAYNOW".Split(' '))
                    if(!updates.ContainsKey(key)) updates.Add(key,"");
                foreach (var key in "BATCHNO BATCHNO2 DISCOUNT TAXR FREIGHT".Split(' '))
                    if(!updates.ContainsKey(key)) updates.Add(key,0m);
                if(!updates.ContainsKey("HOLD")) updates.Add("HOLD",false);
                Documents.Add(updates);
                return;
            }
            var existing = Documents.Single(x=>x.Text("RECEIVENO")==id);
            foreach (var pair in updates) existing[pair.Key]=pair.Value;
        }
    }

    sealed partial class Posting
    {
        readonly NativeStore store = new NativeStore();
        readonly ReceiptEvidence proof = new ReceiptEvidence();
        string latestInspection = null;
        readonly Intent intent = new Intent();
        readonly Dictionary<string,Row> masters = new Dictionary<string,Row>();
        readonly Dictionary<string,Row> orders = new Dictionary<string,Row>();
        readonly Dictionary<string,string> newItems = new Dictionary<string,string>();
        const string Operator = "Fixture";
        string Po = "000003";
        static int checks;

        static decimal Remaining(Row row)
        {
            return row.Text("COMPLETE") == "Y" ? 0m : row.Value("ONORDER")-row.Value("QTYREC");
        }

        Posting(decimal ratio = 10m, decimal price = 25m)
        {
            intent.operation = "receive_po";
            intent.receipt = new Receipt {
                line_id="line", received_date="2025-12-08", stock_quantity=Rules.QtyText(ratio),
                packing_slip="A", area="Stores"
            };
            intent.lines = new [] { new Line {
                line_id="line", part_number="PART", stock_unit="EA", purchase_unit="PK",
                description="Test", price=Rules.CostText(price), purchase_quantity="3",
                units_per_purchase=Rules.QtyText(ratio), stock_quantity=Rules.QtyText(3*ratio)
            } };
            masters["PART"]=store.Stock;
            orders["1"]=store.Purchase;
            newItems["line"]="1";
            var part = store.Stock;
            part.Add("PORATIO",ratio);
            part.Add("ONHAND",10m);
            part.Add("ONORDER",3*ratio);
            part.Add("COST",1m);
            part.Add("LASTPHYDAT","12/01/2025");
            part.Add("PARTNO","PART");
            for (int i=2; i<=20; i++) part.Add("AREA"+i+"QTY",0m);
            foreach (var key in "REVLEVEL DIVISION PRODCODE CATINDEX".Split(' ')) part.Add(key,"");
            var order = store.Purchase;
            order.Add("PARTNO","PART");
            order.Add("UNIT","PK");
            order.Add("COST",price);
            order.Add("ONORDER",3m);
            order.Add("QTYREC",0m);
            order.Add("REJQTY",0m);
            order.Add("COMPLETE","N");
            order.Add("PODATE","12/01/2025");
            order.Add("DLRYDATE","12/08/2025");
            order.Add("ORDATEREQ",new DateTime(2025,12,8));
            order.Add("TIME_REQ","");
            order.Add("TERMS","NET 30");
            foreach (var key in "FREIGHT DISCOUNT TAXR".Split(' ')) order.Add(key,0m);
            order.Add("TAXFREIGHT",false);
            order.Add("TAXDISCNT",false);
            order.Add("CONTRACT","");
            order.Add("NCNR",false);
            foreach (var key in ("MANUFACTER DESCRIPT MODELNO PRODCODE CATINDEX VENDOR1 ACCOUNTNO " +
                                 "DACCT1 DIVISION LOCATE REVLEVEL ADDRTYPE VENDORPH FAXNO VENDORCON E_MAIL SHIPVIA REQTOR").Split(' '))
                order.Add(key,"");
        }

        static void Check(bool ok, string description)
        {
            if (!ok) throw new Exception(description);
            checks++;
        }

        static void Conflict(Action action, string expected)
        {
            try {
                action();
                throw new Exception("Did not reject " + expected);
            } catch (Guard e) {
                Check(e.Message==expected,"Expected "+expected+", got "+e.Message);
            }
        }

        static Posting PendingCorrection()
        {
            var s = new Posting();
            s.Receive();
            var r = s.intent.receipt;
            r.packing_slip="B";
            r.area="Hold";
            r.stock_quantity="20";
            s.Receive();
            r.receiver_number=s.proof.Receiver;
            s.intent.operation="correct_receipt";
            r.stock_quantity="5";
            return s;
        }

        static void RejectCorrection(Action<Posting> change, string why)
        {
            var s = PendingCorrection();
            change(s);
            Conflict(s.Receive,why);
        }

        static void CheckPackedReceipt()
        {
            // Start with ten at $1 each, receive three packs of ten at $25.
            var s = PendingCorrection();
            var r = s.intent.receipt;
            var stock = s.store.Stock;
            var po = s.store.Purchase;
            var docs = s.store.Documents;
            Check(stock.Value("ONHAND")==20m && stock.Value("AREA7QTY")==20m && stock.Value("ONORDER")==0m,
                  "Initial balances");
            Check(stock.Value("COST")==2.125m,"Initial average");
            Check(docs[1].Text("PAYDATE")=="01/07/2026","NET 30");
            Check(po.Text("COMPLETE")=="Y","All three packs received");
            s.Receive();
            Check(stock.Value("COST")==2.071429m,"Corrected average");
            Check(po.Value("QTYREC")==2.5m && po.Text("COMPLETE")=="N","Corrected packs reopen line");
            Check(docs[1].Value("BACKORDER")==0.5m && docs[1].Text("STREXTCOST")=="37.50","Retained amount");
            Check(stock.Value("AREA7QTY")==15m && stock.Value("ONORDER")==5m,"Corrected hold");
            r.stock_quantity="4";
            r.area="Stores";
            s.intent.operation="accept_receipt";
            s.Receive();
            Check(stock.Value("ONHAND")==24m && stock.Value("AREA7QTY")==11m,"Released units");
            Check(s.store.Moves.Single().Value("RETURNQTY")==4m && s.store.Moves[0].Text("ACTION")=="RECFB",
                  "Traceable stock transfer");
            r.stock_quantity="11";
            r.area="Return";
            s.intent.operation="reject_receipt";
            s.Receive();
            Check(po.Value("REJQTY")==1.1m && po.Value("QTYREC")==2.5m && stock.Value("ONORDER")==5m,
                  "Debit keeps the gross receipt and outstanding balance");
            Check(docs[2].Value("QTYREC")==-1.1m && docs[2].Text("STREXTCOST")=="-27.50" &&
                  docs[2].Value("COST")==25m && s.proof.Debit != s.proof.Receiver,"Separate negative receiver");
            Check(stock.Value("AREA7QTY")==0m && stock.Value("COST")==1.875001m,"Final average");
            Check(s.proof.Custody.Count==0,"Released custody");
        }

        static void CheckIndivisiblePack()
        {
            var s = new Posting(3m,6m);
            var r = s.intent.receipt;
            r.area="Hold";
            s.Receive();
            r.receiver_number=s.proof.Receiver;
            r.stock_quantity="1";
            r.area="Stores";
            s.intent.operation="accept_receipt";
            s.Receive();
            Check(s.store.Stock.Value("AREA7QTY")==2m && s.store.Stock.Value("ONHAND")==11m &&
                  s.store.Purchase.Value("QTYREC")==1m,"Release one piece with no change to pack count");
            r.area="Return";
            s.intent.operation="reject_receipt";
            Conflict(s.Receive,"fractional_purchase_unit");
        }

        // A journal sequence is global. Revisions and held quantities belong to each PO.
        static void SaveInspection(string folder, Posting posting, long revision, string operation)
        {
            var record = new Proof {
                Target="example", OrderId=posting.Po, Po=posting.Po, Revision=revision,
                Operation=operation, InspectionPart=posting.proof.InspectionPart,
                InspectionHash=posting.proof.InspectionHash,
                PartHashes=new Dictionary<string,string>{{"PART", posting.store.Stock.Fingerprint()}}
            };
            var journal = new Journal(folder);
            journal.Prepare(record);
            journal.Confirm(record);
        }

        static void CheckSharedInspection()
        {
            // Use a long local path, even on machines whose TEMP has an 8.3 alias.
            var parent = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var folder = FileGuards.SafePath(Path.Combine(parent, "Temp", "ReceiptChecks-"+Guid.NewGuid().ToString("N")));
            var operations = new[]{Guid.NewGuid().ToString("D"), Guid.NewGuid().ToString("D")};
            Directory.CreateDirectory(folder);
            try {
                var earlier = new Posting();
                earlier.store.Stock["ONORDER"]=60m;
                earlier.intent.receipt.area="Hold";
                earlier.Receive();
                SaveInspection(folder,earlier,9,operations[0]);

                var later = new Posting { Po="000004" };
                later.store.UpdatePart("PART",earlier.store.Stock);
                later.store.OtherOrders.Add(earlier.store.Documents.Single());
                later.latestInspection=new Journal(folder).LatestInspection("example","PART");
                later.intent.receipt.area="Hold";
                later.Receive();
                SaveInspection(folder,later,2,operations[1]);

                earlier.store.UpdatePart("PART",later.store.Stock);
                earlier.store.OtherOrders.Add(later.store.Documents.Single());
                earlier.intent.operation="accept_receipt";
                earlier.intent.receipt.receiver_number=earlier.proof.Receiver;
                earlier.intent.receipt.area="Stores";
                // The original PO alone cannot explain the intervening delivery.
                Conflict(earlier.Receive,"hold_activity_changed");
                var reopened=new Journal(folder);
                earlier.latestInspection=reopened.LatestInspection("example","PART");
                Check(earlier.latestInspection==later.proof.InspectionHash &&
                      reopened.LatestInspection("example","OTHER")==null,"Use the last receipt for the same part");
                earlier.intent.receipt.stock_quantity="11";
                Conflict(earlier.Receive,"not_in_inspection");
                earlier.intent.receipt.stock_quantity="10";
                // An unexplained movement blocks release even when the total still matches.
                earlier.store.Moves.Add(new Row{{"ACTION","RECFB"}});
                Conflict(earlier.Receive,"hold_activity_changed");
                earlier.store.Moves.Clear();
                Check(earlier.store.Stock.Value("AREA7QTY")==20m && earlier.store.Stock.Value("ONHAND")==10m &&
                      earlier.proof.Held[earlier.proof.Receiver]==10m,"Refusals preserve all inspection stock");
                earlier.Receive();
                var transfer=earlier.store.Moves.Single();
                Check(transfer.Text("RELDOCNO")==earlier.Po && transfer.Text("RECEIVENO")==earlier.proof.Receiver &&
                      earlier.proof.Receiver!=later.proof.Receiver && earlier.proof.Held[earlier.proof.Receiver]==0m &&
                      earlier.store.Stock.Value("AREA7QTY")==10m && earlier.store.Stock.Value("ONHAND")==20m &&
                      earlier.store.Stock.Value("ONORDER")==40m,"Release only the first order's ten pieces");
            } finally {
                var journal=new Journal(folder);
                foreach (var id in operations) {
                    File.Delete(journal.PathFor(id,true));
                    File.Delete(journal.PathFor(id,false));
                }
                Directory.Delete(folder);
            }
        }

        static void CheckHoldConflicts()
        {
            foreach (var area in new[]{"Stores", "Hold"}) {
                foreach (var cutoff in new[]{"12/08/2025","12/09/2025"}) {
                    var counted = new Posting();
                    counted.intent.receipt.area=area;
                    counted.store.Stock["LASTPHYDAT"]=cutoff;
                    Conflict(counted.Receive,"physical_inventory_cutoff");
                    Check(counted.store.Documents.Count==0 && counted.store.Stock.Value("ONORDER")==30m,
                          "A counted delivery cannot change stock, commitments or history");
                }
            }
            RejectCorrection(s=>s.intent.receipt.stock_quantity="20","correction_requires_reconciliation");
            RejectCorrection(s=>s.store.Stock["LASTPHYDAT"]="12/08/2025","hold_activity_changed");
            RejectCorrection(s=>s.store.Moves.Add(new Row{{"ACTION","RECFB"}}),"hold_activity_changed");
            RejectCorrection(s=>s.proof.Custody.Clear(),"unknown_hold_custody");
            RejectCorrection(s=>s.store.Stock["COST"]=2.25m,"later_cost_change");
            foreach (var where in new []{"STORES","QC HOLD"}) {
                RejectCorrection(s=>{
                    var other = new Row();
                    foreach (var pair in s.store.Documents[1]) other.Add(pair.Key,pair.Value);
                    other["INTOAREA"]=where;
                    other["PONO"]="000004";
                    other["RECEIVENO"]="000013";
                    s.store.OtherOrders.Add(other);
                },where=="STORES" ? "later_part_receipt" : "hold_activity_changed");
            }
            foreach (var key in "BATCHNO BATCHNO2 AMOUNTPD".Split(' '))
                RejectCorrection(s=>s.store.Documents[1][key]=1m,"receipt_accounting_activity");
            foreach (var key in "VENDORINV DATEPAID CHECKNO QBBILLID PAYNOW COMPLETE POSTED".Split(' '))
                RejectCorrection(s=>s.store.Documents[1][key]="Y","receipt_accounting_activity");

            var attempted = new Posting();
            attempted.intent.receipt.area="Hold";
            attempted.store.Stock["LASTPHYDAT"]="12/08/2025";
            Conflict(attempted.Receive,"physical_inventory_cutoff");
            attempted.store.Stock["LASTPHYDAT"]="";
            Conflict(attempted.Receive,"physical_inventory_cutoff");
            attempted.intent.receipt.packing_slip="A ";
            Conflict(attempted.Receive,"invalid_packing_slip");
        }

        static void CheckTimingAndTerms()
        {
            var uncounted = new Posting();
            uncounted.store.Stock["LASTPHYDAT"]="";
            uncounted.Receive();
            Check(uncounted.store.Stock.Value("ONHAND")==20m,"First Stores delivery before any count");
            var s = new Posting();
            var due = new DateTime(2025,12,8);
            Check(OnTime(s.store.Purchase,due,due.AddDays(-99))=="Y","Early limit");
            Check(OnTime(s.store.Purchase,due,due.AddDays(-100))=="N","Too early");
            Check(PayDate("Net15",due)=="12/23/2025","Compact NET");
            Check(PayDate("",due)=="","No terms");
            Conflict(()=>PayDate("2/10 NET 30",due),"unsupported_payment_terms");
            Conflict(()=>OnTime(s.store.Purchase,due.AddDays(-1),due),"unsupported_delivery_basis");

            s.intent.receipt.received_date="2025-12-09";
            s.Receive();
            s.intent.receipt.received_date="2025-12-08";
            s.intent.receipt.packing_slip="B";
            s.Receive();
            Check(s.store.Purchase.Text("ONTIME")=="N","Preserve a late partial");
        }

        static void CheckReceiptFields()
        {
            var s=new Posting(1m,1.012m);
            var po=s.store.Purchase;
            po["ADDRTYPE"]="VEN";
            po["CONTRACT"]="REF-123";
            po["NCNR"]=true;
            foreach (var field in "VENDORPH FAXNO VENDORCON E_MAIL REQTOR SHIPVIA".Split(' ')) po[field]="test "+field;
            s.Receive();
            var doc=s.store.Documents.Single();
            Check(doc.ContainsKey("CONTRACT") && doc.Text("CONTRACT")=="REF-123",
                  "Carry the issued PO reference onto the receiver");
            Check(doc.ContainsKey("NCNR") && doc.Yes("NCNR"),"Carry a non-cancellable line flag");
            Check(doc.ContainsKey("AMOUNTPD") && doc.Value("AMOUNTPD")==0m,"New receiver starts unpaid");
            foreach (var field in "VENDORPH VENDORCON E_MAIL REQTOR".Split(' '))
                Check(doc.Text(field)==po.Text(field),"Carry "+field+" from the issued PO");
            Check(doc.Text("VENDORFAX")=="test FAXNO" && doc.Text("SHIPEDVIA")=="test SHIPVIA","Shipping and fax");
            Check(doc.Text("STRCOST")=="1.012000" && doc.Text("STREXTCOST")=="1.01","Keep fractional unit prices");
            Check(doc.Text("DATEPAID")=="  /  /" && doc.Text("RECEIVEBY").StartsWith("Fixture, "),
                  "Blank date mask and receiving operator");
            Check(!doc.ContainsKey("ADDRTYPE") && doc.Value("STDCOST")==0m,"Do not copy PO-only fields");
            RequireUnbilled(doc);
            doc["DATEPAID"]="";
            RequireUnbilled(doc);
            doc["DATEPAID"]="  /01/    ";
            Conflict(()=>RequireUnbilled(doc),"receipt_accounting_activity");
            var wide=new Posting();
            wide.store.Purchase["SHIPVIA"]=new string('W',41);
            Conflict(wide.Receive,"unsupported_text");
            Check(wide.store.Documents.Count==0,"Never silently shorten the shipping method");
        }

        static void CheckNativePartial()
        {
            // One package of two. The stock basis is the discounted price per
            // piece, while Last PO Cost was set at the gross rate on issue.
            var s=new Posting(2m,5m);
            var po=s.store.Purchase;
            var part=s.store.Stock;
            po["CONTRACT"]="TEST-RELEASE-1";
            po["DISCOUNT"]=10m;
            po["TAXR"]=8.25m;
            po["FREIGHT"]=8m;
            part["ONHAND"]=45m;
            part["COST"]=3.481776m;
            part["AVAIL"]=33m;
            part["LASTPOCOST"]=2.50m;
            s.intent.receipt.stock_quantity="2";
            s.Receive();
            var first=s.store.Documents.Single();
            Check(first.Value("ORGAREAQTY")==45m && first.Value("ORGAVECOST")==3.481776m,"Opening Stores basis");
            Check(first.Value("QTYREC")==1m && first.Value("BACKORDER")==2m,"Two packs remain");
            Check(first.Text("CONTRACT")=="TEST-RELEASE-1" && !first.Yes("NCNR"),"PO fields on partial receipt");
            Check(part.Value("ONHAND")==47m && part.Value("ONORDER")==4m,"Two pieces moved into Stores");
            Check(part.Value("COST")==3.429360m && part.Value("LASTPOCOST")==2.50m,"Discounted average");
            Check(part.Value("AVAIL")==33m,"Receipt replaces an existing commitment");

            s.intent.receipt.packing_slip="B";
            s.intent.receipt.stock_quantity="4";
            s.Receive();
            var last=s.store.Documents.Last();
            Check(last.Text("RECEIVENO")!=first.Text("RECEIVENO") && last.Value("QTYREC")==2m,
                  "Balance delivery is a separate two-package receipt");
            Check(last.Value("ORGAREAQTY")==47m && last.Value("ORGAVECOST")==3.429360m,
                  "Final delivery starts at the first receipt's rounded basis");
            Check(last.Value("BACKORDER")==0m && po.Value("QTYREC")==3m && po.Text("COMPLETE")=="Y",
                  "Balance closes exactly three packs");
            Check(part.Value("ONHAND")==51m && part.Value("ONORDER")==0m && part.Value("AVAIL")==33m,
                  "All six pieces in Stores with no duplicate supply");
            Check(part.Value("COST")==3.336861m && part.Value("LASTPOCOST")==2.50m,"Closing average");
            Check(last.Value("FREIGHT")==0m && first.Value("FREIGHT")==8m,
                  "A prefilled freight default cannot authorize a second charge");
            Check(last.Text("CONTRACT")==po.Text("CONTRACT") && last.Text("PACKLIST")=="B",
                  "Preserve the order reference and distinguish this delivery");
        }

        static void CheckAllocatedFreight()
        {
            var s = new Posting();
            s.store.Purchase["FREIGHT"]=8m;
            s.intent.freight="8.00";
            var request=OrderRequest("{}");
            request.intent=s.intent;
            request.intent.operation_id=request.operation_id;
            request.intent.order_id="1";
            request.intent.revision="2";
            var json=Model.Json.Serialize(request);
            var amended=Model.Json.Deserialize<Request>(json.Replace("\"operation\":\"receive_po\"",
                "\"operation\":\"receive_po\",\"freight_allocation\":{\"assigned\":\"0.00\",\"charge\":\"8.00\"}"));
            var retained=Proof.Create(request,null);
            Conflict(()=>retained.Check(amended,true),"operation_mismatch");
            s.Receive();
            var proof=Proof.Create(amended,null);
            proof.Po=s.Po;
            proof.Receiver=s.proof.Receiver;
            proof.Record(s.store,new string[0]);
            Check(Model.Json.Serialize(proof.Result()).Contains("\"freight_charged\":\"8.00\""),
                  "Return verified receiver freight for this operation");
        }

        static void CheckOtherLineFreight()
        {
            var s = new Posting();
            s.orders.Add("2",new Row {{"FREIGHT",8m}});
            s.intent.freight="8.00";
            s.Receive();
            Check(s.store.Documents.Single().Value("FREIGHT")==8m,
                  "The first delivery receives the whole PO freight even when another item carries it");
            s.intent.receipt.packing_slip="B";
            s.Receive();
            Check(s.store.Documents.Last().Value("FREIGHT")==0m,"Do not allocate freight a second time");
        }

        static void CheckAdditionalFreight()
        {
            var s=new Posting();
            s.store.Purchase["FREIGHT"]=8m;
            s.intent.freight="8.00";
            s.intent.Allocation=new FreightAllocation { assigned="0.00",charge="8.00" };
            s.Receive();
            s.intent.receipt.packing_slip="B";
            Conflict(()=>s.Receive(),"freight_changed");
            var allocation=Model.Json.Deserialize<FreightAllocation>(
                "{\"assigned\":\"8.00\",\"charge\":\"3.50\",\"extra\":\"3.50\"}");
            s.intent.Allocation=allocation;
            Conflict(()=>s.Receive(),"freight_changed");
            s.intent.reason="Special expedited shipment";
            s.Receive();
            Check(s.store.Documents.Last().Value("FREIGHT")==3.50m, "Check explicit shipment fee");
            s.intent.receipt.packing_slip="C";
            s.intent.Allocation=new FreightAllocation { assigned="11.50",charge="0.00" };
            s.Receive();
            Check(s.store.Documents.Sum(r=>r.Value("FREIGHT"))==11.50m, "No third charge");
            Check(s.store.Purchase.Value("FREIGHT")==8m,"Order terms must stay unchanged");
        }

        static void CheckShipmentCharges()
        {
            // Ten pieces at $1, then one $25 pack of ten subject to a 10% discount.
            var s=new Posting();
            var po=s.store.Purchase;
            po["FREIGHT"]=8m;
            po["DISCOUNT"]=10m;
            po["TAXR"]=8.25m;
            s.Receive();
            var first=s.store.Documents.Single();
            Check(first.Value("FREIGHT")==8m && first.Value("DISCOUNT")==10m && first.Value("TAXR")==8.25m,
                "Carry the approved charges on the receipt");
            Check(s.store.Stock.Value("COST")==1.625m,"Trade discount lowers material cost");
            s.intent.receipt.packing_slip="B";
            s.intent.receipt.area="Hold";
            s.Receive();
            Check(s.store.Documents.Last().Value("FREIGHT")==0m, "Freight charged twice");
            var r=s.intent.receipt;
            r.receiver_number=s.proof.Receiver;
            s.intent.operation="reject_receipt";
            r.area="Return";
            s.Receive();
            var debit=s.store.Documents.Last();
            Check(debit.Value("FREIGHT")==0m && debit.Value("DISCOUNT")==10m && debit.Value("TAXR")==8.25m,
                "Do not refund shipment freight on a supplier debit");
            Check(s.store.Stock.Value("COST")==1.625m, "Reversal uses the net material rate");
        }

        static void CheckRollbackEvidence()
        {
            var company = new NativeStore();
            var pending = new Proof {
                Po="123456", PartHashes=new Dictionary<string,string>{{"PART","after"}}
            };
            company.Stock["ONHAND"]=10m;
            company.Purchase["PONO"]=pending.Po;
            pending.Before=pending.Snapshot(company,pending.PartHashes.Keys);
            Check(pending.NoEffect(company),"Exact pre-commit state can clear the pending hold");
            company.DeletedOrders.Add(new Row{{"PONO",pending.Po},{"ITEMNO","0002"}});
            Check(!pending.NoEffect(company),"A reserved order line must not clear a pending hold");
            company.DeletedOrders.Clear();
            company.DeletedReceipts.Add(new Row{{"PONO",pending.Po},{"RECEIVENO","100001"}});
            Check(!pending.NoEffect(company),"A deleted receipt must not count as a rollback");
            Check(company.Receipts(pending.Po).Count==0,"Rollback checks left deleted receipts visible");
            company.DeletedReceipts.Clear();
            pending.Transfer="A00001";
            company.DeletedTransfers.Add(new Row{{"STKTRANO",pending.Transfer}});
            Check(!pending.NoEffect(company),"A reserved stock transfer must not count as a rollback");
            company.DeletedTransfers.Clear();
            company.Stock["ONHAND"]=11m;
            Check(!pending.NoEffect(company),"A part-only change must not count as a rollback");
        }

        static void RunExample(Action example)
        {
            int previous = checks;
            example();
            if (checks <= previous) throw new Exception("Missing assertions for " + example.Method.Name);
            Console.WriteLine("Checked {0} {1}",example.Method.Name,checks-previous);
        }

        static int Main()
        {
            try {
                RunExample(CheckOrderIdentity);
                RunExample(CheckSupplierLink);
                RunExample(CheckNewOrderTerms);
                RunExample(CheckNativeOrderEffects);
                RunExample(CheckRestoredNumbers);
                RunExample(CheckRollbackEvidence);
                RunExample(CheckPackedReceipt);
                RunExample(CheckIndivisiblePack);
                RunExample(CheckHoldConflicts);
            RunExample(CheckSharedInspection);
                RunExample(CheckTimingAndTerms);
                RunExample(CheckReceiptFields);
                RunExample(CheckNativePartial);
                RunExample(CheckShipmentCharges);
                RunExample(CheckOtherLineFreight);
                RunExample(CheckAllocatedFreight);
                RunExample(CheckAdditionalFreight);
                Console.WriteLine("Passed {0} synthetic order and receipt checks.",checks);
                return 0;
            } catch(Exception e) {
                Console.Error.WriteLine(e);
                return 1;
            }
        }
    }
}
