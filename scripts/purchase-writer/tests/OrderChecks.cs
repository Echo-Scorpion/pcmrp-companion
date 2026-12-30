using System;
using System.Collections.Generic;
using Companion.BomWriter;

namespace Companion.Purchasing
{
    sealed partial class Posting
    {
        static Request OrderRequest(string lineJson)
        {
            var line = Model.Json.Deserialize<Line>(lineJson);
            line.line_id = "00000000-0000-0000-0000-000000000003";
            line.part_number = "PART";
            line.description = "Test";
            line.stock_unit = line.purchase_unit = "EA";
            line.stock_quantity = line.purchase_quantity = "2";
            line.units_per_purchase = line.request_id = line.reply_revision = "1";
            line.price = "2.45";
            line.expected_date = "2025-12-08";
            const string id = "00000000-0000-0000-0000-000000000001";
            var request = new Request {
                operation_id=id, mode="verify", target_id="00000000-0000-0000-0000-000000000002",
                intent=new Intent {
                    operation="issue_po", operation_id=id, order_id="1", revision="3",
                    actor_id="S-1-5-21-1234", supplier_id="V1", supplier_name="Supply",
                    currency="USD", terms="2/10 NET 30", ship_to="Shop",
                    reference="", notes="", reason="", lines=new[]{line}
                }
            };
            request.Check();
            return request;
        }

        static void CheckOrderIdentity()
        {
            Check(OrderEffects.OrderMarker("1")=="Companion order 1 / " &&
                  !(OrderEffects.OrderMarker("10")+"3").StartsWith(OrderEffects.OrderMarker("1"),StringComparison.Ordinal),
                  "The historical PO marker must match the whole Companion order id");
            var historical = OrderRequest("{}");
            var proof = Proof.Create(historical,null);
            // Captured from this fixture with the writer before vendor part numbers.
            Check(proof.IntentHash=="64EC621C2C3F510C69DD1941FEF5B4E318234507322068FE5A87FF1B5CB06924" &&
                  proof.LineHashValue=="60E9BB70A0CCEA087FF69EDEA8B20EE0EEAA2527CDD22D63BB005405A13F7954",
                  "Historical approval and receipt hashes must still verify");
            proof.Check(historical,true);
            var blank = OrderRequest("{\"vendor_part_number\":null}");
            Conflict(()=>proof.Check(blank,true),"operation_mismatch");
            var blankApproval = Proof.Create(blank,null);
            Conflict(()=>blankApproval.Check(historical,true),"operation_mismatch");
            Conflict(()=>blankApproval.CheckLines(historical.intent),"unapproved_document_change");
            var named = OrderRequest("{\"vendor_part_number\":\"00042-aB\"}");
            var approved = Proof.Create(named,null);
            approved.Check(named,true);
            Conflict(()=>approved.Check(blank,true),"operation_mismatch");
            Conflict(()=>approved.Check(OrderRequest("{\"vendor_part_number\":\"00042-AB\"}"),true),"operation_mismatch");
            Conflict(()=>approved.Check(OrderRequest("{\"vendor_part_number\":\"42-aB\"}"),true),"operation_mismatch");
            proof.CheckLines(named.intent);
            approved.CheckLines(named.intent);
            Conflict(()=>approved.CheckLines(blank.intent),"unapproved_document_change");
            Conflict(()=>approved.CheckLines(historical.intent),"unapproved_document_change");
            named.intent.lines[0].price = "99";
            Conflict(()=>proof.CheckLines(named.intent),"unapproved_document_change");
        }

        static void CheckSupplierLink()
        {
            Conflict(()=>OrderRequest("{\"vendor_part_number\":42}"),"supplier_link_changed");
            var current = new Row { {"VENDCURNCY","USD"}, {"VENDPN","  00042-aB   "} };
            var links = new List<Row> { current };
            var line = OrderRequest("{\"vendor_part_number\":\"00042-aB\"}").intent.lines[0];
            var blank = OrderRequest("{\"vendor_part_number\":null}").intent.lines[0];
            line.CheckOffer(links);
            Conflict(()=>blank.CheckOffer(links),"supplier_link_changed");
            foreach (string number in new[]{"42-aB", "00042-AB", "00042- aB", "   "}) {
                current["VENDPN"] = number;
                Conflict(()=>line.CheckOffer(links),"supplier_link_changed");
            }
            blank.CheckOffer(links);
            Conflict(()=>OrderRequest("{}").intent.lines[0].CheckOffer(links),"supplier_link_changed");
            current["VENDCURNCY"] = "EUR";
            Conflict(()=>blank.CheckOffer(links),"supplier_link_changed");
            current["VENDCURNCY"] = "";
            links.Add(current);
            Conflict(()=>blank.CheckOffer(links),"supplier_link_changed");
            links.Clear();
            Conflict(()=>blank.CheckOffer(links),"supplier_link_changed");
        }

        static void CheckNativeOrderEffects()
        {
            // 9.70P uses the conversion even when the purchase and stock labels match.
            var master = new Row { {"ONORDER",0m}, {"AVAIL",-7m}, {"STDCOST",4.91m}, {"PORATIO",2m} };
            var added = OrderEffects.Change(master,6m,5m);
            Check(added.Value("LASTPOCOST")==2.50m, "Gross cost per stock unit");
            Check(added.Value("ONORDER")==6m && added.Value("AVAIL")==-1m,
                  "An order moves the existing allocation by the open quantity delta");
            Check(OrderEffects.Standard(master)==9.82m, "PO standard cost is per purchase unit");
            var close = OrderEffects.Change(added,-2m,null);
            Check(close.Value("AVAIL")==-3m && close.Value("ONORDER")==4m &&
                  !close.ContainsKey("LASTPOCOST"), "Remove only cancelled supply");
            Conflict(()=>OrderEffects.Change(master,-1m,null),"negative_order_balance");
            master["PORATIO"]=3m;
            Conflict(()=>OrderEffects.Change(master,3m,1m),"unrepresentable_stock_cost");
            master["STDCOST"]=5000000m;
            Conflict(()=>OrderEffects.Standard(master),"unrepresentable_standard_cost");

            var part = new Row { {"UNIT","PKG"}, {"POUNIT","PKG"}, {"PORATIO",2m} };
            Check(OrderEffects.PurchaseUnit(part)=="PKG", "Explicit package conversion");
            part["POUNIT"]="";
            Conflict(()=>Proof.UnitBasis(part),"unit_changed");
            part["PORATIO"]=1m;
            Check(OrderEffects.PurchaseUnit(part)=="PKG", "Blank one-to-one unit");

            var vendor = new Row {
                {"NAME","Supply"}, {"PNAME","Attention"}, {"ADDRESS","101 Main"}, {"ADDRESS2",""},
                {"CITY","CITY"}, {"STATE","ST"}, {"ZIP","00001"}, {"COUNTRY","USA"}
            };
            string postal = OrderEffects.VendorAddress(vendor);
            Check(postal.Length==254 && postal.Substring(41,41).Trim()=="Attention" &&
                  postal.Substring(82,41).Trim()=="101 Main" && postal.Substring(123,41).Trim()=="" &&
                  postal.Substring(164,30).Trim()=="CITY" && postal.Substring(194,20).Trim()=="ST" &&
                  postal.Substring(214,10).Trim()=="00001" && postal.Substring(224).Trim()=="USA",
                  "Purchase printing uses the complete vendor address at native offsets");
            vendor["CITY"]=new string('x',31);
            Conflict(()=>OrderEffects.VendorAddress(vendor),"invalid_vendor_address");
        }

        static void CheckRestoredNumbers()
        {
            var retained = new[] {
                new Proof { Po="000110", Receiver="000099", Transfer="A99999" },
                new Proof { Po="000102", Receiver="000058", Debit="000100" }
            };
            Conflict(()=>Journal.CheckAllocation(retained,SequenceKind.Purchase,"000110"),"numbering_changed");
            Conflict(()=>Journal.CheckAllocation(retained,SequenceKind.Purchase,"000101"),"numbering_changed");
            Conflict(()=>Journal.CheckAllocation(retained,SequenceKind.Receiver,"000100"),"numbering_changed");
            Conflict(()=>Journal.CheckAllocation(retained,SequenceKind.Receiver,"000099"),"numbering_changed");
            Conflict(()=>Journal.CheckAllocation(retained,SequenceKind.Transfer,"A99999"),"numbering_changed");
            Journal.CheckAllocation(retained,SequenceKind.Purchase,"000111");
            Journal.CheckAllocation(retained,SequenceKind.Receiver,"000101");
            Journal.CheckAllocation(retained,SequenceKind.Transfer,"B00000");
        }

        static void CheckNewOrderTerms()
        {
            var request = OrderRequest("{\"vendor_part_number\":null}");
            foreach (var operation in new[]{"issue_po","amend_po"}) {
                var order = request.intent;
                order.operation = operation;
                foreach (string terms in new[]{"2/10 NET 30", "2% 10 net 30", "NET 1000", "Net30 EOM", "NET"}) {
                    order.terms = terms;
                    Conflict(order.CheckForPosting,"unsupported_payment_terms");
                    Conflict(()=>PayDate(terms,new DateTime(2025,12,8)),"unsupported_payment_terms");
                }
                foreach (string terms in new[]{"", "COD", "NET0", "net  30", "Net999", " Net15 "}) {
                    order.terms = terms;
                    order.CheckForPosting();
                }
            }
            // Previously verified commitments can still be cancelled. The
            // receiver continues to check the actual PO when recording a receipt.
            var legacy = OrderRequest("{}").intent;
            legacy.operation = "cancel_po";
            legacy.CheckForPosting();
            legacy.operation = "receive_po";
            legacy.CheckForPosting();
            var receiver = new Posting();
            receiver.store.Purchase["TERMS"] = legacy.terms;
            Conflict(receiver.Receive,"unsupported_payment_terms");
            Check(receiver.store.Documents.Count==0 && receiver.store.Stock.Value("ONORDER")==30m,
                  "An unsupported historical receipt cannot move stock");
            var day = new DateTime(2025,12,8);
            Check(PayDate("NET0",day)=="12/08/2025" && PayDate("COD",day)=="",
                  "Zero days differs from no payment date");
        }
    }
}
