const fs = require("fs"),
  path = require("path"),
  os = require("os"),
  assert = require("node:assert/strict"),
  { pathToFileURL } = require("url");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "foam-test-"));
fs.cpSync("example", dir, { recursive: true });
const full = (p) => path.join(dir, p);
const { assemble, searchPaths, real } = require("../build/graph");
const read = (p) => fs.readFileSync(p, "utf8");
const main = full("miniFoam.C");
const g = assemble(main, read, []);
assert.equal(g.reverse.size, 5);
function compile(args) {
  require("child_process").execFileSync(
    process.env.CXX || "g++",
    ["-std=c++17", "-I", dir, ...args, "-o", full("test")],
    { input: g.text },
  );
  require("child_process").execFileSync(full("test"));
}
compile([main]);
compile(["-x", "c++", "-"]);
console.log("PASS original and expanded miniFoam");
fs.mkdirSync(full("src/lnInclude"), { recursive: true });
fs.writeFileSync(full("src/CourantNo.H"), "double Co=0;");
fs.symlinkSync("../CourantNo.H", full("src/lnInclude/CourantNo.H"));
fs.writeFileSync(
  full("compile_commands.json"),
  JSON.stringify([
    {
      directory: dir,
      file: "miniFoam.C",
      command: "g++ -std=c++17 -I src/lnInclude -c miniFoam.C",
    },
  ]),
);
const graph = assemble(
  main,
  (p) => (p === main ? read(p).replace("setup.H", "CourantNo.H") : read(p)),
  searchPaths(main, "", []),
);
assert(graph.reverse.has(full("src/CourantNo.H")));
console.log("PASS compilation database and shared symlink");
fs.writeFileSync(
  full("src/TimeState.H"),
  '#pragma once\nstruct TimeState { int value; int get(); };\n#include "TimeStateI.H"',
);
fs.writeFileSync(
  full("src/TimeStateI.H"),
  "inline int TimeState::get() { return value; }",
);
const commands = {},
  providers = {},
  ds = new Map(),
  docs = [],
  errors = [];
let change,
  focus,
  isolated = true;
class Uri {
  constructor(p) {
    this.fsPath = p;
    this.scheme = "file";
  }
  toString() {
    return pathToFileURL(this.fsPath).href;
  }
  static file(p) {
    return new Uri(p);
  }
}
class Position {
  constructor(line, character) {
    Object.assign(this, { line, character });
  }
}
function doc(p) {
  const d = {
    uri: Uri.file(full(p)),
    languageId: "cpp",
    text: read(full(p)),
    getText() {
      return this.text;
    },
  };
  docs.push(d);
  return d;
}
const solver = doc("miniFoam.C"),
  u = doc("UEqn.H"),
  p = doc("pEqn.H"),
  h = doc("src/TimeStateI.H");
const mock = {
  TabInputText: class {
    constructor(uri) {
      this.uri = uri;
    }
  },
  extensions: { getExtension: () => ({ isActive: !!mock.llvmActive }) },
  Uri,
  Position,
  Range: class {
    constructor(l, c) {
      this.start = new Position(l, c);
    }
  },
  Location: class {
    constructor(uri, start) {
      Object.assign(this, { uri, start });
    }
  },
  Diagnostic: class {
    constructor(range, message, severity) {
      this.severity = severity;
      Object.assign(this, { range, message });
    }
  },
  Hover: class {
    constructor(contents) {
      this.contents = contents;
    }
  },
  MarkdownString: class {
    constructor(value) {
      this.value = value;
    }
  },
  commands: {
    registerCommand: (name, fn) => (commands[name.split(".")[1]] = fn),
  },
  workspace: {
    textDocuments: docs,
    getConfiguration: () => ({
      get: (key, fallback) =>
        ({
          sourceDir: full("src"),
          clangdPath: process.env.CLANGD,
          isolateHeaders: isolated,
        })[key] ?? fallback,
    }),
    onDidChangeTextDocument: (f) => (change = f),
    onDidOpenTextDocument: (f) => (mock.opened = f),
    onDidCloseTextDocument: () => {},
    onDidChangeConfiguration: () => {},
  },
  window: {
    activeTextEditor: { document: solver },
    createOutputChannel: () => ({ appendLine: console.log }),
    showErrorMessage: (e) => errors.push(e),
    onDidChangeActiveTextEditor: (f) => (focus = f),
  },
  languages: {
    createDiagnosticCollection: () => ({
      set: (u, d) => ds.set(u.fsPath, d),
      delete: (u) => ds.delete(u.fsPath),
      clear: () => ds.clear(),
    }),
    setTextDocumentLanguage: async (d, id) => (d.languageId = id),
    registerDefinitionProvider: (_, x) => (providers.def = x.provideDefinition),
    registerHoverProvider: (_, x) => (providers.hover = x.provideHover),
  },
};
const Module = require("module"),
  load = Module._load;
Module._load = function (id, ...rest) {
  return id === "vscode" ? mock : load.call(this, id, ...rest);
};
const ext = require("../dist/extension.js");
Module._load = load;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(test) {
  for (let i = 0; i < 600; i++) {
    if (errors.length) throw Error(errors[0]);
    if (test()) return;
    await sleep(50);
  }
  throw Error("Timeout " + test + " " + JSON.stringify([...ds]));
}
const pos = new Position(1, 25);
async function run() {
  mock.window.activeTextEditor = { document: p };
  ext.activate({ subscriptions: [] });
  await wait(() => p.languageId === "openfoam-fragment");
  console.log("PASS activation on header with solver already open");
  mock.window.activeTextEditor = { document: solver };
  focus(mock.window.activeTextEditor);
  assert.equal(ds.get(p.uri.fsPath).length, 0);
  let hit = (await providers.def(p, pos))[0];
  assert.equal(hit.uri.fsPath, u.uri.fsPath);
  assert.equal(hit.start.line, 1);
  assert.match((await providers.hover(p, pos)).contents.value, /Matrix/);
  assert.equal(
    (await providers.def(solver, new Position(7, 18)))[0].uri.fsPath,
    p.uri.fsPath,
  );
  assert.equal(
    (await providers.def(u, new Position(1, 17)))[0].uri.fsPath,
    full("terms/buildMatrix.H"),
  );
  console.log("PASS include jump, nested definition, UEqn and hover");
  function edit(d, s) {
    d.text = s;
    change({ document: d, contentChanges: [{}] });
  }
  edit(u, "\n\n" + u.text);
  edit(p, p.text.replace("p +=", "missing +="));
  await wait(() =>
    ds
      .get(p.uri.fsPath)
      ?.some((d) => d.message.includes("missing") && d.range.start.line === 1),
  );
  edit(p, read(p.uri.fsPath));
  await wait(() => ds.get(p.uri.fsPath)?.length === 0);
  assert.equal((await providers.def(p, pos))[0].start.line, 3);
  console.log("PASS mapped diagnostic, recovery and unsaved shift");
  await commands.stop();
  assert.equal(p.languageId, "cpp");
  assert.equal(ds.size, 0);
  mock.window.activeTextEditor = { document: h };
  commands.start();
  await wait(() => h.languageId === "openfoam-fragment");
  const member = (
    await providers.def(h, new Position(0, h.text.indexOf("value")))
  )[0];
  assert.equal(member.uri.fsPath, full("src/TimeState.H"));
  assert.equal(member.start.line, 1);
  await commands.stop();
  assert.equal(h.languageId, "cpp");
  console.log("PASS standalone inline header, stop and restoration");
  isolated = false;
  mock.window.activeTextEditor = { document: solver };
  commands.start();
  await wait(() => ds.has(p.uri.fsPath));
  assert.equal(p.languageId, "cpp");
  assert.equal((await providers.def(p, pos))[0].start.line, 3);
  console.log("PASS isolation opt-out");
  await commands.stop();
  // Simulate the LLVM extension handling ordinary C++ while our extension
  // handles the real OpenFOAM fragments through their lnInclude aliases.
  if (process.env.RUN_FOAM === "1") {
    const src = process.env.FOAM_SRC;
    const root = path.join(
      process.env.FOAM_SOLVERS,
      "incompressible/pimpleFoam/pimpleFoam.C",
    );
    const loadDoc = (p) => doc(path.relative(dir, p));
    const entry = loadDoc(root);
    mock.llvmActive = true;
    mock.workspace.getConfiguration = () => ({
      get: (key, fallback) =>
        ({
          sourceDir: src,
          clangdPath: process.env.CLANGD,
          arguments: ["--query-driver=/usr/bin/g++*"],
        })[key] ?? fallback,
    });
    mock.window.activeTextEditor = { document: entry };
    commands.start();
    for (let i = 0; i < 5; i++) {
      await sleep(75);
      commands.start();
    }
    const physical = real(path.join(src, "OpenFOAM/lnInclude/postProcess.H"));
    await wait(() => ds.has(physical));
    assert.equal(ds.get(physical).filter((d) => d.severity === 0).length, 0);
    console.log("PASS six identical starts before first diagnostic response");
    assert.equal(entry.languageId, "cpp");
    assert.equal(await providers.def(entry, new Position(96, 17)), undefined);
    assert.equal(await providers.hover(entry, new Position(96, 17)), undefined);
    const post = loadDoc(path.join(src, "OpenFOAM/lnInclude/postProcess.H"));
    mock.opened(post);
    focus({ document: post });
    await wait(() => post.languageId === "openfoam-fragment");
    const pos = new Position(66, 8);
    assert.match((await providers.hover(post, pos)).contents.value, /argList/);
    assert.match((await providers.def(post, pos))[0].uri.fsPath, /argList.H$/);
    edit(
      post,
      post.text.replace(
        "Foam::argList::addBoolOption",
        "Foam::DeliberateError::addBoolOption",
      ),
    );
    await wait(() =>
      ds
        .get(post.uri.fsPath)
        ?.some(
          (d) =>
            d.message.includes("DeliberateError") && d.range.start.line === 66,
        ),
    );
    edit(post, read(physical));
    await wait(() => ds.get(post.uri.fsPath)?.length === 0);
    await commands.stop();
    assert.equal(post.languageId, "cpp");
    docs.splice(0, docs.length, post);
    mock.window.activeTextEditor = { document: post };
    // Simulate a restored inactive solver tab without a loaded text document.
    mock.window.tabGroups = {
      all: [{ tabs: [{ input: new mock.TabInputText(entry.uri) }] }],
    };
    mock.languages.getDiagnostics = (u) => ds.get(u.fsPath) || [];
    mock.window.createOutputChannel = () => ({
      appendLine: console.log,
      show: () => {},
    });
    ext.activate({ subscriptions: [] });
    await wait(() => post.languageId === "openfoam-fragment");
    await commands.status();
    assert.equal(ds.get(post.uri.fsPath).length, 0);
    await commands.stop();
    console.log(
      "PASS postProcess.H restored first with inactive pimpleFoam tab",
    );
    console.log(
      "PASS bundled VSIX code with pimpleFoam, native delegation, late symlink open, real diagnostic, undo, restoration",
    );
  }
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    commands.stop?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
