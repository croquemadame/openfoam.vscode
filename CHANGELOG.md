# 0.3.1

- Coalesce identical updates so clangd 18 responses remain valid across repeated editor events. Explicit Refresh Analysis reopens the overlaid file.

- Restore the solver context from a single open solver when VS Code reloads on a mapped header.
- Show the extension version, active file, physical path, language mode, isolation setting, mapping and diagnostic sources in the status panel.
- Report individual language-switch failures without blocking other fragments.

# 0.3.0

- Analyze shared executable fragments such as postProcess.H with the solver's own compile command.
- Route diagnostics to the open symlink or physical path. Isolate mapped fragments by default after analysis. This can limit completion and formatting there.
- Yield native hover and definition requests on ordinary C++ solver and parent files to active LLVM clangd.
- Cover macro includes, fragment navigation and diagnostic recovery with optional v2606 integration tests.

# 0.2.0

- Detect the OpenFOAM source tree from solver and library paths, environment variables or a unique installation.
- Locate clangd, including versioned executables. Show both paths in the status output.
- Keep existing overrides and standard C++ editing by default.

The 0.1.0 navigation workflow was tested interactively with OpenFOAM v2606 in Docker on Apple Silicon. The 0.2.0 suite uses GCC, clangd 19 and a simulated editor. WSL and native Linux desktop checks are pending.

Install the VSIX on the workspace host. See the README for a quick navigation test.
