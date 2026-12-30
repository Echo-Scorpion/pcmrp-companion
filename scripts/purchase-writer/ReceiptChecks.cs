using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using Companion.BomWriter;

namespace Companion.Purchasing
{
    sealed partial class Posting
    {
        static DateTime ReceiptDay(string text)
        {
            DateTime day;
            Rules.Require(DateTime.TryParseExact(text, "MM/dd/yyyy", Rules.Inv,
                          DateTimeStyles.None, out day), "unknown_receipt_date");
            return day;
        }

        // Manual 9.70 pp. 176, 580. The detached rehearsal supports only the
        // default Option 85 tolerance. Never guess which changed due date wins.
        static string OnTime(Row order, DateTime due, DateTime received)
        {
            Func<DateTime,bool> matches = d => received <= d && (d-received).Days <= 99;
            Rules.Require(order["ORDATEREQ"] is DateTime &&
                          matches((DateTime)order["ORDATEREQ"]) == matches(due) &&
                          (order.Text("TIME_REQ") == "" || order.Text("TIME_REQ") == "  :  :"),
                          "unsupported_delivery_basis");
            return matches(due) ? "Y" : "N";
        }

        static string PayDate(string terms, DateTime received)
        {
            var days = Rules.PaymentDays(terms);
            return days.HasValue ? Rules.DateText(received.AddDays(days.Value)) : "";
        }

        static void RequireUnbilled(Row source)
        {
            Rules.Require(source.Text("POSTED") == "" && source.Text("COMPLETE") == "" &&
                          source.Text("QBBILLID") == "" && source.Text("CHECKNO") == "" &&
                          (source.Text("DATEPAID") == "" || source.Text("DATEPAID") == "  /  /") &&
                          source.Text("VENDORINV") == "" &&
                          source.Text("FRTBILLNO") == "" && source.Text("PAYNOW") == "" &&
                          source.Value("BATCHNO") == 0m && source.Value("BATCHNO2") == 0m &&
                          source.Value("AMOUNTPD") == 0m && !source.Yes("HOLD"),
                          "receipt_accounting_activity");
        }

        static void RequireAfterCount(Row master, DateTime received)
        {
            // Section 8.3.1 requires a strictly later date for automatic updates.
            // An absent date does not establish an inventory cutoff.
            Rules.Require(master.Text("LASTPHYDAT") != "" &&
                          received > ReceiptDay(master.Text("LASTPHYDAT")), "physical_inventory_cutoff");
        }

        static void RequireLastReceipt(List<Row> history, Row source, DateTime received)
        {
            // Check across all POs. Equal stock and cost do not prove that the
            // original receipt is still the last costing event for this part.
            string number = source.Text("RECEIVENO");
            int matches = 0;
            foreach (var row in history) {
                string id = row.Text("RECEIVENO");
                Rules.Number(id);
                Rules.Require(String.CompareOrdinal(id, number) <= 0 &&
                              ReceiptDay(row.Text("DATERECD")) <= received, "later_part_receipt");
                if (id == number) matches++;
            }
            Rules.Require(matches == 1, "ambiguous_part_receipt");
        }

        // A return or transfer may be followed by an unrelated delivery of
        // exactly the same quantity. An area balance alone cannot prove custody.
        string CustodyHash(Row master, IEnumerable<Row> history)
        {
            var basis = new Row {
                {"PARTNO",master.Text("PARTNO")}, {"AREA7QTY",master.Value("AREA7QTY")},
                {"LASTPHYDAT",master.Text("LASTPHYDAT")}
            };
            var heldReceipts = history.Where(x=>x.Text("INTOAREA") == "QC HOLD");
            var movements = store.HoldMovements(master.Text("PARTNO"));
            return Model.Digest(basis.Fingerprint() + "|" +
                String.Join("",heldReceipts.Select(x=>x.Fingerprint())) + "|" +
                String.Join("",movements.Select(x=>x.Fingerprint())));
        }

        List<Row> CheckCustody(Line line, Row master, decimal held)
        {
            string expected;
            bool recorded = proof.Custody.TryGetValue(line.line_id, out expected);
            // The quantity and receipt belong to this order. Physical movement
            // history belongs to the part and may include other authorized POs.
            if (held == 0m && !recorded && latestInspection==null) return null;
            Rules.Require(recorded == (held > 0m) && master.Value("AREA7QTY") >= held, "unknown_hold_custody");
            var history = store.PartReceipts(line.part_number);
            Rules.Require((latestInspection ?? expected) == CustodyHash(master, history), "hold_activity_changed");
            return history;
        }

        void SaveCustody(Line line, decimal held)
        {
            var master = store.Part(line.part_number);
            Rules.Require(held >= 0m && master.Value("AREA7QTY") >= held, "invalid_hold_balance");
            proof.InspectionPart=line.part_number;
            proof.InspectionHash=CustodyHash(master,store.PartReceipts(line.part_number));
            if (held == 0m) {
                proof.Custody.Remove(line.line_id);
                return;
            }
            proof.Custody[line.line_id] = proof.InspectionHash;
        }
    }
}
