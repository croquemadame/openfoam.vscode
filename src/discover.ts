import * as fs from "node:fs";
import * as path from "node:path";
import { real } from "./graph";

export function sourceDir(
  file: string,
  override = "",
  env = process.env,
  roots = ["/usr/lib/openfoam", "/opt", path.join(env.HOME || "/", "OpenFOAM")],
) {
  if (override) return real(override);
  const valid = (p: string) =>
    fs.existsSync(path.join(p, "OpenFOAM")) &&
    fs.existsSync(path.join(p, "finiteVolume"));
  // Installed solvers and inline files identify their own version.
  for (
    let d = path.dirname(file);
    path.isAbsolute(d) && d !== path.dirname(d);
    d = path.dirname(d)
  ) {
    if (path.basename(d) === "src" && valid(d)) return real(d);
    if (path.basename(d) === "applications") {
      const src = path.resolve(d, "../src");
      if (valid(src)) return real(src);
    }
  }
  for (const s of [
    env.FOAM_SRC,
    env.WM_PROJECT_DIR && path.join(env.WM_PROJECT_DIR, "src"),
  ])
    if (s && valid(s)) return real(s);
  const found = new Set<string>();
  for (const root of roots) {
    try {
      for (const entry of fs.readdirSync(root)) {
        if (!/^openfoam/i.test(entry)) continue;
        const s = path.join(root, entry, "src");
        if (valid(s)) found.add(real(s));
      }
    } catch {
      /* optional installation directory */
    }
  }
  return found.size === 1 ? [...found][0] : "";
}
export function clangdBinary(
  override = "",
  configured = "",
  dirs = (process.env.PATH || "")
    .split(":")
    .concat("/usr/bin", "/usr/local/bin")
    .filter((d) => path.isAbsolute(d)),
) {
  const executable = (p: string) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const resolve = (name: string) =>
    path.isAbsolute(name)
      ? name
      : dirs.map((d) => path.join(d, name)).find(executable);
  if (override) return resolve(override) || override;
  for (const name of [configured, "clangd"]) {
    if (!name) continue;
    const p = resolve(name);
    if (p && executable(p)) return p;
  }
  const versions: string[] = [];
  for (const d of new Set(dirs)) {
    try {
      for (const n of fs.readdirSync(d))
        if (/^clangd-\d+$/.test(n) && executable(path.join(d, n)))
          versions.push(path.join(d, n));
    } catch {}
  }
  return (
    versions.sort(
      (a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()),
    )[0] || "clangd"
  );
}
