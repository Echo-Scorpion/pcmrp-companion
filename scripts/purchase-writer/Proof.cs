using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
using Companion.BomWriter;

namespace Companion.Purchasing
{
    // The journal holds hashes, native numbers and custody totals. The full approved
    // document, requester, approver and immutable events live in Companion.
    sealed class Proof
    {
        public string OrderId {get;set;}
        public string Operation {get;set;}
        public long Revision {get;set;}
        // Sequence is global within one private journal. Revisions are only
        // comparable within their own order. Zero identifies a legacy proof.
        public long Sequence {get;set;}
        public string InspectionPart {get;set;}
        public string InspectionHash {get;set;}
        public string Target {get;set;}
        public string IntentHash {get;set;}
        public string LineHashValue {get;set;}
        public string Supplier {get;set;}
        public string Po {get;set;}
        public string Receiver {get;set;}
        public string FreightCharged {get;set;}
        public bool? FreightQuoted {get;set;}
        public decimal AdditionalFreight {get;set;}
        public string Debit {get;set;}
        public string Transfer {get;set;}
        public bool Cancelled {get;set;}
        public Dictionary<string,string> Items {get;set;}
        public Dictionary<string,decimal> Held {get;set;}
        public Dictionary<string,string> Custody {get;set;}
        public Dictionary<string,string> Units {get;set;}
        public string Before {get;set;}
        public Dictionary<string,string> PartHashes {get;set;}
        public Dictionary<string,string> Balances {get;set;}
        public string OrderHash {get;set;}
        public string ReceiptHash {get;set;}
        public string TransferHash {get;set;}

        static string Hash(object value)
        {
            return Model.Digest(new JavaScriptSerializer().Serialize(value));
        }
        static string ApprovedHash(object document, Line[] lines)
        {
            // Historical requests had no VENDPN. Only their exact shape can
            // produce the old proof. For all others bind presence and value.
            if (!lines.Any(line=>line.HasVendorPartNumber)) return Hash(document);
            return Hash(new { document, vendorParts=lines.Select(line=>new {
                line.HasVendorPartNumber, line.VendorPartNumber
            }).ToArray() });
        }
        static string RequestHash(Intent intent)
        {
            string document=ApprovedHash(intent,intent.lines);
            return intent.Allocation==null ? document : Hash(new { document, freight=intent.Allocation });
        }
        static object LineDocument(Intent intent)
        {
            return new { intent.supplier_id, intent.supplier_name, intent.terms, intent.ship_to,
                         intent.currency, intent.reference, intent.notes, intent.delivery_date, intent.lines,
                         intent.freight,intent.related_document };
        }
        public void CheckLines(Intent intent)
        {
            var document = LineDocument(intent);
            // A receipt or cancellation may follow an older PO whose proof
            // predates the catalog field. Never weaken an exact intent replay.
            Rules.Require(LineHashValue == ApprovedHash(document,intent.lines) ||
                          LineHashValue == Hash(document), "unapproved_document_change");
        }
        public static string UnitBasis(Row master)
        {
            var unit = master.Text("UNIT");
            return Hash(new[]{unit,OrderEffects.PurchaseUnit(master),master.Value("PORATIO").ToString("G29",Rules.Inv)});
        }
        public static Proof Create(Request request, Proof previous)
        {
            Intent intent = request.intent;
            return new Proof {
                OrderId = intent.order_id, Operation = request.operation_id, Revision = Rules.Id(intent.revision),
                Units = new Dictionary<string,string>(),
                IntentHash = RequestHash(intent),
                FreightCharged = intent.Allocation==null ? null : intent.Allocation.charge,
                FreightQuoted = intent.freight!=null,
                AdditionalFreight = previous==null ? 0m : previous.AdditionalFreight,
                LineHashValue = ApprovedHash(LineDocument(intent),intent.lines), Target = request.target_id,
                Supplier = intent.supplier_id, Po = intent.po_number, Held = previous == null
                    ? new Dictionary<string,decimal>() : new Dictionary<string,decimal>(previous.Held),
                Custody = previous == null || previous.Custody == null
                    ? new Dictionary<string,string>() : new Dictionary<string,string>(previous.Custody)
            };
        }
        public void Check(Request request, bool exact)
        {
            Intent intent = request.intent;
            if (Target != request.target_id || OrderId != intent.order_id ||
                (exact && (Operation != request.operation_id || IntentHash != RequestHash(intent))) ||
                (!exact && (Operation != intent.previous_operation_id || Revision >= Rules.Id(intent.revision))))
                throw new Guard("operation_mismatch","unknown");
        }
        static string RowsHash(IEnumerable<Row> rows)
        {
            return Model.Digest(String.Join("",rows.Select(row=>row.Fingerprint())));
        }
        public string Snapshot(NativeStore store, IEnumerable<string> parts)
        {
            var hashes = parts.OrderBy(p => p,StringComparer.Ordinal).Select(p => store.Part(p).Fingerprint());
            // A rolled-back transaction must not leave even a deleted line
            // reserving a number. The older, active-only before-image cannot
            // safely clear a pending record after an upgrade.
            var reserved = store.IncludingDeleted(()=>Hash(new[]{
                RowsHash(store.Orders(Po)),RowsHash(store.Receipts(Po))}));
            return Hash(new[]{RowsHash(store.Orders(Po)),RowsHash(store.Receipts(Po)),
                              Model.Digest(String.Join("",hashes)),reserved});
        }
        public bool NoEffect(NativeStore store)
        {
            return Before != null && PartHashes != null && Before == Snapshot(store,PartHashes.Keys)
                && (Transfer == null || store.IncludingDeleted(()=>store.Transfers(Transfer).Count == 0));
        }
        public void Record(NativeStore store, IEnumerable<string> parts)
        {
            OrderHash = RowsHash(store.Orders(Po));
            var receipts=store.Receipts(Po);
            if (FreightCharged!=null) {
                var written=receipts.Where(r=>r.Text("RECEIVENO")==Receiver).ToList();
                Rules.Require(written.Count==1 && written[0].Value("QTYREC")>0m &&
                              written[0].Value("FREIGHT")==Rules.Freight(FreightCharged),"freight_changed");
                FreightCharged=written[0].Value("FREIGHT").ToString("F2",Rules.Inv);
            }
            ReceiptHash = RowsHash(receipts);
            if(Transfer != null) TransferHash = RowsHash(store.Transfers(Transfer));
            PartHashes = new Dictionary<string,string>();
            Balances = new Dictionary<string,string>();
            int index = 0;
            foreach (var part in parts.OrderBy(p=>p,StringComparer.Ordinal)) {
                var master = store.Part(part);
                PartHashes.Add(part,master.Fingerprint());
                string key = (++index).ToString(CultureInfo.InvariantCulture) + "_";
                foreach (var field in new[] {"ONORDER","ONHAND","AREA7QTY","LASTPOCOST","COST","AVAIL"})
                    Balances.Add(key+field,master.Value(field).ToString(Rules.Inv));
            }
        }
        public bool TransferMatches(NativeStore store)
        {
            return Transfer == null || TransferHash == RowsHash(store.Transfers(Transfer));
        }
        public bool DocumentsMatch(NativeStore store)
        {
            return OrderHash == RowsHash(store.Orders(Po)) && ReceiptHash == RowsHash(store.Receipts(Po))
                && TransferMatches(store);
        }
        public bool Matches(NativeStore store)
        {
            return DocumentsMatch(store) && PartHashes.All(kv=>kv.Value == store.Part(kv.Key).Fingerprint());
        }
        public object Result(Dictionary<string,string> charges = null)
        {
            return new {
                operation_id = Operation, status = "verified", po_number = Po, receiver_number = Receiver,
                evidence = new {
                    po_sha256 = OrderHash, receiver_sha256 = ReceiptHash, transfer_number = Transfer,
                    debit_number = Debit, balances = Balances, approved_document_sha256 = IntentHash,
                    freight_charged = FreightCharged, receiver_freight = charges
                }
            };
        }
    }

    enum SequenceKind { Purchase, Receiver, Transfer }

    sealed class Journal
    {
        readonly string directory;
        List<Proof> verified;
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength=524288, RecursionLimit=12 };

        public Journal(string directory) { this.directory = directory; }

        public string PathFor(string id, bool pending)
        {
            Rules.GuidValue(id);
            return FileGuards.SafePath(Path.Combine(directory,id+(pending ? ".pending" : ".verified")));
        }

        public Proof Read(string id, bool pending)
        {
            using (var stream = FileGuards.ReadSingleFile(PathFor(id,pending)))
            using (var reader = new StreamReader(stream,new UTF8Encoding(false,true))) {
                if (stream.Length > 524288) throw new Guard("invalid_journal","unknown");
                var proof = json.Deserialize<Proof>(reader.ReadToEnd());
                if (proof == null || proof.Operation != id) throw new Guard("invalid_journal","unknown");
                return proof;
            }
        }

        // One Journal belongs to one exclusive writer invocation. Read each
        // retained proof once under writer.lock and never order by file time.
        public IReadOnlyList<Proof> History(string target)
        {
            if (verified == null) {
                verified = Directory.EnumerateFiles(directory,"*.verified")
                    .Select(f=>Read(Path.GetFileNameWithoutExtension(f),false)).ToList();
                if (verified.Any(p=>p.Target!=target || p.Sequence<0 || p.PartHashes==null || p.PartHashes.Count==0)
                    || verified.Where(p=>p.Sequence>0).GroupBy(p=>p.Sequence).Any(g=>g.Count()!=1))
                    throw new Guard("invalid_journal","unknown");
            }
            return verified;
        }

        // A restore of just the DBFs can rewind a sequence while touching no
        // part on the new order. Debit memos share the receiver sequence.
        // This runs only when allocating a number, never for an existing
        // document's correction, an amendment, or a verification.
        public static void CheckAllocation(IEnumerable<Proof> retained, SequenceKind kind, string next)
        {
            Rules.Require(retained != null, "missing_sequence_history");
            foreach (var prior in retained) {
                string used = kind == SequenceKind.Purchase ? prior.Po :
                              kind == SequenceKind.Transfer ? prior.Transfer : prior.Receiver;
                Rules.Require((used == null || String.CompareOrdinal(used,next)<0) &&
                              (kind != SequenceKind.Receiver || prior.Debit == null ||
                               String.CompareOrdinal(prior.Debit,next)<0), "numbering_changed");
            }
        }
        Proof Latest(string target, string order)
        {
            return History(target).Where(p=>p.OrderId==order)
                .OrderByDescending(p=>p.Revision).FirstOrDefault();
        }
        public string LatestInspection(string target, string part)
        {
            return History(target).Where(p=>p.InspectionPart==part)
                .OrderByDescending(p=>p.Sequence).Select(p=>p.InspectionHash).FirstOrDefault();
        }
        Proof LatestPart(string target, string part)
        {
            var touching=History(target).Where(p=>p.PartHashes.ContainsKey(part));
            var head=touching.OrderByDescending(p=>p.Sequence).ThenByDescending(p=>p.Revision).FirstOrDefault();
            if (head!=null && head.Sequence==0 && touching.Any(p=>p.OrderId!=head.OrderId))
                throw new Guard("ambiguous_legacy_balance","unknown");
            return head;
        }
        public void CheckBeforeChange(NativeStore store,string target,IEnumerable<string> parts)
        {
            // A new transaction must never legitimize a restore of just the
            // stock table by recording unexplained balances as its own proof.
            foreach(string part in parts) {
                var prior=LatestPart(target,part);
                if(prior!=null && store.Part(part).Fingerprint()!=prior.PartHashes[part])
                    throw new Guard("inventory_changed","conflict");
            }
        }
        public bool MatchesReplay(Proof done,NativeStore store)
        {
            if(Directory.EnumerateFiles(directory,"*.pending").Any()) return false;
            var order=Latest(done.Target,done.OrderId);
            if(order==null || order.Po!=done.Po || !done.TransferMatches(store)) return false;
            var related = new HashSet<string>{done.OrderId};
            foreach(string part in done.PartHashes.Keys.Union(order.PartHashes.Keys)) {
                // A later order may have legitimately moved this same part.
                var last=LatestPart(done.Target,part);
                if(last==null || store.Part(part).Fingerprint()!=last.PartHashes[part]) return false;
                related.Add(last.OrderId);
            }
            return related.All(id=>Latest(done.Target,id).DocumentsMatch(store));
        }
        public Proof Predecessor(Request request)
        {
            // FileShare.None on the journal lock covers this test and all later state changes.
            if (Directory.EnumerateFiles(directory,"*.pending").Any())
                throw new Guard("prior_operation_unresolved","unavailable");
            var last = Latest(request.target_id,request.intent.order_id);
            if (last == null)
                Rules.Require(request.intent.operation == "issue_po","missing_predecessor");
            else {
                Rules.Require(request.intent.previous_operation_id == last.Operation,"stale_predecessor");
                last.Check(request,false);
            }
            return last;
        }

        public void Prepare(Proof proof)
        {
            proof.Sequence=checked(History(proof.Target).Select(p=>p.Sequence).DefaultIfEmpty().Max()+1);
            string path = PathFor(proof.Operation,true);
            using (var file = new FileStream(path, FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                byte[] bytes = Encoding.UTF8.GetBytes(json.Serialize(proof));
                file.Write(bytes,0,bytes.Length);
                file.Flush(true);
            }
        }
        public string NoEffectPath(string operation)
        {
            Rules.GuidValue(operation);
            return FileGuards.SafePath(Path.Combine(directory,operation+".no-effect"));
        }
        public void MarkNoEffect(Proof proof)
        {
            File.Move(PathFor(proof.Operation,true),NoEffectPath(proof.Operation));
        }
        public void Confirm(Proof proof)
        {
            File.Move(PathFor(proof.Operation,true),PathFor(proof.Operation,false));
        }
    }
}
