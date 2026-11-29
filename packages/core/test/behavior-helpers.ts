import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A throwaway workspace on disk. */
export function tmpWorkspace(): { dir: string; write: (rel: string, text: string) => string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "truspec-behavior-"));
  return {
    dir,
    write(rel, text) {
      const full = join(dir, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
      return full;
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export const requestYaml = (name: string, path: string, extra = ""): string =>
  `name: ${name}\nmethod: GET\nurl: "http://api.test${path}"\n${extra}`;

export interface FakeReply {
  status?: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

/** A fetch whose replies the test controls, and which counts calls per path. */
export function fakeApi(routes: Record<string, FakeReply | (() => FakeReply)>): typeof globalThis.fetch & {
  calls: string[];
  set: (path: string, reply: FakeReply | (() => FakeReply)) => void;
} {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    const route = routes[url.pathname];
    if (!route) return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
    const r = typeof route === "function" ? route() : route;
    if (r.text !== undefined) {
      return new Response(r.text, { status: r.status ?? 200, headers: { "content-type": "text/plain", ...(r.headers ?? {}) } });
    }
    const body = r.body === undefined ? null : JSON.stringify(r.body);
    return new Response(body, {
      status: r.status ?? 200,
      headers: { ...(r.body === undefined ? {} : { "content-type": "application/json; charset=utf-8" }), ...(r.headers ?? {}) },
    });
  }) as typeof globalThis.fetch & { calls: string[]; set: (path: string, reply: FakeReply | (() => FakeReply)) => void };
  fn.calls = calls;
  fn.set = (path, reply) => {
    routes[path] = reply;
  };
  return fn;
}
