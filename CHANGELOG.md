# 0.2.0

- Detect the OpenFOAM source tree from solver and library paths, environment variables or a unique installation.
- Locate clangd, including versioned executables. Show both paths in the status output.
- Keep existing overrides and standard C++ editing by default.

The 0.1.0 navigation workflow was tested interactively with OpenFOAM v2606 in Docker on Apple Silicon. The 0.2.0 suite uses GCC, clangd 19 and a simulated editor. WSL and native Linux desktop checks are pending.

Install the VSIX on the workspace host. See the README for a quick navigation test.
