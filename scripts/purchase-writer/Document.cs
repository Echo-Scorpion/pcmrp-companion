using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using Companion.BomWriter;

namespace Companion.Purchasing
{
    // A closed operation vocabulary. Neither paths, SQL nor a map of native columns cross IPC.
    sealed class Request
    {
        public string operation_id { get; set; }
        public string mode { get; set; }
        public bool read_freight { get; set; }
        public string target_id { get; set; }
        public Intent intent { get; set; }

        public void Check()
        {
            Rules.GuidValue(target_id);
            Rules.GuidValue(operation_id);
            Rules.Require(intent != null && operation_id == intent.operation_id, "invalid_envelope");
            string verb = intent.Allocation == null ? "apply" : "apply_allocated_receipt";
            Rules.Require(mode == "verify" || mode == verb, "invalid_envelope");
            Rules.Require(!read_freight || (mode == "verify" && intent.operation == "receive_po"), "invalid_envelope");
            intent.Check();
        }
    }

    sealed class FreightAllocation
    {
        public string assigned { get; set; }
        public string charge { get; set; }
        public string extra { get; set; }
        public void Check()
        {
            Rules.FreightTotal(assigned);
            Rules.Require(charge!=null,"freight_changed");
            Rules.Freight(charge);
            if(extra!=null) Rules.Require(Rules.Freight(extra)>0m,"freight_changed");
        }
    }

    sealed class Intent
    {
        public string operation { get; set; }
        public string operation_id { get; set; }
        public string order_id { get; set; }
        public string revision { get; set; }
        public string previous_operation_id { get; set; }
        public string actor_id { get; set; }
        public string actor_name { get; set; }
        public string po_number { get; set; }
        public string supplier_id { get; set; }
        public string supplier_name { get; set; }
        public string currency { get; set; }
        public string terms { get; set; }
        public string ship_to { get; set; }
        public string reference { get; set; }
        public string freight { get; set; }
        public string related_document { get; set; }
        public string notes { get; set; }
        public string reason { get; set; }
        public string delivery_date { get; set; }
        public Line[] lines { get; set; }
        public Receipt receipt { get; set; }
        // Write-only to preserve the serialized shape of pre-allocation journal entries.
        internal FreightAllocation Allocation;
        public FreightAllocation freight_allocation { set { Allocation=value; } }

        internal bool RequiresOffer { get { return operation == "issue_po" || operation == "amend_po"; } }

        // Run only for a fresh application, after pending and verified proofs
        // have been handled. Replay must still accept the historical contract.
        public void CheckForPosting()
        {
            if (RequiresOffer) Rules.PaymentDays(terms);
        }

        public void Check()
        {
            Rules.Id(order_id);
            Rules.Id(revision);
            Rules.Text(actor_id, 184);
            Rules.Require(Regex.IsMatch(actor_id, @"^S-1-([0-9]+-)+[0-9]+$"), "invalid_operator");
            Rules.Text(supplier_id, 9);
            Rules.Text(supplier_name, 41);
            Rules.Text(terms, 20, true);
            Rules.Text(ship_to, 254, true);
            Rules.Text(reference, 128, true);
            if (freight != null) Rules.Freight(freight);
            if (Allocation != null) {
                Rules.Require(operation=="receive_po","unexpected_freight");
                Allocation.Check();
            }
            if (related_document != null) Rules.Text(related_document,21,true);
            Rules.Text(notes, 4096, true);
            Rules.Text(reason, 4096, true);
            if (delivery_date != null) Rules.Day(delivery_date);
            Rules.Require(currency == "USD", "unsupported_currency");
            bool first = operation == "issue_po";
            if (first)
                Rules.Require(previous_operation_id == null && po_number == null, "new_order_only");
            else {
                Rules.GuidValue(previous_operation_id);
                Rules.Number(po_number);
            }
            bool receiving = new[] { "receive_po", "accept_receipt", "reject_receipt", "correct_receipt" }.Contains(operation);
            Rules.Require(first || operation == "amend_po" || operation == "cancel_po" || receiving,
                          "unsupported_operation");
            Rules.Require(receiving == (receipt != null), "unexpected_receipt");
            Rules.Require(lines != null && lines.Length >= 1 && lines.Length <= 25 && lines.All(l => l != null), "invalid_lines");
            foreach (var line in lines) line.Check();
            Rules.Require(lines.Select(l => l.line_id).Distinct().Count() == lines.Length &&
                          lines.Select(l => l.part_number).Distinct(StringComparer.OrdinalIgnoreCase).Count() == lines.Length,
                          "duplicate_order_line");
            if (receipt != null) receipt.Check(operation, lines);
        }
    }

    sealed class Line
    {
        // A JSON null is an approved blank. The write-only property keeps
        // historical serialized lines byte-identical for proof verification.
        internal bool HasVendorPartNumber;
        internal object VendorPartNumber;
        public object vendor_part_number
        {
            set { HasVendorPartNumber = true; VendorPartNumber = value; }
        }
        public string line_id { get; set; }
        public string part_number { get; set; }
        public string description { get; set; }
        public string stock_unit { get; set; }
        public string stock_quantity { get; set; }
        public string purchase_unit { get; set; }
        public string purchase_quantity { get; set; }
        public string units_per_purchase { get; set; }
        public string price { get; set; }
        public string discount_percent { get; set; }
        public string tax_percent { get; set; }
        public string expected_date { get; set; }
        public string request_id { get; set; }
        public string reply_revision { get; set; }

        public void CheckOffer(List<Row> links)
        {
            Rules.Require(HasVendorPartNumber && links.Count == 1 &&
                          new[]{"","USD"}.Contains(links[0].Text("VENDCURNCY")), "supplier_link_changed");
            // The supplier projection trims DBF whitespace and represents a
            // blank as null. Everything else is an opaque supplier identifier.
            string number = links[0].Text("VENDPN").TrimStart();
            Rules.Require(String.Equals((string)VendorPartNumber, number == "" ? null : number,
                                        StringComparison.Ordinal), "supplier_link_changed");
        }

        public void Check()
        {
            Rules.GuidValue(line_id);
            Rules.Require(VendorPartNumber == null || VendorPartNumber is string, "supplier_link_changed");
            Rules.Text(part_number, 31);
            Rules.Text(description, 90, true);
            Rules.Text(stock_unit, 6);
            Rules.Text(purchase_unit, 6);
            Rules.Day(expected_date);
            Rules.Id(request_id);
            Rules.Id(reply_revision);
            var total = Rules.Qty(stock_quantity);
            var units = Rules.Qty(purchase_quantity);
            var ratio = Rules.Money(units_per_purchase);
            Rules.Require(ratio > 0 && total == units * ratio, "quantity_basis");
            var cost = Rules.Money(price);
            decimal discount=Rules.Percent(discount_percent,2);
            Rules.Percent(tax_percent,4);
            Rules.UnitCost(cost,discount,ratio);
        }
    }

    sealed class Receipt
    {
        public string line_id { get; set; }
        public string stock_quantity { get; set; }
        public string packing_slip { get; set; }
        public string received_date { get; set; }
        public string receiver_number { get; set; }
        public string area { get; set; }

        public void Check(string operation, Line[] lines)
        {
            Rules.Require(lines.Any(l => l.line_id == line_id), "unknown_line");
            Rules.Text(packing_slip, 20);
            Rules.Require(Rules.Day(received_date) <= DateTime.Today, "future_receipt");
            Rules.Qty(stock_quantity);
            if (operation == "receive_po")
                Rules.Require(receiver_number == null && (area == "Stores" || area == "Hold"), "invalid_area");
            else {
                Rules.Number(receiver_number);
                string expected = operation == "accept_receipt" ? "Stores" : operation == "reject_receipt" ? "Return" : "Hold";
                Rules.Require(area == expected, "invalid_area");
            }
        }
    }

    static class Rules
    {
        public static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
        public static void Require(bool result, string message)
        {
            if (!result) throw new Guard(message, "conflict");
        }
        public static void GuidValue(string value)
        {
            Guid id;
            Require(Guid.TryParseExact(value, "D", out id) && id != Guid.Empty && id.ToString("D") == value, "invalid_uuid");
        }
        public static long Id(string value)
        {
            long n;
            Require(Int64.TryParse(value, NumberStyles.None, Inv, out n) && n > 0 && value == n.ToString(Inv), "invalid_id");
            return n;
        }
        public static void Number(string value)
        {
            Require(value != null && Regex.IsMatch(value, @"\A[0-9]{6}\z"), "bad_document_number");
        }
        public static string Text(string value, int limit, bool optional = false)
        {
            Require(value != null && (optional || value.Trim().Length > 0) && value.Length <= limit &&
                    value.All(c => c >= ' ' || c == '\r' || c == '\n' || c == '\t') &&
                    Model.FoxText.GetString(Model.FoxText.GetBytes(value)) == value, "unsupported_text");
            return value;
        }
        public static DateTime Day(string value)
        {
            DateTime d;
            Require(DateTime.TryParseExact(value, "yyyy-MM-dd", Inv, DateTimeStyles.None, out d), "invalid_date");
            return d;
        }
        public static string DateText(DateTime date) { return date.ToString("MM/dd/yyyy", Inv); }
        // Section 8.2.2. Simple NET terms are calendar days after receipt.
        // Compound terms may encode a discount or a different calendar.
        public static int? PaymentDays(string terms)
        {
            var options = RegexOptions.CultureInvariant | RegexOptions.IgnoreCase;
            var days = Regex.Match(terms.Trim(), @"\ANET *([0-9]{1,3})\z", options);
            if (days.Success) return Int32.Parse(days.Groups[1].Value,Inv);
            Require(!Regex.IsMatch(terms, @"\bNET", options), "unsupported_payment_terms");
            return null;
        }

        static decimal Amount(string value, int scale)
        {
            decimal n;
            Require(Decimal.TryParse(value, NumberStyles.AllowDecimalPoint, Inv, out n)
                    && value.Length <= 22 && value.Count(c => c == '.') <= 1 &&
                    n < 10000000m && Decimal.Round(n, scale) == n, "unsupported_decimal");
            return n;
        }
        public static decimal Qty(string value)
        {
            var n = Amount(value, 3);
            Require(n > 0, "invalid_quantity");
            return n;
        }
        public static decimal Money(string value) { return Amount(value, 6); }
        public static decimal FreightTotal(string value) { return Amount(value, 2); }
        public static decimal Freight(string value)
        {
            decimal result=value==null ? 0m : Amount(value,2);
            Require(result<=999.99m,"unsupported_freight");
            return result;
        }
        public static decimal Percent(string value, int scale)
        {
            decimal result=value==null ? 0m : Amount(value,scale);
            Require(result<=100m,"invalid_percentage");
            return result;
        }
        public static decimal UnitCost(decimal gross, decimal discount, decimal ratio)
        {
            Require(ratio>0 && gross>=0 && discount>=0 && discount<=100,"invalid_unit_basis");
            decimal net=gross*(100m-discount)/100m;
            decimal cost=Round(net/ratio);
            Require(cost*ratio==net,"unrepresentable_stock_cost");
            return cost;
        }
        public static string CostText(decimal n)
        {
            return n.ToString(Decimal.Round(n,2)==n ? "0.00" : "0.000000", Inv);
        }
        public static string QtyText(decimal n) { return n.ToString("0.###", Inv); }
        public static decimal Round(decimal n) { return Decimal.Round(n, 6, MidpointRounding.AwayFromZero); }
    }
}
