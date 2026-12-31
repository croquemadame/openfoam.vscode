import { spawn } from "node:child_process";
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";
import { pathToFileURL } from "node:url";
import { dirname } from "node:path";
export function server(
  binary: string,
  root: string,
  publish: (p: any) => void,
  log: (s: string) => void,
  failed: (s: string) => void,
  flags: string[] = [],
) {
  const child = spawn(
    binary,
    ["--background-index=false", "--log=error", "-j=2", ...flags],
    { cwd: dirname(root), stdio: "pipe" },
  );
  let stopped = false;
  const rpc = createMessageConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin),
  );
  child.stderr.on("data", (d) => log(String(d)));
  child.on("error", (e) => {
    if (!stopped) failed(e.message);
  });
  child.on("exit", (code) => {
    if (!stopped) failed("clangd exited (" + code + ")");
  });
  rpc.onError((e) => log(String(e)));
  rpc.onNotification("textDocument/publishDiagnostics", publish);
  rpc.listen();
  const ready = rpc
    .sendRequest("initialize", {
      processId: process.pid,
      rootUri: pathToFileURL(dirname(root)).href,
      capabilities: {
        textDocument: {
          publishDiagnostics: { versionSupport: true },
          hover: { contentFormat: ["markdown", "plaintext"] },
        },
      },
    })
    .then(() => rpc.sendNotification("initialized", {}));
  ready.catch((e) => {
    if (!stopped) failed(String(e));
  });
  const open = new Set<string>();
  return {
    async update(uri: string, text: string, version: number) {
      await ready;
      if (stopped) return;
      if (open.has(uri))
        await rpc.sendNotification("textDocument/didChange", {
          textDocument: { uri, version },
          wantDiagnostics: true,
          contentChanges: [{ text }],
        });
      else {
        open.add(uri);
        await rpc.sendNotification("textDocument/didOpen", {
          textDocument: { uri, version, text, languageId: "cpp" },
        });
      }
    },
    async query(
      kind: string,
      uri: string,
      line: number,
      character: number,
    ): Promise<any> {
      await ready;
      if (stopped) return;
      return rpc.sendRequest("textDocument/" + kind, {
        textDocument: { uri },
        position: { line, character },
      });
    },
    close(uri: string) {
      if (open.delete(uri))
        rpc
          .sendNotification("textDocument/didClose", { textDocument: { uri } })
          .catch((e) => log(String(e)));
    },
    dispose() {
      stopped = true;
      const deadline = setTimeout(() => {
        rpc.dispose();
        child.kill();
      }, 1500);
      deadline.unref();
      child.once("exit", () => {
        clearTimeout(deadline);
        rpc.dispose();
      });
      ready
        .then(() => rpc.sendRequest("shutdown"))
        .then(() => rpc.sendNotification("exit"))
        .catch(() => child.kill());
    },
  };
}
