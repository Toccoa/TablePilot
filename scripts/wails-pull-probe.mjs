// Instrument the pinned dependency in a per-run copy, leaving the module cache intact.
import fs from "node:fs";
import path from "node:path";

const [moduleDir] = process.argv.slice(2);
if (!moduleDir || !path.basename(moduleDir).startsWith("wails-probe-"))
  throw Error("Pass a private copied module directory");
function overlay(file, edit) {
  const original = path.join(moduleDir, file);
  let text = fs.readFileSync(original, "utf8");
  edit((from, to) => {
    const index = text.indexOf(from);
    if (index < 0 || text.indexOf(from, index + from.length) >= 0)
      throw Error(
        "Wails overlay anchor changed: " + file + " " + from.slice(0, 70),
      );
    text = text.slice(0, index) + to + text.slice(index + from.length);
  });
  fs.chmodSync(original, 0o600);
  fs.writeFileSync(original, text);
}
const stamp = "time.Now().UnixMilli()";
overlay("pkg/application/transport_http.go", (sub) => {
  sub("import (", 'import (\n "fmt"');
  sub(
    "resp, err := t.messageProcessor.HandleRuntimeCallWithIDs(r.Context(), &RuntimeRequest{",
    `ctx := r.Context()
  var call struct { Method string \`json:"methodName"\`; ID string \`json:"call-id"\` }
  var trace *smokePullTrace
  if *body.Object == callRequest && json.Unmarshal(body.Args, &call) == nil &&
    (call.Method == "tablepilot/internal/desktop.Service.Next" || call.Method == "tablepilot/internal/desktop.Service.PullConsole") {
    trace = &smokePullTrace{}
    ctx = context.WithValue(ctx, smokePullKey{}, trace)
    rw.Header().Set("X-TablePilot-Smoke-Call", call.ID)
  }
  resp, err := t.messageProcessor.HandleRuntimeCallWithIDs(ctx, &RuntimeRequest{`,
  );
  sub("t.json(rw, resp)", "t.json(rw, resp, trace)");
  sub(
    "func (t *HTTPTransport) json(rw http.ResponseWriter, data any) {",
    `type smokePullKey struct{}
type smokePullTrace struct { LogStart, LogEnd int64 }

func (t *HTTPTransport) json(rw http.ResponseWriter, data any, trace *smokePullTrace) {
  encodedStart := int64(0)
  headerStart := ${stamp}`,
  );
  sub(
    "// convert data to json",
    "encodedStart = " + stamp + "\n // convert data to json",
  );
  sub(
    "_, err = rw.Write(jsonPayload)",
    `encodedEnd := ${stamp}
  _, err = rw.Write(jsonPayload)
  if trace != nil {
    // Headers are already sent. The writer uses this as Go-side scratch data.
    rw.Header().Set("X-TablePilot-Smoke-Times", fmt.Sprintf("%d %d %d %d %d %d %d",
      trace.LogStart, trace.LogEnd, headerStart, encodedStart, encodedEnd, ${stamp}, len(jsonPayload)))
  }`,
  );
});
overlay("pkg/application/messageprocessor_call.go", (sub) => {
  sub("import (", 'import (\n "time"');
  sub(
    "jsonResult, _ = json.Marshal(result)",
    `trace, _ := ctx.Value(smokePullKey{}).(*smokePullTrace)
      if trace != nil { trace.LogStart = ${stamp} }
      jsonResult, _ = json.Marshal(result)
      if trace != nil { trace.LogEnd = ${stamp} }`,
  );
});
overlay("internal/assetserver/webview/responsewriter_darwin.go", (sub) => {
  sub("import (", 'import (\n "fmt"\n "time"');
  sub(
    "\tC.URLSchemeTaskDidFinish(rw.r.task)",
    `callID := rw.Header().Get("X-TablePilot-Smoke-Call")
    if callID != "" {
      begin := ${stamp}
      defer func() {
        fmt.Printf("Wails pull %s %s %d %d\\n", callID, rw.Header().Get("X-TablePilot-Smoke-Times"), begin, ${stamp})
      }()
    }
    C.URLSchemeTaskDidFinish(rw.r.task)`,
  );
});
