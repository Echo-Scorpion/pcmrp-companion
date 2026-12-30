using System;
using System.Data.OleDb;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
using Companion.BomWriter;

namespace Companion.Purchasing
{
    static class Program
    {
        static bool uncertain;
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1048576, RecursionLimit = 14 };
        static Request Parse()
        {
            using(var input=Console.OpenStandardInput())
            using(var data=new MemoryStream()) {
                var chunk = new byte[8192];
                int size;
                while((size = input.Read(chunk,0,chunk.Length)) != 0) {
                    if(data.Length + size > Json.MaxJsonLength) throw new Guard("oversize_request");
                    data.Write(chunk,0,size);
                }
                return Json.Deserialize<Request>(new UTF8Encoding(false,true).GetString(data.ToArray()));
            }
        }

        static void CheckTarget(string path, string journal, Request request)
        {
            string user = FileGuards.SafePath(Environment.GetEnvironmentVariable("LOCALAPPDATA"));
            string rehearsals = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                             @"PCMRPCompanion\Rehearsals");
            string fixture = Path.GetFileName(user);
            bool qualification = String.Equals(Path.GetDirectoryName(user),Path.Combine(rehearsals,"Purchasing"),
                                               StringComparison.OrdinalIgnoreCase)
                && System.Text.RegularExpressions.Regex.IsMatch(fixture,@"\A[0-9a-f]{12}\z");
            bool preview = String.Equals(user,Path.Combine(rehearsals,@"Companion-Preview\Home"),StringComparison.OrdinalIgnoreCase);
            if(!qualification && !preview) throw new Guard("not_a_rehearsal","unavailable");
            string permitted = Path.Combine(user,@"PCMRPCompanion\Rehearsals\engineering-bom-970p\UTEM-Practice");
            string owner = preview ? Path.Combine(Path.GetDirectoryName(permitted),@"walkthrough\backend") : user;
            if (!String.Equals(journal,Path.Combine(owner,"purchase-writer-journal"),StringComparison.OrdinalIgnoreCase))
                throw new Guard("unqualified_journal","unavailable");
            string root = Path.GetPathRoot(Environment.SystemDirectory);
            if (!String.Equals(path,permitted,StringComparison.OrdinalIgnoreCase) ||
                !String.Equals(Path.GetPathRoot(path),root,StringComparison.OrdinalIgnoreCase) ||
                !String.Equals(Path.GetPathRoot(journal),root,StringComparison.OrdinalIgnoreCase) ||
                Path.GetFileName(journal) != "purchase-writer-journal") throw new Guard("unqualified_destination","unavailable");
            FileGuards.Separate(path,journal);
            using(var file = FileGuards.ReadSingleFile(Path.Combine(path,".purchase-practice")))
            using(var reader = new StreamReader(file,Encoding.ASCII))
                if(file.Length != 36 || reader.ReadToEnd() != request.target_id)
                    throw new Guard("wrong_practice_identity","unavailable");
        }

        static object Run(Request request, string data, Journal journal)
        {
            string id = request.operation_id;
            if(File.Exists(journal.NoEffectPath(id))) throw new Guard("not_committed_review","unknown");
            if(File.Exists(journal.PathFor(id,false))) {
                uncertain = true;
                var done = journal.Read(id,false);
                done.Check(request,true);
                using (var check = new NativeStore(data)) {
                    if (!journal.MatchesReplay(done,check)) throw new Guard("restored_or_changed","unknown");
                    if (request.read_freight) {
                        // MatchesReplay has verified the latest complete receiver set for this PO.
                        // Return original shipments only. Vendor debits have their own negative rows.
                        var charges = check.Receipts(done.Po).Where(r=>r.Value("QTYREC")>0m)
                            .ToDictionary(r=>r.Text("RECEIVENO"), r=>r.Value("FREIGHT").ToString("F2",Rules.Inv));
                        if (!charges.ContainsKey(done.Receiver)) throw new Guard("missing_receiver","unknown");
                        return done.Result(charges);
                    }
                }
                return done.Result();
            }
            if (request.read_freight) throw new Guard("no_evidence","unknown");
            Proof proof;
            if(File.Exists(journal.PathFor(id,true))) {
                uncertain = true;
                proof = journal.Read(id,true);
                proof.Check(request,true);
            } else {
                // An interrupted operation must never gain write authority during reconciliation.
                if(request.mode == "verify") throw new Guard("no_evidence","unknown");
                var preceding = journal.Predecessor(request);
                using(var store = new NativeStore(data,journal.History(request.target_id))) {
                    proof = new Posting(store, request, preceding, journal).Execute();
                    uncertain = true;
                    journal.Prepare(proof);
                    store.Commit();
                }
            }
            using (var check = new NativeStore(data)) {
                if (!proof.Matches(check)) {
                    // Only an exact before-image can release the journal lock for other orders.
                    // Keep the operation identity terminal. Never infer authority to replay it.
                    if (proof.NoEffect(check)) journal.MarkNoEffect(proof);
                    throw new Guard("readback_mismatch","unknown");
                }
                journal.Confirm(proof);
            }
            return proof.Result();
        }

        static object Error(string id, string status, string reason)
        {
            return new { operation_id = id, status = uncertain ? "unknown" : status, reason = reason };
        }

        [STAThread]
        static int Main(string[] args)
        {
            Request request = null;
            string id = "";
            object response;
            try {
                request = Parse();
                id = request.operation_id;
                uncertain = request.mode == "verify";
                request.Check();
                if (args.Length!=4 || args[0]!="--data" || args[2]!="--journal")
                    throw new Guard("invalid_request");
                string data = FileGuards.SafePath(args[1]);
                string directory = FileGuards.SafePath(args[3]);
                CheckTarget(data,directory,request);
                string gate = FileGuards.SafePath(Path.Combine(directory,"writer.lock"));
                uncertain = true; // A concurrent owner might be completing this very operation.
                using (var handle = new FileStream(gate,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None)) {
                    uncertain = request.mode == "verify";
                    response = Run(request,data,new Journal(directory));
                }
            }
            catch(Guard e) { response = Error(id, e.Status=="rejected" ? "unavailable" : e.Status,e.Message); }
            catch(OleDbException e) { response = Error(id,"unavailable",NativeStore.Stage+"_"+e.ErrorCode.ToString("X8")+"_"+(e.Errors.Count>0?e.Errors[0].NativeError:0)); }
            catch(Exception e) { response = Error(id,"unavailable",e.GetType().Name); }
            Console.WriteLine(Json.Serialize(response));
            return 0;
        }
    }
}
