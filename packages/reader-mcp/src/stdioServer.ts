import * as NodeReadline from "node:readline";
import { callReaderTool, type ReaderContext } from "./handlers.ts";
import { acceptsInput, readerTools } from "./tools.ts";
import { record } from "./workspace.ts";

export async function serveReaderStdio(
  ctx: ReaderContext,
  input = process.stdin,
  output = process.stdout,
) {
  const tools = readerTools(ctx.permissionMode);
  let initialized = false;
  function dispatch(line: string) {
    const error = (id: unknown, code: number, message: string) => ({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    });
    let req: unknown;
    try {
      req = JSON.parse(line);
    } catch {
      return error(null, -32700, "Parse error");
    }
    if (
      !record(req) ||
      req.jsonrpc !== "2.0" ||
      typeof req.method !== "string" ||
      ("id" in req && typeof req.id !== "number" && typeof req.id !== "string")
    )
      return error(null, -32600, "Invalid Request");
    if (!("id" in req)) return;
    const { id, method, params = {} } = req;
    if (!record(params)) return error(id, -32602, "Invalid params");
    let result: unknown;
    if (method === "initialize") {
      if (typeof params.protocolVersion !== "string")
        return error(id, -32602, "Missing protocol version");
      const protocols = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
      result = {
        protocolVersion: protocols.includes(params.protocolVersion)
          ? params.protocolVersion
          : protocols[0],
        capabilities: { tools: {} },
        serverInfo: { name: "taskforge-reader", version: "0.1.0" },
      };
      initialized = true;
    } else if (method === "ping") result = {};
    else if (!initialized) return error(id, -32002, "Initialize the server first");
    else if (method === "tools/list") result = { tools };
    else if (method === "tools/call") {
      const args = params.arguments ?? {};
      const tool = tools.find((t) => t.name === params.name);
      if (!tool || !record(args)) return error(id, -32602, "Invalid tool call");
      try {
        if (!acceptsInput(tool.inputSchema, args))
          throw new TypeError("Invalid arguments for " + tool.name);
        const value = callReaderTool(ctx, tool.name, args);
        result = { content: [{ type: "text", text: JSON.stringify(value) }] };
        if (Buffer.byteLength(JSON.stringify(result)) > 8000)
          throw new Error("Result exceeds inline byte budget");
      } catch (e) {
        result = {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: e instanceof Error ? e.message.slice(0, 400) : "Tool failed",
              }),
            },
          ],
        };
      }
    } else return error(id, -32601, "Method not found");
    return { jsonrpc: "2.0", id, result };
  }
  for await (const line of NodeReadline.createInterface({ input, crlfDelay: Infinity })) {
    const response = dispatch(line);
    if (response && !output.write(JSON.stringify(response) + "\n"))
      await new Promise<void>((resolve) => output.once("drain", resolve));
  }
}
