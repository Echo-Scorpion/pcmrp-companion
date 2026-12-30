using System;
using System.Linq;
using Companion.BomWriter;

namespace Companion.Purchasing
{
    sealed partial class Posting
    {
        static decimal TotalLocations(Row part)
        {
            return part.Value("ONHAND") + Enumerable.Range(2,19).Sum(n => part.Value("AREA" + n + "QTY"));
        }

        static decimal WeightedCost(decimal oldUnits, decimal cost, decimal units, decimal rate)
        {
            decimal total = oldUnits + units;
            Rules.Require(oldUnits >= 0 && total > 0 && cost >= 0m && rate >= 0m,
                          "unsupported_negative_cost_basis");
            decimal next = Rules.Round((oldUnits * cost + units * rate)/total);
            Rules.Require(next >= 0m && next < 100000000m, "invalid_average_cost");
            return next;
        }

        void Receive()
        {
            Receipt r = intent.receipt;
            Line line = intent.lines.Single(l=>l.line_id == r.line_id);
            Row master = masters[line.part_number];
            string item = newItems[line.line_id];
            Row order = orders[item];
            decimal count = Rules.Qty(r.stock_quantity);
            decimal ratio = master.Value("PORATIO");
            // Only receipt documents use purchase units. RECFB releases stock
            // units directly, even for one piece out of a three-piece pack.
            decimal quantity = 0m;
            if (intent.operation != "accept_receipt") {
                quantity = Decimal.Round(count / ratio,3);
                Rules.Require(count == quantity * ratio && quantity > 0m, "fractional_purchase_unit");
            }
            decimal onOrder = master.Value("ONORDER");
            decimal price = order.Value("COST");
            var date = Rules.Day(r.received_date);
            Rules.Require(order.Value("ONORDER") == Rules.Qty(line.purchase_quantity) &&
                          order.Text("UNIT") == line.purchase_unit &&
                          order.Value("COST") == Rules.Money(line.price), "po_basis_changed");
            decimal unitCost=Rules.UnitCost(price,order.Value("DISCOUNT"),ratio);
            Rules.Require(order.Value("FREIGHT")>=0m && order.Value("TAXR")>=0m && order.Value("TAXR")<=100m &&
                          !order.Yes("TAXFREIGHT") && !order.Yes("TAXDISCNT"),"unsupported_tax_basis");
            Rules.Require(r.packing_slip == r.packing_slip.Trim() && !r.packing_slip.Any(Char.IsControl),
                          "invalid_packing_slip");
            Rules.Require(ReceiptDay(order.Text("PODATE")) <= date,"receipt_before_po");
            var existing = store.Receipts(Po);
            var lineReceipts = existing.Where(x=>x.Text("ITEMNO") == item).ToList();
            decimal held = lineReceipts.Where(x=>proof.Held.ContainsKey(x.Text("RECEIVENO")))
                .Sum(x=>proof.Held[x.Text("RECEIVENO")]);
            var history = CheckCustody(line,master,held);
            var ordered = order.Value("ONORDER");
            var received = order.Value("QTYREC");
            decimal before = TotalLocations(master);
            decimal cost = master.Value("COST");
            if (intent.operation == "receive_po") {
                Rules.Require(quantity <= Remaining(order) && count <= onOrder, "excess_receipt");
                Rules.Require(!lineReceipts.Any(x =>
                    String.Equals(x.Text("PACKLIST").Trim(),r.packing_slip,StringComparison.OrdinalIgnoreCase)),
                    "duplicate_packing_slip");
                proof.Receiver = store.Next(true);
                decimal total = quantity + received;
                bool usable = r.area == "Stores";
                // Never apply a receipt dated on or before a recorded physical
                // count. A first delivery to Stores may predate any count.
                // Hold requires a known date for the later release or return.
                if (!usable || master.Text("LASTPHYDAT")!="") RequireAfterCount(master,date);
                var values = Receiver(order, quantity, ordered-total, master, date, usable ? "STORES" : "QC HOLD");
                // pc/MRP carries PO freight on one line. A different item can arrive first.
                values["FREIGHT"]=ShipmentCharge(existing);
                // A late partial delivery stays late even after a timely balance.
                bool priorLate = lineReceipts.Any(x=>x.Value("QTYREC") > 0m && x.Text("ONTIME") == "N");
                store.Receipt(Po,item,proof.Receiver,values,true);
                store.Order(Po,item,new Row {
                    {"QTYREC",total}, {"COMPLETE", total == ordered ? "Y" : "N"},
                    {"DATERECVD", Rules.DateText(date)}, {"TIMERECVD", DateTime.Now.ToString("HH:mm:ss",Rules.Inv)},
                    {"ONTIME",priorLate ? "N" : values["ONTIME"]}
                },false);
                string area = usable ? "ONHAND" : "AREA7QTY";
                store.UpdatePart(line.part_number,new Row {
                    {area,master.Value(area)+count}, {"ONORDER",onOrder-count},
                    {"COST", WeightedCost(before,cost,count,unitCost)}
                });
                if (!usable) {
                    proof.Held.Add(proof.Receiver,count);
                    SaveCustody(line,held+count);
                }
                return;
            }

            // A correction changes the original receiving error. A physical return
            // gets a separate numbered negative Receiver, preserving gross receipts.
            proof.Receiver = r.receiver_number;
            decimal remaining;
            Rules.Require(proof.Held.TryGetValue(proof.Receiver,out remaining) && remaining >= count && held >= count
                          && master.Value("AREA7QTY") >= count, "not_in_inspection");
            var source = lineReceipts.SingleOrDefault(x=>x.Text("RECEIVENO")==r.receiver_number);
            Rules.Require(source != null && source.Text("INTOAREA") == "QC HOLD" &&
                          source.Text("PACKLIST") == r.packing_slip && source.Value("QTYREC") * ratio >= remaining &&
                          source.Text("PARTNO") == line.part_number && source.Text("UNIT") == line.purchase_unit &&
                          source.Value("COST") == price && source.Value("DISCOUNT")==order.Value("DISCOUNT") &&
                          source.Value("TAXR")==order.Value("TAXR"), "invalid_hold");
            var arrival = ReceiptDay(source.Text("DATERECD"));
            Rules.Require(arrival <= date, "before_original_receipt");
            RequireAfterCount(master,arrival);
            RequireUnbilled(source);
            proof.Held[proof.Receiver] = remaining - count;
            var partUpdate = new Row { {"AREA7QTY", master.Value("AREA7QTY")-count} };
            if (intent.operation == "accept_receipt") {
                // Section 11.7.1. RECFB is an area transfer back into Stores, not a second receipt.
                proof.Transfer = store.Transfer(new Row {
                    {"ACTION","RECFB"}, {"INVENTAREA","7  QC HOLD"}, {"RECEIVENO",proof.Receiver},
                    {"DATEISSUE",Rules.DateText(date)}, {"PARTNO",line.part_number}, {"DESCRIPT",line.description},
                    {"UNIT",line.stock_unit}, {"RETURNQTY",count}, {"COST",cost}, {"ENTERBY",Operator},
                    {"LASTCHANGE",DateTime.Today}, {"RELDOCNO",Po}, {"REASON","QC accepted"},
                    {"REVLEVEL",master.Text("REVLEVEL")}, {"DIVISION",master.Text("DIVISION")},
                    {"PRODCODE",master.Text("PRODCODE")}, {"CATINDEX",master.Text("CATINDEX")}
                });
                partUpdate.Add("ONHAND",master.Value("ONHAND")+count);
            } else if (intent.operation == "reject_receipt") {
                Rules.Require(price > 0m && order.Value("REJQTY")+quantity <= received, "invalid_debit");
                proof.Debit = store.Next(true);
                var memo = Receiver(order,-quantity,ordered-received,master,date,"QC HOLD");
                memo["COMMENT"] = "Return against receiver " + proof.Receiver + ". " + intent.reason;
                store.Receipt(Po,item,proof.Debit,memo,true);
                store.Order(Po,item,new Row {{"REJQTY",order.Value("REJQTY")+quantity}},false);
                partUpdate.Add("COST",WeightedCost(before,cost,-count,unitCost));
            } else if (intent.operation == "correct_receipt") {
                // Restrict a correction to a reversible, unposted latest cost event.
                RequireLastReceipt(history,source,arrival);
                Rules.Require(remaining == source.Value("QTYREC") * ratio &&
                              source.Value("ONORDER") == ordered && source.Value("BACKORDER") == ordered-received &&
                              source.Value("ORGAREAQTY") + source.Value("QTYREC") * ratio == before &&
                              source.Value("QTYREC") > quantity && received > quantity,
                              "correction_requires_reconciliation");
                decimal original = source.Value("ORGAVECOST");
                var prior = source.Value("ORGAREAQTY");
                var retained = source.Value("QTYREC")-quantity;
                Rules.Require(WeightedCost(prior,original,source.Value("QTYREC")*ratio,unitCost) == cost,
                              "later_cost_change");
                partUpdate.Add("COST",WeightedCost(prior,original,retained*ratio,unitCost));
                partUpdate.Add("ONORDER",onOrder+count);
                store.Receipt(Po,item,proof.Receiver,new Row {
                    {"QTYREC",retained}, {"BACKORDER",source.Value("BACKORDER")+quantity},
                    {"STRQTY",Rules.QtyText(retained)}, {"STREXTCOST",Extended(retained,price)},
                    {"LASTCHANGE",DateTime.Today}, {"COMMENT","Corrected before posting. " + intent.reason}
                },false);
                store.Order(Po,item,new Row {{"QTYREC",received-quantity},{"COMPLETE","N"}},false);
            } else throw new Guard("unsupported_operation","conflict");
            store.UpdatePart(line.part_number,partUpdate);
            SaveCustody(line,held-count);
        }

        static string Extended(decimal quantity, decimal price)
        {
            return Rules.CostText(Decimal.Round(quantity*price,2,MidpointRounding.AwayFromZero));
        }

        decimal ShipmentCharge(System.Collections.Generic.List<Row> existing)
        {
            decimal approved=orders.Values.Sum(row=>row.Value("FREIGHT"));
            // Inspection releases, quantity corrections and debits never refund a fee.
            decimal assigned=existing.Where(row=>row.Value("QTYREC")>0m).Sum(row=>row.Value("FREIGHT"));
            decimal remaining=approved+proof.AdditionalFreight-assigned;
            Rules.Require(assigned>=0m && remaining>=0m,"freight_changed");
            var allocation=intent.Allocation;
            if(allocation==null) {
                Rules.Require(proof.AdditionalFreight==0m,"freight_changed");
                return remaining;
            }
            allocation.Check();
            var extra=Rules.Freight(allocation.extra);
            Rules.Require(approved==Rules.Freight(intent.freight) &&
                          assigned==Rules.FreightTotal(allocation.assigned) &&
                          remaining+extra==Rules.Freight(allocation.charge),"freight_changed");
            if(extra>0m) {
                Rules.Require(!String.IsNullOrWhiteSpace(intent.reason) && !existing.Any(row=>
                    String.Equals(row.Text("PACKLIST").Trim(),intent.receipt.packing_slip,
                                  StringComparison.OrdinalIgnoreCase)),"freight_changed");
                proof.AdditionalFreight+=extra;
            }
            return remaining+extra;
        }

        Row Receiver(Row order, decimal quantity, decimal open, Row master, DateTime date, string location)
        {
            DateTime due = ReceiptDay(order.Text("DLRYDATE"));
            Rules.Require(order.Value("ONORDER")<10000000m && Math.Abs(quantity)<10000000m, "receiver_too_large");
            decimal price = order.Value("COST");
            string receiver=Operator;
            if (receiver.Length<=30) receiver+=", "+DateTime.Now.ToString("HH:mm:ss",Rules.Inv);
            var values = new Row {
                {"QTYREC",quantity}, {"ONORDER",order.Value("ONORDER")}, {"COST",price}, {"INTOAREA",location},
                {"FREIGHT",0m}, {"DISCOUNT",order.Value("DISCOUNT")}, {"TAXR",order.Value("TAXR")},
                {"BACKORDER",open}, {"DATERECD",Rules.DateText(date)}, {"DATEREQ",Rules.DateText(due)},
                {"LASTCHANGE",DateTime.Today}, {"RECEIVEBY",receiver}, {"PACKLIST",intent.receipt.packing_slip},
                {"ONTIME",OnTime(order,due,date)}, {"PAYDATE",PayDate(order.Text("TERMS"),date)},
                {"AMOUNTPD",0m}, {"DATEPAID","  /  /    "}, {"NCNR",order.Yes("NCNR")},
                {"STDCOST",0m}, {"TAXDISCNT",false}, {"TAXFREIGHT",false}, {"HOLD",false},
                {"VENDORFAX",order.Text("FAXNO")}, {"SHIPEDVIA",Rules.Text(order.Text("SHIPVIA"),40,true)},
                {"ORGAREAQTY",TotalLocations(master)},
                {"ORGAVECOST",master.Value("COST")}, {"APPVER",970}, {"ALTRATE",1m},
                {"STRQTY",Rules.QtyText(quantity)}, {"STRCOST",Rules.CostText(price)}, {"STREXTCOST",Extended(quantity,price)},
                {"MANUFACT",order.Text("MANUFACTER")}, {"COMMENT","Companion receiving " + intent.order_id}
            };
            foreach(var col in new[]{"PARTNO","DESCRIPT","MODELNO","PRODCODE","CATINDEX","UNIT","VENDOR1","TERMS","ACCOUNTNO",
                                      "DACCT1","DIVISION","LOCATE","REVLEVEL","PODATE","REQTOR","CONTRACT",
                                      "VENDORPH","VENDORCON","E_MAIL"})
                values.Add(col,order.Text(col));
            // The receiver HOLD field governs QuickBooks export. Physical hold is an inventory area.
            // An unpaid initial balance does not authorize invoice or ledger posting.
            return values;
        }
    }
}
