# OpenFOAM C++ Context

VS Code companion to [openfoam.nvim](https://github.com/croquemadame/openfoam.nvim). Version 0.3.1 is a preview for trusted local Linux, WSL and Dev Container workspaces. It uses a separate clangd process to analyze an in-memory C++ translation unit. The extension never writes expanded source or changes build and debugging settings.

## Install and try it

1. Download the VSIX from [Releases](https://github.com/croquemadame/openfoam.vscode/releases) or use the copy bundled with the course. Open the course workspace in VS Code 1.90 or newer. Connect to WSL or the Linux container first when applicable. Use the Extensions menu **Install from VSIX…** and select the package. Verify OpenFOAM C++ Context is enabled on the workspace host. Reload the window if prompted.
2. Keep the existing LLVM clangd extension and CodeLLDB. Start with automatic detection. **OpenFOAM: Show Analysis Status** reports the selected paths. Clear old overrides to test discovery.
3. Open the source archive's example folder and then miniFoam.C. Run **OpenFOAM: Show Analysis Status**. Look for the solver and four fragments. Use **OpenFOAM: Start Analysis** for manual activation.
4. Press F12 on the pEqn.H include and then on UEqn inside that fragment. Expect line 2 of UEqn.H. Hover over UEqn to see Matrix. On tUEqn expect terms/buildMatrix.H. If another provider offers conflicting locations, run **OpenFOAM: Go to Contextual Definition**.
5. Add two blank lines at the top of UEqn.H without saving. Repeat the jump and expect line 4. Change p to missing in pEqn.H and look for a diagnostic from OpenFOAM. Undo both edits.
6. For a real solver, generate compile_commands.json with the course wmake workflow first. Open the solver .C before its fragments. With pimpleFoam try mesh, phi and runTime in CourantNo.H. In an independent session open TimeStateI.H under the OpenFOAM src tree and navigate from a member use to TimeState.H. Suitable library compilation flags are required.
7. **OpenFOAM: Go to Active Solver** returns to the entry point. **Refresh Analysis** rereads dependencies and compilation paths. **Stop Analysis** pauses automatic detection, clears mapped diagnostics and restores temporary language modes. Start from the solver to resume.

## Restoring an editor session

If a header is active after reloading VS Code, the extension checks for a single open solver tab that includes it. With several solvers open, activate the intended .C file and run **OpenFOAM: Start Analysis**. For troubleshooting, run **OpenFOAM: Show Analysis Status** while the header is active. Check the active language, physical path, mapping, effective isolation setting and diagnostic sources.

## Check postProcess.H

Open pimpleFoam.C before opening postProcess.H. Check **OpenFOAM: Show Analysis Status** for postProcess.H, addCheckCaseOptions.H and initContinuityErrs.H. Once analysis is ready the mapped fragments should show **OpenFOAM C++ Fragment** in the language selector. If an old workspace or remote override sets openfoam.isolateHeaders to false, remove that override or set it to true. Keep LLVM clangd enabled. Hover over argList at line 67 and use F12. An isolated fragment no longer receives standalone C++ diagnostics, but genuine contextual errors should still appear as OpenFOAM diagnostics.

The root solver remains C++. With LLVM clangd active the extension yields standard F12 and hover there and on ordinary parent headers. Use **OpenFOAM: Go to Contextual Definition** to force a contextual query. Keep the existing scoped clangd configuration for unused includes on the main solver. Native clickable links remain enabled.

## Automatic detection

Explicit openfoam.sourceDir wins. Otherwise the extension checks the installation containing the solver or inline file, then FOAM_SRC and WM_PROJECT_DIR/src. For other workspaces it accepts a single matching installation under /usr/lib/openfoam, /opt or ~/OpenFOAM. With multiple candidates, set openfoam.sourceDir to the desired Linux src directory. An integrated terminal can have different environment variables from the extension host.

The server uses openfoam.clangdPath first, then a working clangd.path, then clangd on PATH or in /usr/bin or /usr/local/bin, then the highest numbered clangd-N in those directories. Set overrides in remote settings when needed. Stop and restart analysis after changing installations.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| openfoam.autoStart | true | Detect main in .C beside Make/files or under applications/solvers, and matching inline headers in the source tree |
| openfoam.sourceDir | empty | Override FOAM_SRC or WM_PROJECT_DIR/src |
| openfoam.clangdPath | empty | Override clangd.path or clangd on PATH |
| openfoam.fragmentDirs | [] | Additional absolute directories containing executable fragments only |
| openfoam.suppressUnusedIncludes | true | Filter unused-includes on mapped diagnostics only |
| openfoam.isolateHeaders | true | Temporarily assign mapped headers the OpenFOAM C++ Fragment language after valid analysis |

Setting isolation to false restores regular C++ providers in mapped files and can bring back duplicate results or standalone errors. Isolation is the default. This can disable completion, formatting, references and other C++ features there. C++ syntax highlighting comes from the built-in grammar. Other extensions may still report diagnostics. Stop analysis before disabling or uninstalling.

## Scope and limits

One active solver and one active inline context. Literal quoted .H includes inside conventional main functions are expanded recursively to depth ten. Search paths come from the solver compilation database and installation fallbacks. Expansion is restricted to the solver directory, the active source tree, explicit fragment directories and recognized shared names when the source tree cannot be found. Conventional header guards are skipped except for known fragments. Symlinks resolve to physical files. FooI.H requires a sibling Foo.H with a direct quoted include. Manual Start can select a matching inline header outside the configured source tree.

The scanner skips simple #if 0 blocks and leaves macro includes for clangd. It does not evaluate general conditionals or fully parse macros, raw strings, response files or shell quoting. First occurrence wins for repeated fragments. Keep supporting headers outside the expanded graph saved. The private server overlays the actual solver URI in memory to select its compilation database row. Standalone inline analysis still uses a synthetic .C near the parent. Provide a nearby compilation database and suitable .clangd configuration. Only the course driver pattern --query-driver=/usr/bin/g++* is inherited from clangd.arguments. A library with missing flags may still show errors. Only definitions, hover and mapped diagnostics use the combined context. Avoid relying on standalone refactoring for fragments.

## Build and verification

Use Node 22 or newer, npm, g++ and clangd. Run `npm ci`, `npm test`, then `npm run package`. Set CLANGD to an absolute executable for the test if necessary. The suite builds the original and expanded sample, then tests the bundled extension with a simulated VS Code API and a real clangd over stdio. It includes a synthetic inline class and a symlinked shared fragment. Desktop behavior, concurrent providers and actual course images require the manual checks above.

With OpenFOAM v2606 and a valid pimpleFoam compilation database, run `RUN_FOAM=1 npm test` and `node tests/openfoam.cjs`. Both require FOAM_SRC and FOAM_SOLVERS. The tests make edits in memory only.

The example is from Juan Salazar's openfoam.nvim under the included MIT license. The analysis approach follows that project and acknowledges [clangd-preamble.nvim](https://github.com/sr-tream/clangd-preamble.nvim). The bundled vscode-jsonrpc license appears in NOTICE.txt.
