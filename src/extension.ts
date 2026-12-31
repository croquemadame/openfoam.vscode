import { sourceDir, clangdBinary } from "./discover";
import * as v from "vscode";
import * as path from "node:path";
import * as fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Graph, real, assemble, parent, inside, searchPaths } from "./graph";
import { server } from "./server";
type View = {
  graph: Graph;
  uri: string;
  version: number;
  valid: boolean;
  state: string;
  errors: string[];
};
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
  // An lnInclude alias can open after the first diagnostic response.
  // Move diagnostics to the open URI and clear the previous spelling.
  const reports = new Map<string, { uri: v.Uri; items: v.Diagnostic[] }>();
  function report(p: string, items?: v.Diagnostic[]) {
    const old = reports.get(p),
      uri = original(p);
    if (old && (!items || old.uri.toString() !== uri.toString()))
      diagnostics.delete(old.uri);
    if (items) {
      reports.set(p, { uri, items });
      diagnostics.set(uri, items);
    } else reports.delete(p);
  }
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
  const modeErrors = new Map<string, string>();
  async function modes() {
    for (const doc of [...v.workspace.textDocuments]) {
      if (doc.uri.scheme !== "file" || doc.isClosed) continue;
      const key = doc.uri.toString(),
        p = file(doc),
        a = lookup(p);
      const isolate =
        cfg().get<boolean>("isolateHeaders", true) && a?.valid && route(a, p);
      try {
        if (isolate && doc.languageId !== "openfoam-fragment") {
          if (!languages.has(key)) languages.set(key, doc.languageId);
          await v.languages.setTextDocumentLanguage(doc, "openfoam-fragment");
        } else if (!isolate && languages.has(key)) {
          const prev = languages.get(key)!;
          if (doc.languageId === "openfoam-fragment")
            await v.languages.setTextDocumentLanguage(doc, prev);
          languages.delete(key);
        }
        modeErrors.delete(key);
      } catch (e) {
        modeErrors.set(key, String(e));
        log("Language switch failed for " + p + ": " + String(e));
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
    if (!a) {
      if (msg.version != null)
        log("Skipped older clangd response " + msg.version + " for " + msg.uri);
      return;
    }
    const g = a.graph,
      byFile = new Map<string, v.Diagnostic[]>();
    for (const p of g.reverse.keys()) if (route(a, p)) byFile.set(p, []);
    a.valid = true;
    a.errors = [];
    for (const item of msg.diagnostics) {
      const { start, end } = item.range,
        loc = g.origins[start.line],
        last = g.origins[end.line];
      if (!loc) continue;
      if (item.severity === 1)
        a.errors.push(
          path.basename(loc.file) +
            ":" +
            (loc.line + 1) +
            " " +
            item.code +
            " " +
            item.message,
        );
      if (
        item.code === "unused-includes" &&
        cfg().get("suppressUnusedIncludes", true)
      )
        continue;
      if (
        item.severity === 1 &&
        (item.code === "fatal_too_many_errors" ||
          (loc.file === g.root && item.code === "pp_file_not_found"))
      )
        a.valid = false;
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
    a.state = a.valid ? "ready" : "blocked by parse error";
    log(
      "clangd response " +
        a.version +
        " | " +
        a.state +
        " | errors=" +
        a.errors.length,
    );
    for (const [p, ds] of byFile) report(p, ds);
    sync();
  }
  function clear(a?: View) {
    if (!a) return;
    client?.close(a.uri);
    for (const p of a.graph.reverse.keys()) if (route(a, p)) report(p);
  }
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    solver = library = undefined;
    client?.dispose();
    client = undefined;
    reports.clear();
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
  function build(
    root: string,
    inline?: string,
    restored?: Graph,
    force = false,
  ) {
    const prev = inline ? library : solver;
    const extra = cfg()
      .get<string[]>("fragmentDirs", [])
      .filter((x) => path.isAbsolute(x));
    const graph =
      restored ??
      assemble(
        root,
        read,
        inline ? [] : searchPaths(root, source(root), extra),
        inline,
        extra,
        source(root),
      );
    // A separate server can open the real solver URI with overlaid text.
    // This guarantees the exact compilation database entry, even with several solvers.
    const uri = pathToFileURL(
      !inline
        ? root
        : path.join(
            path.dirname(root),
            ".openfoam-vscode-" +
              process.pid +
              "-" +
              path.basename(root) +
              ".C",
          ),
    ).href;
    // clangd may publish diagnostics only once per distinct text, even
    // when the client sends multiple document versions. Do not invalidate
    // the pending response when an editor closes or Start is repeated.
    if (
      prev?.uri === uri &&
      graph.text === prev.graph.text &&
      graph.origins.length === prev.graph.origins.length &&
      graph.origins.every(
        (o, i) =>
          o.file === prev.graph.origins[i].file &&
          o.line === prev.graph.origins[i].line,
      )
    ) {
      if (!force) {
        sync();
        return;
      }
      client?.close(uri);
    }
    if (prev && prev.uri !== uri) clear(prev);
    else if (prev)
      for (const p of prev.graph.reverse.keys())
        if (!graph.reverse.has(p) && route(prev, p)) report(p);
    const a = {
      graph,
      uri,
      version: ++version,
      state: "waiting for clangd",
      errors: [] as string[],
      valid: prev?.uri === uri && prev.valid,
    };
    if (inline) library = a;
    else solver = a;
    if (!client) {
      binary = clangdBinary(
        cfg().get<string>("clangdPath"),
        v.workspace.getConfiguration("clangd").get<string>("path"),
      );
      const flags = v.workspace
        .getConfiguration("clangd")
        .get<string[]>("arguments", [])
        .filter((x) => x === "--query-driver=/usr/bin/g++*");
      client = server(binary, root, publish, log, fail, flags);
    }
    client.update(uri, graph.text, a.version).catch(fail);
    sync();
  }
  function refresh(force = false) {
    clearTimeout(timer);
    timer = undefined;
    try {
      if (solver) build(solver.graph.root, undefined, undefined, force);
      if (library) {
        const p = library.graph.inline!,
          h = parent(p, read);
        if (h) build(h, p, undefined, force);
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
  // A window may restore a header before its solver editor. Look at open
  // tabs as well as loaded documents. Never guess between several solvers.
  function recoverHeader(p: string, manual = false) {
    if (
      !p.endsWith(".H") ||
      paused ||
      (!manual && !cfg().get("autoStart", true))
    )
      return false;
    if (solver?.graph.reverse.has(p)) {
      sync();
      return true;
    }
    if (solver && !manual) return false;
    const roots = new Set<string>();
    function add(uri: v.Uri) {
      if (uri.scheme !== "file" || !uri.fsPath.endsWith(".C")) return;
      const f = real(uri.fsPath);
      if (
        f.includes("/applications/solvers/") ||
        fs.existsSync(path.join(path.dirname(f), "Make/files"))
      )
        roots.add(f);
    }
    for (const d of v.workspace.textDocuments) if (!d.isClosed) add(d.uri);
    for (const group of v.window.tabGroups?.all ?? [])
      for (const tab of group.tabs) {
        if (tab.input instanceof v.TabInputText) add(tab.input.uri);
      }
    const candidates = [...roots].filter(
      (f) => fs.existsSync(f) && /\bmain\s*\(/.test(read(f)),
    );
    if (candidates.length !== 1) return false;
    const root = candidates[0],
      src = source(root);
    const extra = cfg()
      .get<string[]>("fragmentDirs", [])
      .filter((x) => path.isAbsolute(x));
    const g = assemble(
      root,
      read,
      searchPaths(root, src, extra),
      undefined,
      extra,
      src,
    );
    if (!g.reverse.has(p)) return false;
    build(root, undefined, g);
    log("Restored solver from open tab: " + root);
    return true;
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
      if (recoverHeader(p, manual)) return;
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
  // LLVM already answers ordinary source and parent-header requests.
  // The explicit command still works regardless of provider priority.
  function delegate(doc: v.TextDocument) {
    const p = file(doc),
      a = lookup(p);
    return (
      !!a &&
      !route(a, p) &&
      !!v.extensions?.getExtension("llvm-vs-code-extensions.vscode-clangd")
        ?.isActive
    );
  }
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
    cmd("refresh", () => refresh(true)),
    cmd("status", async () => {
      await sync();
      const d = v.window.activeTextEditor?.document;
      log(
        "OpenFOAM C++ Context " +
          (ctx.extension?.packageJSON.version ?? "development") +
          " | isolateHeaders=" +
          cfg().get("isolateHeaders", true),
      );
      if (d && d.uri.scheme === "file") {
        const p = file(d),
          a = lookup(p);
        log(
          "Active: " +
            d.uri.fsPath +
            " | language=" +
            d.languageId +
            " | mapped=" +
            !!a +
            " | ready=" +
            !!a?.valid,
        );
        if (d.uri.fsPath !== p) log("Resolved: " + p);
        if (modeErrors.has(d.uri.toString()))
          log("Switch error: " + modeErrors.get(d.uri.toString()));
        for (const diag of v.languages.getDiagnostics(d.uri))
          log(
            "Line " +
              (diag.range.start.line + 1) +
              " [" +
              diag.source +
              "] " +
              diag.message,
          );
        if (!a && p.endsWith(".H"))
          log("Select the solver .C and run OpenFOAM: Start Analysis.");
      }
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
            " | " +
            a.state +
            " | errors=" +
            a.errors.length +
            "\n" +
            (a.errors.length ? a.errors.slice(0, 4).join("\n") + "\n" : "") +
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
        delegate(d)
          ? undefined
          : (query(d, p, "definition") as Promise<v.Location[] | undefined>),
    }),
    v.languages.registerHoverProvider(sel, {
      provideHover: (d, p) =>
        delegate(d)
          ? undefined
          : (query(d, p, "hover") as Promise<v.Hover | undefined>),
    }),
    v.window.onDidChangeActiveTextEditor((e) => inspect(e)),
    v.workspace.onDidOpenTextDocument((d) => {
      if (
        !solver &&
        !paused &&
        d.uri.scheme === "file" &&
        d.uri.fsPath.endsWith(".C") &&
        v.window.activeTextEditor?.document.uri.fsPath.endsWith(".H")
      ) {
        inspect(v.window.activeTextEditor);
      }
      if (d.uri.scheme === "file" && lookup(file(d))) {
        const p = file(d),
          r = reports.get(p);
        if (r && r.uri.toString() !== d.uri.toString()) report(p, r.items);
        sync();
      }
    }),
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
      if (
        e.affectsConfiguration("openfoam") ||
        e.affectsConfiguration("clangd.arguments") ||
        e.affectsConfiguration("clangd.path")
      ) {
        const root = solver?.graph.root,
          inline = library?.graph.inline;
        reset();
        try {
          if (root) build(root);
          if (inline) {
            const h = parent(inline, read);
            if (h) build(h, inline);
          }
          if (!root && !inline) inspect(v.window.activeTextEditor);
        } catch (err) {
          fail(err);
        }
      }
    }),
  );
  inspect(v.window.activeTextEditor);
}
