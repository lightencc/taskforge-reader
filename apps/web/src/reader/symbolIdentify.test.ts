import { describe, expect, it } from "vite-plus/test";
import { identifySymbol, identifySymbolInLineRange } from "./symbolIdentify";

const GO_SAMPLE = [
  "package main",
  "",
  "// listen binds an available port starting at port.",
  "func listen(port int) (net.Listener, int, error) {",
  "    return nil, port, nil",
  "}",
  "",
  "// listenDaemon binds 127.0.0.1:port strictly (never drifting to port+1),",
  "// retrying briefly so a restart doesn't fail on a transient bind race.",
  "func listenDaemon(port int, retryFor time.Duration) (net.Listener, error) {",
  '    addr := "127.0.0.1:" + strconv.Itoa(port)',
  '    return net.Listen("tcp", addr)',
  "}",
].join("\n");

const CPP_SAMPLE = [
  "bool",
  "CheckDataInfo::CaliSlopeAndIntercept(std::list<SliceInfo*>& sliceInfoList)",
  "{",
  "    for (auto it = sliceInfoList.begin(); it != sliceInfoList.end(); ++it) {",
  "        GetSliceMaxMinValue(*it);",
  "    }",
  "    return true;",
  "}",
].join("\n");

describe("symbolIdentify", () => {
  it("recognizes a single selected identifier token", () => {
    const line = "CheckDataInfo::CaliSlopeAndIntercept(std::list<SliceInfo*>& sliceInfoList)";
    const startCol = line.indexOf("CaliSlopeAndIntercept");
    const hit = identifySymbol(
      CPP_SAMPLE,
      {
        start: { line: 1, character: startCol },
        end: { line: 1, character: startCol + "CaliSlopeAndIntercept".length },
      },
      false,
    );
    expect(hit).toEqual({
      line: 2,
      column: startCol + 1,
      name: "CaliSlopeAndIntercept",
    });
  });

  it("recognizes the declared symbol when selecting an entire multi-line Go function block", () => {
    const hit = identifySymbol(
      GO_SAMPLE,
      {
        start: { line: 7, character: 0 },
        end: { line: 12, character: 1 },
      },
      false,
    );
    expect(hit?.name).toBe("listenDaemon");
    expect(hit?.line).toBe(10);
    expect(hit?.column).toBe(6);
    expect(hit?.selectionStartLine).toBe(8);
    expect(hit?.selectionEndLine).toBe(13);
  });

  it("handles reversed drag selections and qualified C++ method headers", () => {
    const hit = identifySymbol(
      CPP_SAMPLE,
      {
        start: { line: 1, character: 45 },
        end: { line: 1, character: 0 },
      },
      false,
    );
    expect(hit?.name).toBe("CaliSlopeAndIntercept");
    expect(hit?.line).toBe(2);
  });

  it("falls back to enclosing declaration when selecting lines inside a function body", () => {
    const hit = identifySymbolInLineRange(GO_SAMPLE, 11, 12);
    expect(hit?.name).toBe("listenDaemon");
    expect(hit?.line).toBe(10);
    expect(hit?.selectionStartLine).toBe(11);
    expect(hit?.selectionEndLine).toBe(12);
  });

  it("resolves declaration symbol when right-clicking a declaration keyword", () => {
    const hit = identifySymbol(
      GO_SAMPLE,
      {
        start: { line: 9, character: 1 },
        end: { line: 9, character: 1 },
      },
      true,
    );
    expect(hit).toEqual({
      line: 10,
      column: 6,
      name: "listenDaemon",
    });
  });
});
