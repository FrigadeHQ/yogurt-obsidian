// A stand-in for Yogurt's helper: MCP over stdio, one JSON message a line, with made-up meetings from FAKE_MEETINGS.
// It never contacts Yogurt. FAKE_LOG gets each tool called; FAKE_SCENARIO plays Yogurt closed or with AI apps off.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const scenario = process.env.FAKE_SCENARIO ?? "ok";
if (scenario === "closed") {
  process.stderr.write("Yogurt isn't running, and it couldn't be opened. Open Yogurt, then try again.\n");
  process.exit(1);
}
const meetings = JSON.parse(readFileSync(process.env.FAKE_MEETINGS, "utf8"));
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
const said = (id, text, isError = false) =>
  send(id, { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) });

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === "initialize")
      return send(id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "yogurt", version: "0" } });
    if (method === "tools/list") return send(id, { tools: [{ name: "set_summary" }] });
    if (method !== "tools/call") return send(id, {});
    const { name, arguments: a = {} } = params;
    if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, name + "\n");
    if (scenario === "access-off")
      return said(id, "Yogurt has connecting AI apps turned off. The person can turn it on in Yogurt: Settings, AI apps.", true);
    const one = meetings.find((m) => m.id === a.id);
    const { exported, summary, ...brief } = one ?? {};
    switch (name) {
      case "list_meetings": {
        const older = meetings
          .filter((m) => !a.before || m.start < a.before)
          .sort((x, y) => y.start.localeCompare(x.start))
          .slice(0, a.limit ?? 20)
          .map(({ exported, summary, ...m }) => m);
        return said(id, JSON.stringify(older));
      }
      case "export_meeting":
        return one ? said(id, exported) : said(id, `No meeting with id "${a.id}".`, true);
      case "get_meeting":
        return one ? said(id, JSON.stringify({ ...brief, myNotes: "", summary })) : said(id, `No meeting with id "${a.id}".`, true);
      case "get_audio":
        return said(id, JSON.stringify({ files: one?.audio ?? [] }));
      case "set_summary":
        if (!one || typeof a.markdown !== "string") return said(id, "Invalid summary.", true);
        one.summary = a.markdown;
        writeFileSync(process.env.FAKE_MEETINGS, JSON.stringify(meetings));
        return said(id, "Updated summary.");
      default:
        return said(id, `Yogurt has no tool called ${name}.`, true);
    }
  })
  .on("close", () => process.exit(0));
