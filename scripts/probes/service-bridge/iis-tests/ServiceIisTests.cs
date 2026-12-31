using System;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Pcmrp.BridgeProof;
using Pcmrp.CompanionBridge;

static partial class IisBridgeTests
{
    private static FixtureContext ServiceContext(string path = "/policy", string method = "GET", bool command = false)
    {
        var context = PilotContext(path, method);
        context.Input.Fields["X-PCMRP-Contract"] = "companion-v1";
        if (!command) context.Input.Fields.Remove("X-PCMRP-Command-Id");
        return context;
    }

    private static async Task PostedPolicy()
    {
        var posted = ServiceContext("/posted/api/view", "POST", false);
        posted.User = null;
        posted.Input.Fields["Origin"] = "https://fixture.invalid";
        posted.Input.Fields["Sec-Fetch-Site"] = "same-origin";
        string sent = "";
        var gateway = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (sid, bound, start, write, token) => {
            Check(bound.Method == "POST" && bound.CommandId == "", "posted route must be a read");
            sent = sid + " " + bound.Path;
            await start(PilotHead(), token);
        });
        await gateway.ProcessPosted(posted);
        Check(sent == "auth:signin /posted/current", "visitor read only");
        Console.WriteLine("route POST /posted/current");
        passed++;
        var matrix = ServiceContext("/posted/api/matrix", "POST", false);
        matrix.User = null;
        matrix.Input.Fields["Origin"] = "https://fixture.invalid";
        matrix.Input.Fields["Sec-Fetch-Site"] = "same-origin";
        await gateway.ProcessPosted(matrix);
        Check(sent == "auth:signin /posted/matrix", "matrix visitor cannot use a staff route");
        Console.WriteLine("route POST /posted/matrix");
        passed++;
        foreach (string item in new[] { "site", "origin", "other", "method", "command", "query", "employee", "case",
                                       "session", "authorization", "size", "training", "access", "profile", "outside" })
        {
            sent = "";
            var invalid = ServiceContext(item == "other" ? "/posted/current" : item == "employee"
                ? "/employee/auth/sign-in" : item == "case" ? "/posted/api/View" : item == "training" ? "/training/api/page"
                : item == "access" ? "/users/access" : item == "profile" ? "/profile/status"
                : item == "outside" ? "/lean/sop-post" : "/posted/api/view",
                item == "method" ? "GET" : "POST", item == "command");
            invalid.User = null;
            invalid.Input.Fields["Origin"] = item == "origin" ? "https://other.invalid" : "https://fixture.invalid";
            invalid.Input.Fields["Sec-Fetch-Site"] = item == "site" ? "cross-site" : "same-origin";
            if (item == "session") invalid.Input.Fields["X-Companion-Session"] = new string('A',43);
            if (item == "authorization") invalid.Input.Fields["Authorization"] = "Basic test";
            if (item == "size") invalid.Input.Body = new byte[4097];
            if (item == "query") invalid.Input.Raw += "?preview";
            await gateway.ProcessPosted(invalid);
            Check(sent == "" && invalid.Output.StatusCode >= 400 && invalid.Output.StatusCode < 500, "visitor rejected " + item);
            passed++;
        }
        await ServiceReject(c => { }, 404, "/posted/current", "POST");
        await ServiceReject(c => { }, 404, "/employee/posted/current", "POST");
        await ServiceReject(c => { }, 404, "/posted/matrix", "POST");
        await ServiceReject(c => { }, 404, "/employee/posted/matrix", "POST");
    }

    private static async Task CapturePolicy()
    {
        foreach (var action in new[] { "session", "check", "send", "card", "save-card", "edit-source", "draft-route", "draft-media", "save-draft", "witness", "sign" })
        {
            bool command = action == "send" || action == "save-card" || action == "draft-media" || action == "save-draft" || action == "sign";
            var input = ServiceContext("/capture/api/" + action, "POST", command);
            if (action == "session") input.Input.Body = Encoding.UTF8.GetBytes("{}");
            input.Input.Fields["Origin"] = "https://fixture.invalid";
            input.Input.Fields["Sec-Fetch-Site"] = "same-origin";
            string called = "";
            var gateway = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (sid, bound, start, write, token) => {
                Check(bound.Method == "POST" && bound.CommandId == (command ? CommandId : ""), "capture command binding");
                called = sid + " " + bound.Path;
                await start(PilotHead(), token);
            });
            await gateway.ProcessCapture(input);
            var expected = action == "session" ? "/users/access" : action == "check" ? "/lean/sop-phone"
                : action == "edit-source" ? "/lean/sop-mobile-source"
                : action == "draft-route" ? "/lean/sop-mobile-route" : action == "draft-media" ? "/lean/sop-mobile-upload"
                : action == "save-draft" ? "/lean/sop-mobile-save"
                : action == "witness" ? "/lean/skills-witness-phone" : action == "sign" ? "/lean/skills-sign"
                : action == "card" ? "/lean/kanban-phone" : action == "save-card" ? "/lean/kanban-phone-save" : "/lean/sop-send";
            var employee = (System.Security.Principal.WindowsIdentity)input.User.Identity;
            Check(called == employee.User.Value + " " + expected, "capture scope " + action);
            if (action != "session") Console.WriteLine("route " + (command ? "COMMAND " : "POST ") + expected);
            passed++;
        }
        var never = new IisBridge("fixture.invalid", IisBridge.Surface.Companion,
            (sid, request, start, write, token) => { throw new Exception("invalid capture route forwarded"); });
        foreach (var invalid in new[] { "origin", "other", "site", "user", "command", "no-id", "body", "method", "query",
                                       "supervisor", "draft", "training", "posted", "account", "key", "session", "case", "large",
                                       "raw-cards", "review", "card-command", "save-no-key", "card-session", "card-origin" })
        {
            var path = invalid == "supervisor" ? "/lean/sop-pair" : invalid == "draft" ? "/capture/api/sop-capture"
                : invalid == "raw-cards" ? "/capture/api/cards" : invalid == "review" ? "/capture/api/kanban-review"
                : invalid == "card-command" || invalid == "card-session" || invalid == "card-origin" ? "/capture/api/card"
                : invalid == "save-no-key" ? "/capture/api/save-card"
                : invalid == "training" ? "/training/api/session" : invalid == "posted" ? "/posted/api/view"
                : invalid == "account" ? "/employee/users/access" : invalid == "key" ? "/lean/sop-phone"
                : invalid == "no-id" ? "/capture/api/send" : invalid == "body" ? "/capture/api/session"
                : invalid == "case" ? "/capture/api/Check" : "/capture/api/check";
            var input = ServiceContext(path, invalid == "method" ? "GET" : "POST", invalid == "command" || invalid == "card-command");
            if (invalid != "origin" && invalid != "card-origin")
                input.Input.Fields["Origin"] = invalid == "other" ? "https://other.invalid" : "https://fixture.invalid";
            input.Input.Fields["Sec-Fetch-Site"] = invalid == "site" ? "cross-site" : "same-origin";
            if (invalid == "user") input.User = null;
            if (invalid == "query") input.Input.Raw += "?ticket";
            if (invalid == "body") input.Input.Body = Encoding.UTF8.GetBytes("{\"include_systems\":true}");
            if (invalid == "session" || invalid == "card-session") input.Input.Fields["X-Companion-Session"] = new string('A', 43);
            if (invalid == "large") input.Input.Body = new byte[256 * 1024 + 1];
            await never.ProcessCapture(input);
            Check(input.Output.StatusCode >= 400 && input.Output.StatusCode < 500, "capture rejected " + invalid);
            passed++;
        }
        foreach (var invalid in new[] { "origin", "session", "size", "key", "review-procedure", "procedure", "save-procedure", "sop-upload" })
        {
            var alias = invalid == "origin" || invalid == "session" || invalid == "key" || invalid == "size" ? "save-draft" : invalid;
            var input = ServiceContext("/capture/api/" + alias, "POST", invalid != "key");
            input.Input.Fields["Origin"] = invalid == "origin" ? "https://other.invalid" : "https://fixture.invalid";
            input.Input.Fields["Sec-Fetch-Site"] = "same-origin";
            if (invalid == "session") input.Input.Fields["X-Companion-Session"] = new string('A', 43);
            if (invalid == "size") input.Input.Body = new byte[256 * 1024 + 1];
            await never.ProcessCapture(input);
            Check(input.Output.StatusCode >= 400 && input.Output.StatusCode < 500, "mobile draft rejected " + invalid);
            passed++;
        }
        foreach (var invalid in new[] { "sign-no-key", "read-key", "foreign-origin", "other-window", "desktop-write" })
        {
            var alias = invalid == "read-key" ? "witness" : invalid == "desktop-write" ? "skills-pair" : "sign";
            var input = ServiceContext("/capture/api/" + alias, "POST", invalid != "sign-no-key");
            input.Input.Fields["Origin"] = invalid == "foreign-origin" ? "https://other.invalid" : "https://fixture.invalid";
            input.Input.Fields["Sec-Fetch-Site"] = "same-origin";
            if (invalid == "other-window") input.Input.Fields["X-Companion-Session"] = new string('A', 43);
            await never.ProcessCapture(input);
            Check(input.Output.StatusCode >= 400 && input.Output.StatusCode < 500, "witness rejected " + invalid);
            passed++;
        }
        foreach (var route in new[] { "/lean/sop-phone", "/lean/sop-send", "/lean/kanban-phone", "/lean/kanban-phone-save",
                                      "/lean/sop-mobile-source", "/lean/sop-mobile-route", "/lean/sop-mobile-upload", "/lean/sop-mobile-save",
                                      "/lean/skills-witness-phone", "/lean/skills-sign", "/lean/sop-staff-manual" })
        {
            bool command = route.EndsWith("send", StringComparison.Ordinal) || route.EndsWith("-save", StringComparison.Ordinal)
                || route.EndsWith("-upload", StringComparison.Ordinal) || route == "/lean/skills-sign";
            await ServiceReject(c => { }, 404, route, "POST", command);
            await ServiceReject(c => { }, 404, "/employee" + route, "POST", command);
        }
    }

    private static async Task TrainingPolicy()
    {
        foreach (string action in new[] { "session", "lesson", "manual", "page", "media", "answer", "witness", "signoff" })
        {
            var input = ServiceContext("/training/api/" + action, "POST", action == "answer" || action == "signoff");
            if (action == "session") input.Input.Body = Encoding.UTF8.GetBytes("{}");
            input.Input.Fields["Origin"] = "https://fixture.invalid";
            input.Input.Fields["Sec-Fetch-Site"] = "same-origin";
            string called = "";
            var gateway = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (sid, bound, start, write, token) => {
                bool command = action == "answer" || action == "signoff";
                Check(bound.Method == "POST" && bound.CommandId == (command ? CommandId : ""), "training command binding");
                called = bound.Path;
                await start(PilotHead(), token);
            });
            await gateway.ProcessTraining(input);
            var expected = action == "session" ? "/users/access" : action == "manual" ? "/lean/sop-staff-manual" : "/lean/skills-" +
                (action == "lesson" ? "class" : action == "media" ? "illustration" : action);
            Check(called == expected, "training route " + action);
            if (action == "manual") Console.WriteLine("route POST " + expected);
            passed++;
        }
        var never = new IisBridge("fixture.invalid", IisBridge.Surface.Companion,
            (sid, request, start, write, token) => { throw new Exception("invalid kiosk route forwarded"); });
        foreach (var invalid in new[] { "origin", "other", "site", "no user", "write", "outside", "mixed", "query", "command", "body" })
        {
            var item = ServiceContext(invalid == "outside" ? "/users/access" : invalid == "write"
                ? "/training/api/skills-pass" : invalid == "mixed" ? "/training/api/Lesson" :
                invalid == "body" ? "/training/api/session" : "/training/api/lesson",
                "POST", invalid == "command");
            if (invalid != "origin")
                item.Input.Fields["Origin"] = invalid == "other" ? "https://other.invalid" : "https://fixture.invalid";
            item.Input.Fields["Sec-Fetch-Site"] = invalid == "site" ? "cross-site" : "same-origin";
            if (invalid == "no user") item.User = null;
            if (invalid == "query") item.Input.Raw += "?anything";
            await never.ProcessTraining(item);
            Check(item.Output.StatusCode >= 400 && item.Output.StatusCode < 500, "training rejected " + invalid);
            passed++;
        }
        await ServiceReject(c => c.Input.Fields["Origin"] = "https://fixture.invalid", 400, "/lean/skills-class", "POST");
    }

    private static IisBridge ServiceBridge()
    {
        return new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (sid, bound, start, write, cancellation) => {
            await start(PilotHead(), cancellation);
            byte[] bytes = Encoding.UTF8.GetBytes("{}");
            await write(bytes, bytes.Length, cancellation);
        });
    }

    private static async Task ServiceReject(Action<FixtureContext> arrange, int status, string path = "/policy", string method = "GET", bool command = false)
    {
        var context = ServiceContext(path, method, command);
        arrange(context);
        var bridge = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, (sid, bound, start, write, cancellation) => {
            throw new Exception("Rejected service input crossed identity boundary");
        });
        await bridge.Process(context);
        Check(context.Output.StatusCode == status && context.Output.ContentType == "application/json", "service rejection " + status);
        passed++;
    }

    private static async Task ServicePolicy()
    {
        await TrainingPolicy();
        await CapturePolicy();
        await PostedPolicy();
        await ServiceReject(c => c.User = null, 401);
        await ServiceReject(c => c.User = null, 401, "/employee/inventory/query", "POST");
        await ServiceReject(c => c.Input.Fields["X-Companion-Session"] = "short", 401, "/employee/policy");
        await ServiceReject(c => c.Input.Fields["X-Companion-Session"] = new string('A', 43), 401);
        await ServiceReject(c => c.Input.Fields["X-Companion-Session"] = new string('A', 43), 400, "/employee/auth/sign-in", "POST");
        await ServiceReject(c => { }, 404, "/auth/sign-in", "POST");
        foreach (var companyRoute in new[] { "/auth/request-code", "/auth/use-code", "/auth/company-policy", "/auth/company-start", "/auth/company-finish" })
        {
            await ServiceReject(c => { }, 404, companyRoute, "POST");
            await ServiceReject(c => c.Input.Fields["X-Companion-Session"] = new string('A', 43), 400, "/employee" + companyRoute, "POST");
        }
        foreach (var route in new[] { "/auth/sign-in", "/auth/activate", "/auth/request-code", "/auth/use-code", "/auth/company-policy", "/auth/company-start", "/auth/company-finish", "/auth/change-password", "/auth/sign-out", "/inventory/query", "/events", "/books/pdf-content" })
        {
            bool bootstrap = route == "/auth/sign-in" || route == "/auth/activate"
                || route == "/auth/request-code" || route == "/auth/use-code"
                || route == "/auth/company-policy" || route == "/auth/company-start" || route == "/auth/company-finish";
            var employee = ServiceContext("/employee" + route, route == "/events" ? "GET" : "POST");
            employee.User = null;
            var token = new string('A', 43);
            if (!bootstrap) employee.Input.Fields["X-Companion-Session"] = token;
            bool forwarded = false;
            var gateway = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (subject, bound, start, write, cancellation) => {
                Check(bound.Path == route, "canonical managed route");
                Check(subject == (bootstrap ? "auth:signin" : "session:" + Pcmrp.BridgeSigning.AssertionSigner.BodyHash(Encoding.ASCII.GetBytes(token))),
                    "managed subject bound without sending the bearer token");
                forwarded = true;
                await start(PilotHead(), cancellation);
            });
            await gateway.Process(employee);
            Check(forwarded, "employee route forwarded"); passed++;
            if (route.StartsWith("/auth/", StringComparison.Ordinal))
                Console.WriteLine("route POST " + route);
        }
        await ServiceReject(c => c.Input.Fields["Host"] = "other.invalid", 400);
        await ServiceReject(c => c.Input.Fields["Origin"] = "https://other.invalid", 400);
        await ServiceReject(c => c.Input.Secure = false, 400);
        await ServiceReject(c => c.Input.Fields["X-PCMRP-Contract"] = "pilot-v2", 426);
        await ServiceReject(c => c.Input.Fields.Add("X-PCMRP-Contract", "companion-v1"), 400);
        await ServiceReject(c => c.Input.Fields["Last-Event-ID"] = "1", 400);
        await ServiceReject(c => c.Input.Fields["X-PCMRP-Command-Id"] = CommandId, 400);
        await ServiceReject(c => c.Input.Body = new byte[1], 400);
        await ServiceReject(c => c.Input.Fields["Last-Event-ID"] = "01", 400, "/events");
        await ServiceReject(c => c.Input.Fields["Last-Event-ID"] = "01", 400, "/events/poll");
        await ServiceReject(c => c.Input.Raw = "/%69nventory/query", 400, "/inventory/query", "POST");
        await ServiceReject(c => c.Input.Body = new byte[256 * 1024 + 1], 400, "/inventory/query", "POST");
        await ServiceReject(c => c.Input.Declared = c.Input.Body.Length + 1, 400, "/inventory/query", "POST");
        await ServiceReject(c => c.Input.Fields["X-PCMRP-Command-Id"] = CommandId, 400, "/inventory/query", "POST");
        await ServiceReject(c => c.Input.Fields.Remove("X-PCMRP-Command-Id"), 400, "/policy/part-lead", "POST", true);
        await ServiceReject(c => c.Input.Fields["X-PCMRP-Command-Id"] = CommandId.ToUpperInvariant(), 400, "/policy/part-lead", "POST", true);
        await ServiceReject(c => c.Input.Fields["Transfer-Encoding"] = "chunked", 400, "/inventory/query", "POST");
        await ServiceReject(c => c.Input.MediaType = "application/json; charset=utf-8", 400, "/inventory/query", "POST");
        await ServiceReject(c => { }, 400, "/reports", "POST", true);

        foreach (string route in new[] {
            "GET /policy", "GET /events", "GET /events/poll", "POST /inventory/query", "POST /inventory/detail", "POST /inventory/assemblies",
            "POST /agent-tools/connect", "POST /agent-tools/connections", "POST /agent-tools/read",
            "POST /agent-tools/revoke",
            "POST /dispatch/action", "POST /dispatch/job", "POST /dispatch/preview",
            "POST /dispatch/queue", "POST /dispatch/receipt", "POST /dispatch/release",
            "POST /dispatch/sources",
            "POST /documents/approve", "POST /documents/content", "POST /documents/detail",
            "POST /documents/list", "POST /documents/pin", "POST /documents/upload",
            "POST /documents/withdraw",
            "POST /forms/approve", "POST /forms/detail", "POST /forms/issue",
            "POST /forms/list", "POST /forms/respond", "POST /forms/withdraw",
            "POST /inventory/count-reviews", "POST /inventory/lot-trace", "POST /inventory/policy-preview",
            "POST /inventory/recount",
            "POST /lean/assess", "POST /lean/cards", "POST /lean/confirm-labels",
            "POST /lean/kanban-bulk", "POST /lean/kanban-desk", "POST /lean/kanban-review", "POST /lean/kanban-settings",
                "POST /lean/kanban-reorder", "POST /lean/kanban-reorder-send",
            "POST /lean/procedure", "POST /lean/procedure-log", "POST /lean/procedures",
            "POST /lean/record-procedure", "POST /lean/refill", "POST /lean/resolve-record",
            "POST /lean/review-procedure", "POST /lean/save-cards", "POST /lean/save-procedure",
            "POST /lean/sop-organize",
            "POST /lean/save-target", "POST /lean/skill-history", "POST /lean/skills",
            "POST /lean/sop-media", "POST /lean/sop-reviewers", "POST /lean/sop-requests", "POST /lean/sop-word",
            "POST /lean/sop-insights",
            "POST /lean/sop-impact",
            "POST /lean/sop-lifecycle",
            "POST /lean/sop-access",
            "POST /lean/sop-site-team",
            "POST /lean/sop-posts",
            "POST /lean/sop-feedback-policy",
            "POST /lean/sop-brand",
            "POST /lean/sop-capture",
            "POST /lean/sop-my-feedback",
            "POST /lean/sop-upload", "POST /lean/sop-start", "POST /lean/sop-request", "POST /lean/sop-decide", "POST /lean/sop-assign",
            "POST /lean/sop-set-access",
            "POST /lean/sop-set-site-team",
            "POST /lean/sop-set-archived",
            "POST /lean/sop-post",
            "POST /lean/sop-set-feedback",
            "POST /lean/sop-set-brand",
            "POST /lean/sop-pair",
            "POST /lean/sop-approval-pdfs",
            "POST /lean/sop-protected-pdf",
            "POST /lean/sop-copy", "POST /lean/sop-copies",
            "POST /lean/sop-issue", "POST /lean/sop-placement",
            "POST /lean/task-board", "POST /lean/task-detail", "POST /lean/task-options",
            "POST /lean/task-alerts",
            "POST /lean/task-assign", "POST /lean/task-change", "POST /lean/task-start", "POST /lean/task-submit",
            "POST /lean/task-set-alerts",
            "POST /lean/skills-assign",
            "POST /lean/skills-assignment",
            "POST /lean/skills-passes",
            "POST /lean/skills-boards",
            "POST /lean/skills-witness",
            "POST /lean/skills-witness-desk",
            "POST /lean/skills-class",
            "POST /lean/skills-page",
            "POST /lean/skills-illustration",
            "POST /lean/skills-file",
            "POST /lean/skills-check",
            "POST /lean/skills-course",
            "POST /lean/skills-courses",
            "POST /lean/skills-goal",
            "POST /lean/skills-group",
            "POST /lean/skills-matrix",
            "POST /lean/skills-pass",
            "POST /lean/skills-board",
            "POST /lean/skills-item",
            "POST /lean/skills-library",
            "POST /lean/skills-register",
            "POST /lean/skills-definition",
            "POST /lean/skills-record",
            "POST /lean/skills-session",
            "POST /lean/skills-signoff",
            "POST /lean/skills-pair",
            "POST /lean/skills-answer",
            "POST /lean/skills-upload",
            "POST /lean/skills-mine",
            "POST /lean/skills-observation",
            "POST /lean/skills-people",
            "POST /lean/skills-plan",
            "POST /lean/skills-queue",
            "POST /lean/skills-report",
            "POST /lean/skills-roster",
            "POST /lean/skills-sessions",
            "POST /lean/skills-matrices",
            "POST /lean/skills-slips",
            "POST /lean/skills-submit",
            "POST /library/content", "POST /library/query", "POST /library/status",
            "POST /schedule/command", "POST /schedule/list", "POST /schedule/open",
            "POST /schedule/preview", "POST /schedule/sources",
            "POST /users/configure-systems", "POST /users/configure-catalog", "POST /users/create-managed", "POST /users/reset-password",
            "POST /users/requests", "POST /users/decide-request",
            "POST /users/systems",
            "POST /workspace/lookup",
            "POST /inventory/components",
            "POST /inventory/work-order-components",
            "POST /inventory/supply-preview",
            "POST /inventory/plan-review",
            "POST /sales-orders/search", "POST /users/access", "POST /users/list", "POST /users/search-accounts", "POST /users/save",
            "POST /profile/status",
            "POST /suggestions/list", "POST /suggestions/submit",
            "POST /inventory/plan-action",
            "POST /suggestions/mine", "POST /suggestions/review", "POST /users/navigation",
            "POST /profile/change",
            "POST /profile/require-mfa",
            "POST /users/language",
            "POST /operations/recovery",
            "POST /operations/readiness",
            "POST /operations/trace",
            "POST /operations/binder-history", "POST /operations/binder-check",
            "POST /picking/jobs", "POST /picking/sheet", "POST /picking/command",
            "POST /engineering/bom/open", "POST /engineering/bom/save",
            "POST /engineering/bom/workspace", "POST /engineering/bom/analysis", "POST /engineering/bom/command",
            "POST /quotes/list", "POST /quotes/detail", "POST /quotes/create", "POST /quotes/create-batch", "POST /quotes/reply", "POST /quotes/reply-batch",
            "POST /purchase-orders/list", "POST /purchase-orders/detail", "POST /purchase-orders/report", "POST /purchase-orders/save", "POST /purchase-orders/command",
            "POST /purchase-orders/promise-score",
            "POST /sales/orders", "POST /sales/customers", "POST /sales/save-customer",
            "POST /sales/source", "POST /sales/parts", "POST /sales/list", "POST /sales/detail", "POST /sales/report", "POST /sales/change",
            "POST /lead-times/query", "POST /lead-times/history", "POST /lead-times/review",
            "POST /inventory/filters", "POST /inventory/where-used", "POST /policy/classifications",
            "POST /policy/part-lead", "POST /policy/type-default", "POST /policy/part-types/create",
            "POST /policy/part-types/update", "POST /policy/part-types/delete", "POST /reports/prepare", "POST /reports/status",
            "POST /reports/table", "POST /reports/generate", "POST /reports/job-status", "POST /reports/pdf-content",
            "POST /work-orders/bom", "POST /work-orders/prepare", "POST /work-orders/generate", "POST /work-orders/job-status", "POST /work-orders/pdf-content",
            "POST /books/prepare", "POST /books/generate", "POST /books/job-status", "POST /books/pdf-content",
            "POST /books/print-claim"
        })
        {
            string[] parts = route.Split(' ');
            bool command = parts[0] == "POST" && (parts[1].StartsWith("/policy/", StringComparison.Ordinal)
                || parts[1] == "/agent-tools/connect"
                || parts[1] == "/agent-tools/revoke"
                || parts[1] == "/dispatch/action"
                || parts[1] == "/dispatch/release"
                || parts[1] == "/documents/approve"
                || parts[1] == "/documents/pin"
                || parts[1] == "/documents/upload"
                || parts[1] == "/documents/withdraw"
                || parts[1] == "/forms/approve"
                || parts[1] == "/forms/issue"
                || parts[1] == "/forms/respond"
                || parts[1] == "/forms/withdraw"
                || parts[1] == "/inventory/recount"
                || parts[1] == "/lean/assess"
                || parts[1] == "/lean/task-assign"
                || parts[1] == "/lean/task-set-alerts"
                || parts[1] == "/lean/task-change"
                || parts[1] == "/lean/task-start"
                || parts[1] == "/lean/task-submit"
                || parts[1] == "/lean/skills-people"
                || parts[1] == "/lean/skills-course"
                || parts[1] == "/lean/skills-assign"
                || parts[1] == "/lean/skills-group"
                || parts[1] == "/lean/skills-matrix"
                || parts[1] == "/lean/skills-pass"
                || parts[1] == "/lean/skills-board"
                || parts[1] == "/lean/skills-item"
                || parts[1] == "/lean/skills-definition"
                || parts[1] == "/lean/skills-record"
                || parts[1] == "/lean/skills-session"
                || parts[1] == "/lean/skills-signoff"
                || parts[1] == "/lean/skills-pair"
                || parts[1] == "/lean/skills-answer"
                || parts[1] == "/lean/skills-upload"
                || parts[1] == "/lean/skills-observation"
                || parts[1] == "/lean/skills-submit"
                || parts[1] == "/lean/skills-check"
                || parts[1] == "/lean/skills-goal"
                || parts[1] == "/lean/confirm-labels"
                || parts[1] == "/lean/kanban-bulk"
                || parts[1] == "/lean/kanban-review"
                || parts[1] == "/lean/kanban-settings"
                || parts[1] == "/lean/kanban-reorder-send"
                || parts[1] == "/lean/record-procedure"
                || parts[1] == "/lean/refill"
                || parts[1] == "/lean/resolve-record"
                || parts[1] == "/lean/review-procedure"
                || parts[1] == "/lean/save-cards"
                || parts[1] == "/lean/save-procedure"
                || parts[1] == "/lean/sop-organize"
                || parts[1] == "/lean/save-target"
                || parts[1] == "/lean/sop-upload"
                || parts[1] == "/lean/sop-start"
                || parts[1] == "/lean/sop-request"
                || parts[1] == "/lean/sop-decide"
                || parts[1] == "/lean/sop-assign"
                || parts[1] == "/lean/sop-set-access"
                || parts[1] == "/lean/sop-set-site-team"
                || parts[1] == "/lean/sop-set-archived"
                || parts[1] == "/lean/sop-post"
                || parts[1] == "/lean/sop-set-feedback"
                || parts[1] == "/lean/sop-set-brand"
                || parts[1] == "/lean/sop-pair"
                || parts[1] == "/lean/sop-issue"
                || parts[1] == "/lean/sop-placement"
                || parts[1] == "/schedule/command"
                || parts[1] == "/users/configure-systems"
                || parts[1] == "/users/configure-catalog"
                || parts[1] == "/users/create-managed"
                || parts[1] == "/users/reset-password"
                || parts[1] == "/users/decide-request"
                || parts[1] == "/suggestions/review" || parts[1] == "/users/navigation"
                || parts[1] == "/profile/change"
                || parts[1] == "/profile/require-mfa"
                || parts[1] == "/users/language"
                || parts[1] == "/users/save" || parts[1] == "/suggestions/submit" || parts[1] == "/reports/prepare" || parts[1] == "/reports/table" || parts[1] == "/reports/generate"
                || parts[1] == "/inventory/plan-action"
                || parts[1] == "/engineering/bom/save" || parts[1] == "/engineering/bom/command" || parts[1] == "/quotes/create" || parts[1] == "/quotes/create-batch" || parts[1] == "/quotes/reply" || parts[1] == "/quotes/reply-batch"
                || parts[1] == "/purchase-orders/save" || parts[1] == "/purchase-orders/command"
                || parts[1] == "/operations/binder-check"
                || parts[1] == "/sales/change"
                || parts[1] == "/sales/save-customer"
                || parts[1] == "/picking/command"
                || parts[1] == "/lead-times/review"
                || parts[1] == "/work-orders/bom" || parts[1] == "/work-orders/prepare" || parts[1] == "/work-orders/generate"
                || parts[1] == "/books/prepare" || parts[1] == "/books/generate" || parts[1] == "/books/print-claim");
            var context = ServiceContext(parts[1], parts[0], command);
            bool hasCursor = parts[1] == "/events" || parts[1] == "/events/poll";
            if (hasCursor) context.Input.Fields["Last-Event-ID"] = "9223372036854775807";
            foreach (string name in new[] { "Authorization", "X-Windows-Sid", "X-PCMRP-Role", "X-PCMRP-Assertion", "Forwarded" })
                context.Input.Fields[name] = "forged";
            bool called = false;
            var bridge = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, (sid, bound, start, write, cancellation) => {
                Check(bound is ServiceRequest && sid == person.User.Value, "explicit service surface and Windows SID");
                Check(bound.Method == parts[0] && bound.Path == parts[1] && bound.Contract == "companion-v1"
                    && bound.CommandId == (command ? CommandId : "")
                    && bound.Cursor == (hasCursor ? "9223372036854775807" : "")
                    && Convert.ToBase64String(bound.CopyBody()) == Convert.ToBase64String(context.Input.Body), "exact service bindings");
                called = true;
                return start(PilotHead(), cancellation);
            });
            await bridge.Process(context);
            Check(called && context.Output.StatusCode == 200, "service route delivered");
            Console.WriteLine("route " + (command ? "COMMAND" : parts[0]) + " " + parts[1]);
            passed++;
        }
        var boundary = ServiceContext("/inventory/query", "POST");
        boundary.Input.Body = new byte[256 * 1024];
        await ServiceBridge().Process(boundary);
        Check(boundary.Output.StatusCode == 200, "service exact body bound");
        passed++;

        var release = new TaskCompletionSource<bool>();
        var concurrent = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (sid, bound, start, write, cancellation) => {
            if (bound.Path == "/events") await release.Task;
            await start(PilotHead(), cancellation);
        });
        Task first = concurrent.Process(ServiceContext("/events"));
        Task second = concurrent.Process(ServiceContext("/events"));
        var excess = ServiceContext("/events");
        await concurrent.Process(excess);
        Check(excess.Output.StatusCode == 503 && !first.IsCompleted && !second.IsCompleted, "service stream capacity");
        var lookup = ServiceContext("/inventory/query", "POST");
        await concurrent.Process(lookup);
        Check(lookup.Output.StatusCode == 200, "Inventory reads independent of streams");
        release.SetResult(true);
        await Task.WhenAll(first, second);
        passed++;

        await ShortServiceBurst();
        passed++;
        await HeldPlanningView();
        await FullPlanningQueue();
        passed++;
        await FreshSignIns();
        passed++;

        var releaseFiles = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var files = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (sid, bound, start, write, cancellation) => {
            if (bound.Path == "/reports/pdf-content" || bound.Path == "/work-orders/pdf-content" || bound.Path == "/books/pdf-content") await releaseFiles.Task;
            await start(PilotHead(), cancellation);
        });
        Task firstFile = files.Process(ServiceContext("/reports/pdf-content", "POST"));
        Task secondFile = files.Process(ServiceContext("/books/pdf-content", "POST"));
        try
        {
            var thirdFile = ServiceContext("/work-orders/pdf-content", "POST");
            Task thirdAttempt = files.Process(thirdFile);
            Check(await Task.WhenAny(thirdAttempt, Task.Delay(2000)) == thirdAttempt,
                "mixed document originals share two slots and reject excess promptly");
            await thirdAttempt;
            Check(thirdFile.Output.StatusCode == 503 && !firstFile.IsCompleted && !secondFile.IsCompleted,
                "two original reads retain their bounded slots");
            foreach (string path in new[] { "/inventory/query", "/reports/job-status", "/work-orders/job-status", "/books/job-status" })
            {
                var independent = ServiceContext(path, "POST");
                await files.Process(independent);
                Check(independent.Output.StatusCode == 200, "ordinary service reads remain independent of original reads");
            }
        }
        finally
        {
            releaseFiles.TrySetResult(true);
            await Task.WhenAll(firstFile, secondFile);
        }
        passed++;
    }

    private static async Task FreshSignIns()
    {
        int passwordsChecked = 0;
        var release = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var gateway = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (sid, bound, start, write, cancellation) => {
            if (bound.Path == "/auth/sign-in")
            {
                Interlocked.Increment(ref passwordsChecked);
                await release.Task;
            }
            await start(PilotHead(), cancellation);
        });
        Func<FixtureContext> signIn = () => ServiceContext("/employee/auth/sign-in", "POST");
        var active = new[] { gateway.Process(signIn()), gateway.Process(signIn()) };
        try
        {
            var busy = signIn();
            await gateway.Process(busy);
            Check(busy.Output.StatusCode == 503 && passwordsChecked == 2 &&
                Encoding.UTF8.GetString(busy.Output.Bytes.ToArray()) == "{\"error\":\"sign_in_busy\"}",
                "a third sign-in is explicitly refused before forwarding");
            var inventory = ServiceContext("/inventory/query", "POST");
            await gateway.Process(inventory);
            Check(inventory.Output.StatusCode == 200, "employee password checks preserve interactive capacity");
        }
        finally
        {
            release.SetResult(true);
            await Task.WhenAll(active);
        }
        var admitted = signIn();
        await gateway.Process(admitted);
        Check(admitted.Output.StatusCode == 200 && passwordsChecked == 3, "fresh sign-in slots return");
    }

    private static async Task HeldPlanningView()
    {
        var release = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        int forwarded = 0;
        var gateway = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (sid, bound, start, write, cancellation) => {
            if (bound.Path.StartsWith("/inventory/", StringComparison.Ordinal) || bound.Path == "/sales-orders/search")
            {
                Interlocked.Increment(ref forwarded);
                await release.Task;
            }
            await start(PilotHead(), cancellation);
        });
        var reads = new[] {
            ServiceContext("/inventory/query", "POST"),
            ServiceContext("/sales-orders/search", "POST"),
            ServiceContext("/employee/inventory/query", "POST"),
            ServiceContext("/inventory/detail", "POST"),
            ServiceContext("/inventory/assemblies", "POST"),
        };
        reads[2].Input.Fields["X-Companion-Session"] = new string('A', 43);
        var requests = reads.Select(context => gateway.Process(context)).ToArray();
        try
        {
            foreach (var other in new[] {
                ServiceContext("/users/access", "POST"),
                ServiceContext("/events/poll"),
                ServiceContext("/engineering/bom/open", "POST"),
            })
            {
                await gateway.Process(other);
                Check(other.Output.StatusCode == 200, "an unrelated employee can work during a planning calculation");
            }
            Check(forwarded == 4 && requests.All(task => !task.IsCompleted), "planning readers share four positions");
        }
        finally
        {
            release.SetResult(true);
            await Task.WhenAll(requests);
        }
        Check(forwarded == 5 && reads.All(context => context.Output.StatusCode == 200),
            "waiting planning reads finish once");
    }

    private static async Task FullPlanningQueue()
    {
        var release = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        int forwarded = 0;
        var gateway = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (sid, bound, start, write, cancellation) => {
            Interlocked.Increment(ref forwarded);
            await release.Task;
            await start(PilotHead(), cancellation);
        });
        Func<FixtureContext> plan = () => ServiceContext("/inventory/query", "POST");
        var contexts = Enumerable.Range(0, 27).Select(i => plan()).ToList();
        using (var disconnect = new CancellationTokenSource())
        {
            contexts[26].Output.Cancellation = disconnect.Token;
            var requests = contexts.Select(context => gateway.Process(context)).ToList();
            try
            {
                Check(forwarded == 4 && requests.All(task => !task.IsCompleted), "four planning readers work and 23 wait");
                var full = plan();
                await gateway.Process(full);
                Check(full.Output.StatusCode == 503 && full.Output.Headers["X-Companion-Pressure"] == "gateway-short-full",
                    "planning demand cannot fill the remaining queue places");
                for (int n = 0; n < 3; n++)
                {
                    var poll = ServiceContext("/events/poll");
                    contexts.Add(poll);
                    requests.Add(gateway.Process(poll));
                }
                Check(forwarded == 5 && requests.All(task => !task.IsCompleted), "other routes retain one slot and two queue places");
                var excess = ServiceContext("/events/poll");
                await gateway.Process(excess);
                Check(excess.Output.StatusCode == 503, "the two waiting groups still have one overall limit");
                disconnect.Cancel();
                await requests[26];
                Check(contexts[26].Output.Closed && forwarded == 5, "a cancelled waiter never reaches the backend");
                var next = plan();
                contexts.Add(next);
                requests.Add(gateway.Process(next));
                Check(!requests.Last().IsCompleted, "cancellation returns both queue permits");
            }
            finally
            {
                release.SetResult(true);
                await Task.WhenAll(requests);
            }
            Check(forwarded == 30 && contexts.Where((context, index) => index != 26).All(c => c.Output.StatusCode == 200),
                "all remaining readers are forwarded exactly once");
        }
    }

    private static async Task ShortServiceBurst()
    {
        var release = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        int forwarded = 0;
        var gateway = new IisBridge("fixture.invalid", IisBridge.Surface.Companion, async (sid, bound, start, write, cancellation) => {
            Interlocked.Increment(ref forwarded);
            await release.Task;
            await start(PilotHead(), cancellation);
        });
        var accepted = Enumerable.Range(0, 30).Select(i => ServiceContext("/events/poll")).ToArray();
        var requests = accepted.Select(context => gateway.Process(context)).ToArray();
        Check(forwarded == 5 && requests.All(task => !task.IsCompleted), "five short requests execute, 25 wait");
        var excess = ServiceContext("/events/poll");
        await gateway.Process(excess);
        Check(excess.Output.StatusCode == 503 && excess.Output.Headers["X-Companion-Pressure"] == "gateway-short-full" &&
            excess.Output.Headers["Server-Timing"].StartsWith("gateway-queue;dur=", StringComparison.Ordinal),
            "queue overflow identifies pressure before dispatch");
        release.SetResult(true);
        await Task.WhenAll(requests);
        Check(forwarded == 30 && accepted.All(context => context.Output.StatusCode == 200 &&
            context.Output.Headers["Server-Timing"].StartsWith("gateway-queue;dur=", StringComparison.Ordinal)),
            "accepted requests finish once and expose admission wait time");
    }
}
