const { clangdBinary, sourceDir } = require("../build/discover");
const fs = require("fs"),
  assert = require("node:assert/strict"),
  path = require("path");
const root = fs.mkdtempSync("/tmp/foam-detect-");
try {
  const a = root + "/openfoam2606",
    b = root + "/OpenFOAM-9";
  function add(d) {
    for (const lib of ["OpenFOAM", "finiteVolume"])
      fs.mkdirSync(d + "/src/" + lib, { recursive: true });
  }
  add(a);
  assert.equal(sourceDir("/user/test.C", "", {}, [root]), a + "/src");
  add(b);
  assert.equal(sourceDir("/user/test.C", "", {}, [root]), "");
  assert.equal(
    sourceDir("/user/test.C", "", { WM_PROJECT_DIR: b }, [root]),
    b + "/src",
  );
  assert.equal(
    sourceDir(
      a + "/applications/solvers/x.C",
      "",
      { FOAM_SRC: b + "/src" },
      [],
    ),
    a + "/src",
  );
  assert.equal(
    sourceDir(a + "/src/OpenFOAM/TimeStateI.H", "", {}, []),
    a + "/src",
  );
  assert.equal(sourceDir(a + "/src/x.H", b + "/src"), b + "/src");
  for (const n of ["clangd-9", "clangd-19"])
    fs.writeFileSync(root + "/" + n, "", { mode: 0o755 });
  assert.equal(clangdBinary("", "/missing", [root]), root + "/clangd-19");
  assert.equal(clangdBinary("clangd-9", "", [root]), root + "/clangd-9");
  console.log("PASS source and clangd discovery, overrides and ambiguity");
} finally {
  fs.rmSync(root, { recursive: true });
}
