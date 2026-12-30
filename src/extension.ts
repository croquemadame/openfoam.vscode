import { sourceDir, clangdBinary } from "./discover";
import * as v from "vscode";
import * as path from "node:path";
import * as fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Graph, real, assemble, parent, inside, searchPaths } from "./graph";
import { server } from "./server";
type View = { graph: Graph; uri: string; version: number; valid: boolean };
const file = (doc: v.TextDocument) => real(doc.uri.fsPath);
const cfg = () => v.workspace.getConfiguration("openfoam");
const read = (p: string) =>
  v.workspace.textDocuments
    .find((d) => d.uri.scheme === "file" && file(d) === p)
    ?.getText() ?? fs.readFileSync(p, "utf8");
const original = (p: string) =>
  v.workspace.textDocuments.find(
    (d) => d.uri.scheme === "file" && file(d) === p,
  )?.uri ?? v.Uri.file(p);
export function activate(ctx: v.ExtensionContext) {
  const out = v.window.createOutputChannel("OpenFOAM");
  const log = (s: string) => out.appendLine(s);
  const diagnostics = v.languages.createDiagnosticCollection("openfoam");
  const languages = new Map<string, string>();
  let solver: View | undefined,
    library: View | undefined,
    client: ReturnType<typeof server> | undefined;
  let paused = false,
    version = 0,
    timer: NodeJS.Timeout | undefined;
  const views = () => [solver, library].filter((x): x is View => !!x);
  const lookup = (p: string) => views().find((x) => x.graph.reverse.has(p));
  let binary = "";
  function source(p = solver?.graph.root || library?.graph.root || "") {
    return sourceDir(p, cfg().get<string>("sourceDir"));
  }
  function route(view: View, p: string) {
    return view.graph.inline ? view.graph.inline === p : view.graph.root !== p;
  }
  async function modes() {
    for (const doc of [...v.workspace.textDocuments]) {
      if (doc.uri.scheme !== "file" || doc.isClosed) continue;
      const key = doc.uri.toString(),
        p = file(doc),
        a = lookup(p);
      const isolate =
        cfg().get<boolean>("isolateHeaders") && a?.valid && route(a, p);
      if (isolate && doc.languageId !== "openfoam-fragment") {
        languages.set(key, doc.languageId);
        await v.languages.setTextDocumentLanguage(doc, "openfoam-fragment");
      } else if (!isolate && languages.has(key)) {
        const prev = languages.get(key)!;
        languages.delete(key);
        if (doc.languageId === "openfoam-fragment")
          await v.languages.setTextDocumentLanguage(doc, prev);
      }
    }
  }
  let pending = Promise.resolve();
  function sync() {
    return (pending = pending.then(modes).catch((e) => log(String(e))));
  }
  function publish(msg: any) {
    const a = views().find(
      (x) => x.uri === msg.uri && x.version === msg.version,
    );
    if (!a) return;
    const g = a.graph,
      byFile = new Map<string, v.Diagnostic[]>();
    for (const p of g.reverse.keys()) if (route(a, p)) byFile.set(p, []);
    a.valid = true;
    for (const item of msg.diagnostics) {
      const { start, end } = item.range,
        loc = g.origins[start.line],
        last = g.origins[end.line];
      if (!loc) continue;
      if (g.inline && loc.file === g.root && item.severity === 1)
        a.valid = false;
      const range = new v.Range(
        loc.line,
        start.character,
        last?.file === loc.file ? last.line : loc.line,
        last?.file === loc.file ? end.character : start.character + 1,
      );
      const d = new v.Diagnostic(range, item.message, (item.severity || 1) - 1);
      d.source = "OpenFOAM";
      d.code = item.code;
      byFile.get(loc.file)?.push(d);
    }
    for (const [p, ds] of byFile)
      diagnostics.set(original(p), a.valid ? ds : []);
    sync();
  }
  function clear(a?: View) {
    if (!a) return;
    client?.close(a.uri);
    for (const p of a.graph.reverse.keys())
      if (route(a, p)) diagnostics.delete(original(p));
  }
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    solver = library = undefined;
    client?.dispose();
    client = undefined;
    diagnostics.clear();
    return sync();
  }
  function fail(e: unknown) {
    if (paused) return;
    paused = true;
    reset();
    log(String(e));
    v.window.showErrorMessage(
      "OpenFOAM analysis paused. " +
        String(e) +
        ". Use Start Analysis to retry.",
    );
  }
  function build(root: string, inline?: string) {
    const prev = inline ? library : solver;
    const extra = cfg()
      .get<string[]>("fragmentDirs", [])
      .filter((x) => path.isAbsolute(x));
    const graph = assemble(
      root,
      read,
      inline ? [] : searchPaths(root, source(root), extra),
      inline,
      extra,
    );
    const uri = pathToFileURL(
      path.join(
        path.dirname(root),
        ".openfoam-vscode-" + process.pid + "-" + path.basename(root) + ".C",
      ),
    ).href;
    if (prev && prev.uri !== uri) clear(prev);
    else if (prev)
      for (const p of prev.graph.reverse.keys())
        if (!graph.reverse.has(p) && route(prev, p))
          diagnostics.delete(original(p));
    const a = {
      graph,
      uri,
      version: ++version,
      valid: prev?.uri === uri && prev.valid,
    };
    if (inline) library = a;
    else solver = a;
    if (!client) {
      binary = clangdBinary(
        cfg().get<string>("clangdPath"),
        v.workspace.getConfiguration("clangd").get<string>("path"),
      );
      client = server(binary, root, publish, log, fail);
    }
    client.update(uri, graph.text, a.version).catch(fail);
    sync();
  }
  function refresh() {
    clearTimeout(timer);
    timer = undefined;
    try {
      if (solver) build(solver.graph.root);
      if (library) {
        const p = library.graph.inline!,
          h = parent(p, read);
        if (h) build(h, p);
        else {
          clear(library);
          library = undefined;
          sync();
        }
      }
    } catch (e) {
      fail(e);
    }
  }
  function inspect(editor?: v.TextEditor, manual = false) {
    if (!editor || editor.document.uri.scheme !== "file" || paused) return;
    const doc = editor.document,
      p = file(doc);
    try {
      if (
        p.endsWith(".C") &&
        (manual || cfg().get("autoStart", true)) &&
        /\bmain\s*\(/.test(doc.getText()) &&
        (manual ||
          fs.existsSync(path.join(path.dirname(p), "Make/files")) ||
          p.includes("/applications/solvers/"))
      ) {
        if (solver?.graph.root !== p) {
          clear(library);
          library = undefined;
          build(p);
        } else if (manual) refresh();
        return;
      }
      if (
        p.endsWith("I.H") &&
        (manual || cfg().get("autoStart", true)) &&
        (manual || inside(source(p) || "/__unset__", p))
      ) {
        const h = parent(p, read);
        if (h) {
          if (library?.graph.inline !== p) build(h, p);
          return;
        }
      }
      if (manual)
        v.window.showInformationMessage(
          "Open a solver .C containing main() or a FooI.H included by Foo.H.",
        );
      sync();
    } catch (e) {
      fail(e);
    }
  }
  async function query(doc: v.TextDocument, pos: v.Position, kind: string) {
    if (timer) refresh();
    const p = file(doc),
      a = lookup(p);
    if (!a || !client || (!a.valid && a.graph.inline && kind === "hover"))
      return;
    const g = a.graph,
      line = g.reverse.get(p)?.[pos.line];
    if (line === undefined) return;
    const target = g.jumps.get(line);
    if (target && kind === "definition")
      return [new v.Location(original(target), new v.Position(0, 0))];
    if (target) return;
    try {
      const result = await client.query(kind, a.uri, line, pos.character);
      if (!result || a !== lookup(p) || timer) return;
      if (kind === "hover") {
        const c = result.contents;
        return new v.Hover(
          new v.MarkdownString(typeof c === "string" ? c : c.value),
        );
      }
      const locations: v.Location[] = [];
      for (const r of [result].flat()) {
        const start = r.range.start;
        if (r.uri === a.uri) {
          const where = g.origins[start.line];
          if (where)
            locations.push(
              new v.Location(
                original(where.file),
                new v.Position(where.line, start.character),
              ),
            );
        } else if (r.uri.startsWith("file:"))
          locations.push(
            new v.Location(
              original(real(fileURLToPath(r.uri))),
              new v.Position(start.line, start.character),
            ),
          );
      }
      return locations;
    } catch (e) {
      log(String(e));
    }
  }
  const cmd = (name: string, fn: () => unknown) =>
    v.commands.registerCommand("openfoam." + name, fn);
  const sel = { scheme: "file", pattern: "**/*.{C,H}" };
  ctx.subscriptions.push(
    out,
    diagnostics,
    {
      dispose: () => {
        paused = true;
        reset();
      },
    },
    cmd("start", () => {
      paused = false;
      inspect(v.window.activeTextEditor, true);
    }),
    cmd("stop", () => {
      paused = true;
      return reset();
    }),
    cmd("refresh", refresh),
    cmd("status", () => {
      log(
        "Analysis " +
          (paused ? "paused" : client ? "running" : "idle") +
          " | sourceDir " +
          (source() || "unset or ambiguous") +
          " | clangd " +
          (client ? binary : "inactive"),
      );
      for (const a of views())
        log(
          a.graph.root +
            " | version " +
            a.version +
            " | diagnostics ready " +
            a.valid +
            "\n" +
            [...a.graph.reverse.keys()].join("\n"),
        );
      out.show(true);
    }),
    cmd("solver", () =>
      solver
        ? v.window.showTextDocument(original(solver.graph.root))
        : v.window.showInformationMessage("No active solver."),
    ),
    cmd("definition", async () => {
      const e = v.window.activeTextEditor;
      if (!e) return;
      const hits = (await query(
        e.document,
        e.selection.active,
        "definition",
      )) as v.Location[] | undefined;
      if (hits?.length)
        await v.window.showTextDocument(hits[0].uri, {
          selection: hits[0].range,
        });
      else
        v.window.showInformationMessage(
          "No OpenFOAM definition found in this context.",
        );
    }),
    v.languages.registerDefinitionProvider(sel, {
      provideDefinition: (d, p) =>
        query(d, p, "definition") as Promise<v.Location[] | undefined>,
    }),
    v.languages.registerHoverProvider(sel, {
      provideHover: (d, p) =>
        query(d, p, "hover") as Promise<v.Hover | undefined>,
    }),
    v.window.onDidChangeActiveTextEditor((e) => inspect(e)),
    v.workspace.onDidChangeTextDocument((e) => {
      if (
        e.document.uri.scheme === "file" &&
        e.contentChanges.length &&
        lookup(file(e.document))
      ) {
        clearTimeout(timer);
        timer = setTimeout(refresh, 180);
      }
    }),
    v.workspace.onDidCloseTextDocument((d) => {
      if (d.uri.scheme !== "file") return;
      const p = file(d);
      setTimeout(() => {
        if (
          !lookup(p) ||
          v.workspace.textDocuments.some(
            (x) => x.uri.scheme === "file" && file(x) === p,
          )
        )
          return;
        languages.delete(d.uri.toString());
        refresh();
      }, 80);
    }),
    v.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("openfoam")) {
        reset();
        inspect(v.window.activeTextEditor);
      }
    }),
  );
  inspect(v.window.activeTextEditor);
}
