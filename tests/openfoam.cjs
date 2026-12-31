const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { assemble, searchPaths, real } = require("../build/graph");
const { server } = require("../build/server");
const src = real(process.env.FOAM_SRC),
  root = real(
    path.join(
      process.env.FOAM_SOLVERS,
      "incompressible/pimpleFoam/pimpleFoam.C",
    ),
  );
const uri = pathToFileURL(root).href,
  read = (f) => fs.readFileSync(f, "utf8");
const dirs = searchPaths(root, src, []);
const graph = assemble(root, read, dirs, undefined, [], src);
const find = (name) =>
  [...graph.reverse.keys()].find((p) => path.basename(p) === name);
for (const name of [
  "postProcess.H",
  "addCheckCaseOptions.H",
  "initContinuityErrs.H",
  "pEqn.H",
  "UEqn.H",
  "createControl.H",
])
  assert(find(name), name);
assert(!find("fvCFD.H"));
let deliver, fail;
const client = server(
  process.env.CLANGD || "clangd",
  root,
  (m) => deliver(m),
  console.error,
  (e) => fail(Error(e)),
  ["--query-driver=/usr/bin/g++*"],
);
function check(text, version) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Timed out waiting for clangd")),
      30000,
    );
    fail = (e) => {
      clearTimeout(timer);
      reject(e);
    };
    deliver = (m) => {
      if (m.uri === uri && m.version === version) {
        clearTimeout(timer);
        resolve(m.diagnostics.filter((d) => d.severity === 1));
      }
    };
    client.update(uri, text, version).catch(fail);
  });
}
async function run() {
  const errors = await check(graph.text, 1);
  console.log(graph.reverse.size, "mapped files", errors.length, "errors");
  for (const d of errors.slice(0, 6))
    console.log(graph.origins[d.range.start.line], d.message);
  assert.equal(errors.length, 0);
  const post = find("postProcess.H");
  const lines = read(post).split("\n");
  const line = lines.findIndex((l) =>
    l.includes("Foam::argList::addBoolOption"),
  );
  assert(line >= 0);
  const n = graph.reverse.get(post)[line];
  const hover = await client.query(
    "hover",
    uri,
    n,
    lines[line].indexOf("argList") + 1,
  );
  assert(JSON.stringify(hover).includes("argList"));
  const loc = await client.query(
    "definition",
    uri,
    n,
    lines[line].indexOf("argList") + 1,
  );
  assert(JSON.stringify(loc).includes("argList.H"));
  const eq = find("pEqn.H"),
    eqLines = read(eq).split("\n"),
    i = eqLines.findIndex((l) => /\bUEqn\b/.test(l));
  const hits = await client.query(
    "definition",
    uri,
    graph.reverse.get(eq)[i],
    eqLines[i].indexOf("UEqn") + 1,
  );
  assert(
    hits.some(
      (h) =>
        h.uri === uri &&
        graph.origins[h.range.start.line].file === find("UEqn.H"),
    ),
  );
  const changed = graph.text.split("\n");
  changed[n] = changed[n].replace("Foam::argList", "Foam::DeliberateError");
  const problems = await check(changed.join("\n"), 2);
  assert(
    problems.some(
      (d) =>
        d.message.includes("DeliberateError") &&
        graph.origins[d.range.start.line].file === post &&
        graph.origins[d.range.start.line].line === line,
    ),
  );
  assert.equal((await check(graph.text, 3)).length, 0);
  console.log(
    "PASS postProcess.H hover, argList definition, UEqn navigation, mapped error and recovery",
  );
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => client.dispose());
