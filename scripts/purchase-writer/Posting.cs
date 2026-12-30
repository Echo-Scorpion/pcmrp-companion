using System;
using System.Collections.Generic;
using System.Linq;
using Companion.BomWriter;

namespace Companion.Purchasing
{
    // This object lives for one locked provider transaction. It never outlives the locks.
    sealed partial class Posting
    {
        readonly NativeStore store;
        readonly Intent intent;
        readonly Proof previous;
        readonly Proof proof;
        readonly Journal journal;
        readonly string latestInspection;
        readonly Dictionary<string,Row> masters = new Dictionary<string,Row>();
        readonly Dictionary<string,Row> orders = new Dictionary<string,Row>();
        readonly Dictionary<string,string> newItems = new Dictionary<string,string>();
        string Po { get { return proof.Po; } }
        string Operator {
            get {
                if (!String.IsNullOrWhiteSpace(intent.actor_name) && intent.actor_name.Length <= 40 &&
                    intent.actor_name.All(c => c >= ' ' && c <= '~')) return intent.actor_name;
                return "Companion " + intent.operation_id.Replace("-", "").Substring(0,20);
            }
        }

        public Posting(NativeStore store, Request request, Proof previous, Journal journal)
        {
            this.store = store;
            this.intent = request.intent;
            this.previous = previous;
            this.journal = journal;
            proof = Proof.Create(request, previous);
            if(intent.receipt!=null) {
                var line=intent.lines.Single(item=>item.line_id==intent.receipt.line_id);
                latestInspection=journal.LatestInspection(request.target_id,line.part_number);
            }
        }

        public Proof Execute()
        {
            intent.CheckForPosting();
            var vendor = store.Vendor(intent.supplier_id);
            Rules.Require(vendor.Text("NAME") == intent.supplier_name && vendor.Text("ID") == intent.supplier_id,
                          "supplier_identity_changed");
            if (previous == null) {
                proof.Po = store.Next(false);
                Rules.Require(store.Orders(Po).Count == 0 && store.Receipts(Po).Count == 0, "document_collision");
            } else {
                Rules.Require(previous.Po == Po && previous.Supplier == intent.supplier_id && !previous.Cancelled,
                              "different_order");
                Rules.Require(previous.DocumentsMatch(store), "pcmrp_changed");
                foreach (Row line in store.Orders(Po)) {
                    string id = line.Text("ITEMNO");
                    Rules.Require(!orders.ContainsKey(id), "duplicate_item");
                    orders.Add(id,line);
                }
                // The native PO stores its purchase unit but no historical conversion. A changed
                // Part Master ratio must not revalue old open quantities, even on a removed line.
                foreach (var entry in previous.Items) {
                    string basis;
                    Row order;
                    if (previous.Units == null || !previous.Units.TryGetValue(entry.Key,out basis)
                        || !orders.TryGetValue(entry.Value,out order)
                        || Proof.UnitBasis(store.Part(order.Text("PARTNO"))) != basis)
                        throw new Guard("previous_unit_changed","conflict");
                }
            }
            store.CheckOrderHistory();
            int last = orders.Count == 0 ? 0 : orders.Keys.Select(s => Int32.Parse(s, Rules.Inv)).Max();
            foreach (Line line in intent.lines) {
                if (intent.RequiresOffer)
                    store.CheckOffer(line,intent.supplier_id);
                var master = store.Part(line.part_number);
                string unit = OrderEffects.PurchaseUnit(master);
                decimal ratio = master.Value("PORATIO");
                Rules.Require(master.Text("PART_ASSY") == "P" && !master.Yes("SERIALITEM") &&
                              !master.Yes("OBSOLETE") && !master.Yes("BLOCKPO") &&
                              master.Value("RECAREA") <= 1, "unsupported_part");
                Rules.Require(master.Text("UNIT") == line.stock_unit && unit == line.purchase_unit &&
                              ratio == Rules.Money(line.units_per_purchase), "unit_changed");
                Rules.Require(master.Text("DESCRIPT") == line.description.TrimEnd(),"description_changed");
                masters.Add(line.part_number,master);
                string item;
                if (previous != null && previous.Items.TryGetValue(line.line_id,out item)) {
                    Rules.Require(orders.ContainsKey(item) && orders[item].Text("PARTNO") == line.part_number,
                                  "line_identity_changed");
                } else {
                    Rules.Require(intent.receipt == null && intent.operation != "cancel_po" && ++last <= 9999,
                                  "unexpected_new_item");
                    item = last.ToString("D4",Rules.Inv);
                }
                newItems.Add(line.line_id,item);
                proof.Units.Add(line.line_id,Proof.UnitBasis(master));
            }
            if (intent.receipt != null || intent.operation == "cancel_po")
                previous.CheckLines(intent);
            proof.Items = newItems;
            // Capture the same set of masters before and after any mutation, including removed lines.
            var affected = masters.Keys.Concat(orders.Values.Select(o=>o.Text("PARTNO"))).Distinct().ToList();
            journal.CheckBeforeChange(store,proof.Target,affected);
            proof.Before = proof.Snapshot(store,affected);
            if (intent.receipt != null) Receive();
            else if (intent.operation == "cancel_po") Cancel();
            else WriteOrder(vendor);

            proof.Record(store, affected);
            return proof;
        }

        static decimal Remaining(Row line)
        {
            return line.Text("COMPLETE") == "Y" ? 0m : line.Value("ONORDER") - line.Value("QTYREC");
        }

        void AdjustOpen(Row master, decimal delta, decimal? grossPrice)
        {
            store.UpdatePart(master.Text("PARTNO"), OrderEffects.Change(master,delta,grossPrice));
        }

        void Close(Row old, Row master)
        {
            decimal remaining = Remaining(old);
            if (remaining == 0) return;
            Rules.Require(remaining > 0,"over_received");
            var note = old.Text("COMMENT") + "\r\nBalance cancelled in Companion. " + intent.reason;
            store.Order(Po,old.Text("ITEMNO"),new Row {{"COMPLETE","Y"},{"COMMENT",note}},false);
            AdjustOpen(master, -remaining * master.Value("PORATIO"), null);
        }
        void Cancel()
        {
            Rules.Require(!proof.Held.Values.Any(q=>q>0m), "held_receipt");
            Rules.Require(orders.Values.Any(r=>Remaining(r)>0m), "already_closed");
            foreach (var line in intent.lines) Close(orders[newItems[line.line_id]], masters[line.part_number]);
            proof.Cancelled = true;
        }

        void WriteOrder(Row vendor)
        {
            // pc/MRP totals freight across the lines. Keep the original charged
            // line, including after a reorder, and charge a shipment only once.
            decimal freight=Rules.Freight(intent.freight);
            if (previous != null && store.Receipts(Po).Count != 0) {
                Rules.Require(freight == orders.Values.Sum(row=>row.Value("FREIGHT")) &&
                    (freight > 0m || previous.FreightQuoted == (intent.freight != null)), "received_freight");
            }
            var charged=orders.SingleOrDefault(p=>p.Value.Value("FREIGHT")>0m);
            string freightItem=charged.Key ?? newItems[intent.lines[0].line_id];
            if(charged.Key!=null)
                Rules.Require(newItems.ContainsValue(freightItem),"freight_line_removed");
            if (previous != null) {
                foreach (var old in previous.Items.Where(kv=>!newItems.ContainsKey(kv.Key))) {
                    Row row = orders[old.Value];
                    Rules.Require(row.Value("QTYREC") == 0m && !masters.ContainsKey(row.Text("PARTNO")), "cannot_replace_received_line");
                    Row removed = store.Part(row.Text("PARTNO"));
                    Close(row,removed);
                    masters.Add(row.Text("PARTNO"),removed);
                }
            }
            foreach (var line in intent.lines) {
                string item = newItems[line.line_id];
                Row master = masters[line.part_number];
                Row orig;
                bool insert = !orders.TryGetValue(item,out orig);
                decimal price = Rules.Money(line.price);
                decimal discount=Rules.Percent(line.discount_percent,2);
                decimal tax=Rules.Percent(line.tax_percent,4);
                decimal lineFreight=item==freightItem ? freight : 0m;
                Rules.Require((line.discount_percent!=null || vendor.Value("DISCOUNT")==0m)
                              && (line.tax_percent!=null || vendor.Value("TAXR")==0m),"unconfirmed_vendor_charges");
                decimal ratio = Rules.Money(line.units_per_purchase);
                decimal quantity = Rules.Qty(line.purchase_quantity);
                decimal received = insert ? 0 : orig.Value("QTYREC");
                decimal oldOpen = insert ? 0 : Remaining(orig);
                decimal open = quantity - received;
                Rules.Require(open >= 0 && oldOpen >= 0, "below_received");
                if(received > 0) {
                    bool sameRate=orig.Value("COST")==price && orig.Value("DISCOUNT")==discount && orig.Value("TAXR")==tax;
                    Rules.Require(orig.Text("UNIT")==line.purchase_unit && orig.Value("FREIGHT")==lineFreight &&
                                  (sameRate || (open>0 && !proof.Held.Values.Any(q=>q>0m))),"received_cost_change");
                }
                DateTime due = Rules.Day(line.expected_date);
                var values = new Row {
                    // A blank FoxPro numeric cell looks like zero through OLE DB, but
                    // remains ambiguous to a fresh DBF reader. Persist both counters.
                    {"QTYREC",received}, {"REJQTY",insert ? 0m : orig.Value("REJQTY")},
                    {"ONORDER",quantity}, {"COST",price}, {"UNIT",line.purchase_unit},
                    {"FREIGHT",lineFreight}, {"DISCOUNT",discount}, {"TAXR",tax}, {"CONTRACT",intent.related_document??""},
                    {"DLRYDATE",Rules.DateText(due)}, {"TERMS",intent.terms}, {"SHIPTO",intent.ship_to},
                    {"COMPLETE", open == 0 ? "Y" : "N"},
                    {"NOTES",intent.notes+(intent.freight==null ? "\r\nFreight has not been quoted." : "")},
                    {"COMMENT", OrderEffects.OrderMarker(intent.order_id) + intent.revision +
                     (intent.reference.Length == 0 ? "" : "\r\n" + intent.reference)}
                };
                if (insert) {
                    values.Add("PODATE",Rules.DateText(DateTime.Today));
                    values.Add("ORDATEREQ",due);
                    values.Add("ORSHIPDATE",due);
                    values.Add("SHIPDAYS",0m);
                    values.Add("TIME_REQ","  :  :  ");
                    values.Add("TIMERECVD","  :  :  ");
                    values.Add("CONO","0");
                    foreach(string flag in new[]{"CONFIRMED","MRPLOCK","NCNR","TAXDISCNT","TAXFREIGHT"})
                        values.Add(flag,false);
                    values.Add("PARTNO",line.part_number);
                    values.Add("DESCRIPT",line.description);
                    values.Add("ACCOUNTNO",intent.supplier_id);
                    values.Add("VENDOR1",OrderEffects.VendorAddress(vendor));
                    values.Add("ADDRTYPE","VEN");
                    values.Add("ORDERBY",Operator);
                    values.Add("FOB",vendor.Text("FOB"));
                    values.Add("SHIPVIA",vendor.Text("SHIPVIA"));
                    values.Add("VENDORPH",vendor.Text("PHONE"));
                    values.Add("VENDORCON",vendor.Text("CONTACT"));
                    values.Add("FAXNO",vendor.Text("FAXNO"));
                    values.Add("E_MAIL",vendor.Text("E_MAIL"));
                    values.Add("ALTRATE",1m);
                    foreach(string key in new[]{"PRODCODE","CATINDEX","MANUFACTER","MODELNO","REVLEVEL","LOCATE","DACCT1","DIVISION"})
                        values.Add(key,master.Text(key));
                    values.Add("STDCOST",OrderEffects.Standard(master));
                }
                store.Order(Po,item,values,insert);
                decimal? lastPrice = null;
                if (insert || price != orig.Value("COST")) {
                    Rules.Require(store.LastOrderFor(line.part_number)==Po, "later_purchase_price");
                    lastPrice = price;
                }
                AdjustOpen(master, (open - oldOpen)*ratio, lastPrice);
            }
        }
    }
}
