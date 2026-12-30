import * as fs from "node:fs";
import * as path from "node:path";
export function real(p: string) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}
export type Reader = (file: string) => string;
export function inside(root: string, file: string) {
  return file.startsWith(root + path.sep);
}
const include = /^\s*#\s*include\s*"([^"]+\.H)"/;
export function parent(file: string, read: Reader) {
  if (!file.endsWith("I.H")) return;
  const h = file.slice(0, -3) + ".H";
  try {
    if (
      read(h)
        .split(/\r?\n/)
        .some((l) => l.match(include)?.[1] === path.basename(file))
    )
      return h;
  } catch {}
}
export function searchPaths(file: string, src: string, extra: string[]) {
  const paths: string[] = [];
  let dir = path.dirname(file);
  while (dir !== path.dirname(dir)) {
    const db = path.join(dir, "compile_commands.json");
    if (fs.existsSync(db)) {
      const entries = JSON.parse(fs.readFileSync(db, "utf8"));
      const row = entries.find(
        (e: any) => real(path.resolve(e.directory, e.file)) === file,
      );
      if (row) {
        const args: string[] =
          row.arguments ??
          (row.command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map(
            (a: string) => a.replace(/['"]/g, ""),
          );
        for (const flag of ["-iquote", "-I", "-isystem"]) {
          for (let i = 0; i < args.length; i++) {
            if (!args[i].startsWith(flag)) continue;
            const value = args[i].slice(flag.length) || args[++i];
            if (value) paths.push(path.resolve(row.directory, value));
          }
        }
        break;
      }
    }
    dir = path.dirname(dir);
  }
  return [
    ...new Set([
      ...paths,
      ...extra,
      ...(src
        ? ["finiteVolume", "dynamicFvMesh", "OpenFOAM"].map((d) =>
            path.join(src, d, "lnInclude"),
          )
        : []),
    ]),
  ];
}
export type Origin = { file: string; line: number };
export function assemble(
  root: string,
  read: Reader,
  dirs: string[],
  inline?: string,
  extra: string[] = [],
) {
  const origins: Origin[] = [],
    lines: string[] = [],
    jumps = new Map<number, string>(),
    reverse = new Map<string, number[]>();
  const base = path.dirname(root);
  let main = false,
    depth = 0,
    started = false,
    block = false;
  // Keep offsets in the original lines. Only scan uncommented directives.
  function visit(file: string, level: number) {
    const map: number[] = [];
    reverse.set(file, map);
    const input = read(file).split(/\r?\n/);
    for (let i = 0; i < input.length; i++) {
      const raw = input[i];
      let line = raw;
      if (block) {
        const end = line.indexOf("*/");
        line = end < 0 ? "" : line.slice(end + 2);
        block = end < 0;
      }
      line = line.replace(
        /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/.*|\/\*.*?(?:\*\/|$)/g,
        (s) => {
          if (s.startsWith("/*") && !s.endsWith("*/")) block = true;
          return s.startsWith("/") ? " " : s;
        },
      );
      const name = line.match(include)?.[1];
      let target: string | undefined;
      if (name && level < 10) {
        if (inline) {
          if (!level && name === path.basename(inline)) target = inline;
        } else if (depth > 0) {
          const common =
            /^(create\w*|CourantNo|compressibleCourantNo|setDeltaT|setInitialDeltaT|continuityErrs|readTimeControls)\.H$/.test(
              path.basename(name),
            );
          for (const d of [path.dirname(file), ...dirs]) {
            const candidate = path.resolve(d, name);
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
              const canonical = real(candidate);
              if (
                inside(base, canonical) ||
                common ||
                extra.some((x) => inside(real(x), canonical))
              )
                target = canonical;
              break;
            }
          }
        }
      }
      map[i] = lines.length;
      if (target) jumps.set(lines.length, target);
      const expand = target && !reverse.has(target);
      origins.push({ file, line: i });
      lines.push(expand ? "// " + raw : raw);
      if (expand && target) visit(target, level + 1);
      if (!inline && !level) {
        const code = line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "");
        if (!started && /\bmain\s*\(/.test(code)) main = true;
        if (main)
          for (const c of code) {
            if (c === "{") {
              started = true;
              depth++;
            } else if (c === "}" && started && --depth === 0) {
              main = false;
              break;
            }
          }
      }
    }
  }
  visit(root, 0);
  return { root, inline, origins, reverse, jumps, text: lines.join("\n") };
}
export type Graph = ReturnType<typeof assemble>;
