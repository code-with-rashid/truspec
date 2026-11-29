import { main } from "./dispatch";

export { main } from "./dispatch";

// `dist/index.js` is the published `bin`, and CI and the docs invoke it directly, so the entry
// point stays here. The dispatch itself lives in ./dispatch so tests can import it without this
// module's side effect running the CLI against the test runner's own argv.
//
// The exit code is set on `process.exitCode` and the loop is left to drain, rather than calling
// `process.exit()` straight after the last request. On Windows with Node 24, exiting while
// `fetch`'s keep-alive sockets are still closing trips a libuv assertion
// (`!(handle->flags & UV_HANDLE_CLOSING)`) that aborts the process: a gate that had passed
// exited with a garbage code, and one that had failed could not be told apart from a crash. The
// unref'd timer is only a backstop for a handle that never closes; it never delays a normal exit.
const finish = (code: number): void => {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 2000).unref();
};

main(process.argv.slice(2))
  .then(finish)
  .catch((e: unknown) => {
    process.stderr.write(`Error: ${e instanceof Error ? e.message : String(e)}\n`);
    finish(1);
  });
