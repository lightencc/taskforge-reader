import { expect, it } from "vite-plus/test";
import { tracePoints } from "./Trace.logic";

it("isolates both sides of the chosen condition, ignoring comments, strings and later statements", () => {
  const points = tracePoints(
    "src/order.ts",
    `/* if (fake) {
    state = "never";
  } */
const example = "if (fake) { state = 'ignored'; }";
export function approve(order: Order) {
  if (
    order.status === "draft"
  ) {
    order.status = "ready"; // } else { reject()
    emit("ready", order);
  } else { return false; }
  order.status = "after";
}`,
  );
  const tests = points.filter((p) => p.kind === "if");
  expect(tests).toHaveLength(1);
  expect(tests[0]).toMatchObject({
    line: 6,
    code: 'order.status === "draft"',
    owner: { line: 5, code: "approve" },
    choices: [
      {
        evidence: [
          { kind: "write", line: 9, code: 'order.status = "ready"' },
          { kind: "call", line: 10 },
        ],
      },
      { evidence: [{ kind: "return", line: 11, code: "return false" }] },
    ],
  });
});

it("keeps nested choices and callback bodies separate and avoids inferring an else from source order", () => {
  const points = tracePoints(
    "buttons.tsx",
    `const onStart = useCallback(() => {
  if (!ready) return;
  if (enabled) {
    setTimeout(() => { state.phase = "later"; }, 50);
    if (valid) save();
  } else {
    setError(true);
  }
}, [ready]);`,
  );
  const tests = points.filter((p) => p.kind === "if");
  expect(tests.map((p) => p.code)).toEqual(["!ready", "enabled", "valid"]);
  expect(tests[0]?.choices[1]).toEqual({ line: 2, code: "", evidence: [] });
  expect(tests[1]?.choices[0]?.evidence).toEqual([
    { kind: "condition", line: 5, code: "if (valid)" },
  ]);
  expect(tests[1]?.choices[1]?.evidence).toEqual([
    { kind: "call", line: 7, code: "setError(true)" },
  ]);
  expect(tests[2]?.choices[0]?.evidence[0]?.code).toBe("save()");
});

it("follows the immediate fallback after a guard without swallowing unrelated writes", () => {
  const guards = tracePoints(
    "checkout.ts",
    `function submit(status:string) {
   if(status==="paid") return "confirmed";
   return "pending";
 }
 function audit(){
   if(ready) log();
   return false;
 }`,
  ).filter((p) => p.kind === "if");
  expect(guards[0]?.choices[1]?.evidence).toEqual([
    { kind: "return", line: 3, code: 'return "pending"' },
  ]);
  expect(guards[1]?.choices[1]?.evidence).toEqual([]);
});

it("separates reducer events and preserves the returned state for each case", () => {
  const choices = tracePoints(
    "reducer.js",
    `switch(action.type) {
case "start": return { ...state, running: true };
case "stop": {
  dispatch("stopped");
  return { ...state, running: false };
}
default: return state;
}`,
  )[0]?.choices;
  expect(choices?.map((c) => [c.code, c.line, c.evidence.map((item) => item.code)])).toEqual([
    ['"start"', 2, ["return { ...state, running: true }"]],
    ['"stop"', 3, ['dispatch("stopped")', "return { ...state, running: false }"]],
    ["default", 7, ["return state"]],
  ]);
});

it("uses indentation in Python, excludes the next function and ignores examples in prose", () => {
  const source = `def start(job):
    if job.ready:
        job.started = True
    else:
        raise ValueError("invalid")
def other():
    job.started = False`;
  const point = tracePoints("job.py", source).find((p) => p.kind === "if");
  expect(point?.choices.map((c) => c.evidence.map((e) => e.line))).toEqual([[3], [5]]);
  expect(tracePoints("README.md", source)).toEqual([]);
  expect(tracePoints("empty.ts", "// if (x) emit('x');")).toEqual([]);
});

it("keeps simple expression branches separate from quoted examples and JSX attributes", () => {
  const points = tracePoints(
    "ui.tsx",
    `const display = "active ? 'on' : 'off'";
const status = (order: Order) => order.sent ? "done" : "pending";
function Form() {
  return (<input className="foo" onChange={() => {
    if (open) setValue("updated");
  }} />);
}`,
  );
  const decisions = points.filter((p) => p.kind === "if");
  expect(decisions.map((p) => p.owner?.code)).toEqual(["status", "Form"]);
  expect(decisions[0]?.choices.map((c) => c.evidence[0]?.code)).toEqual([
    'return "done"',
    'return "pending"',
  ]);
  expect(decisions[1]?.choices[0]?.evidence[0]).toMatchObject({ kind: "call", line: 5 });
});
