using System;

namespace Companion.Purchasing
{
    // 9.70P stores the PO's standard cost per purchase unit and the
    // Part Master's last PO cost per stock unit, before discounts.
    static class OrderEffects
    {
        public const string OrderPrefix = "Companion order ";

        public static string OrderMarker(string orderId)
        {
            // The separator distinguishes order 1 from 10. The revision and
            // buyer reference can change without authorizing a second PO.
            Rules.Id(orderId);
            return OrderPrefix + orderId + " / ";
        }

        public static string PurchaseUnit(Row master)
        {
            var label = master.Text("POUNIT");
            if (label != "") return label;
            // A missing label cannot prove which unit a scaled PO uses.
            Rules.Require(master.Value("PORATIO") == 1m, "unit_changed");
            return master.Text("UNIT");
        }

        public static string VendorAddress(Row vendor)
        {
            // VENDOR1 is the address block on the printed PO. Offsets are
            // fixed, including a blank second street or attention line.
            var block = new System.Text.StringBuilder(254);
            foreach (string field in new[] {"NAME","PNAME","ADDRESS","ADDRESS2","CITY","STATE","ZIP","COUNTRY"}) {
                int width = field=="CITY" || field=="COUNTRY" ? 30 : field=="STATE" ? 20 : field=="ZIP" ? 10 : 41;
                string value = vendor.Text(field);
                Rules.Require(value.Length <= width && !value.Contains("\r") && !value.Contains("\n"),
                              "invalid_vendor_address");
                block.Append(value.PadRight(width));
            }
            return Rules.Text(block.ToString(),254);
        }

        public static decimal Standard(Row master)
        {
            decimal cost = master.Value("STDCOST") * master.Value("PORATIO");
            Rules.Require(cost >= 0 && cost < 10000000m && cost == Rules.Round(cost),
                          "unrepresentable_standard_cost");
            return cost;
        }

        public static Row Change(Row master, decimal delta, decimal? grossPrice)
        {
            // AVAIL includes allocations from the last run. Reconstructing it
            // from on-hand and open supply would lose those allocations.
            decimal total = master.Value("ONORDER") + delta;
            decimal available = master.Value("AVAIL") + delta;
            Rules.Require(total >= 0, "negative_order_balance");
            Rules.Require(total < 1000000000m && available > -100000000m && available < 1000000000m &&
                          Decimal.Round(delta,3) == delta, "unrepresentable_order_balance");
            var values = new Row { {"ONORDER",total}, {"AVAIL",available} };
            if (grossPrice.HasValue) {
                decimal cost = Rules.UnitCost(grossPrice.Value,0m,master.Value("PORATIO"));
                Rules.Require(cost < 10000000m, "unrepresentable_stock_cost");
                values.Add("LASTPOCOST",cost);
            }
            return values;
        }
    }
}
