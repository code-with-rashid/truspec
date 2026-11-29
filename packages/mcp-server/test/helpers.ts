import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server";

export function tmpWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), "truspec-mcp-behavior-"));
  return {
    dir,
    write(rel: string, text: string): string {
      const full = join(dir, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
      return full;
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export const requestYaml = (name: string, path: string, extra = "", method = "GET"): string =>
  `name: ${name}\nmethod: ${method}\nurl: "http://api.test${path}"\n${extra}`;

export interface FakeReply {
  status?: number;
  body?: unknown;
  text?: string;
}

export type FakeFetch = typeof globalThis.fetch & {
  calls: Array<{ method: string; url: string }>;
  set: (path: string, r: FakeReply) => void;
};

/** A fetch whose replies the test controls; records every call so a refused request can be proven unsent. */
export function fakeApi(routes: Record<string, FakeReply>): FakeFetch {
  const calls: Array<{ method: string; url: string }> = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
    calls.push({ method: (init?.method ?? "GET").toUpperCase(), url: url.toString() });
    const r = routes[url.pathname];
    if (!r) return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
    if (r.text !== undefined) {
      return new Response(r.text, { status: r.status ?? 200, headers: { "content-type": "text/plain" } });
    }
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: r.body === undefined ? {} : { "content-type": "application/json" },
    });
  }) as FakeFetch;
  fn.calls = calls;
  fn.set = (path, r) => {
    routes[path] = r;
  };
  return fn;
}

export async function connect(opts: {
  cwd: string;
  fetch?: typeof globalThis.fetch;
  env?: NodeJS.ProcessEnv;
}): Promise<Client> {
  const server = createServer({ cwd: opts.cwd, fetch: opts.fetch, env: opts.env ?? {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

export interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
}

// biome-ignore lint/suspicious/noExplicitAny: tool results are arbitrary JSON the tests probe freely
export async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ raw: ToolResult; text: string; json: Record<string, any> }> {
  const raw = (await client.callTool({ name, arguments: args })) as ToolResult;
  const text = raw.content[0]?.text ?? "";
  // biome-ignore lint/suspicious/noExplicitAny: see above
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* markdown or an error string */
  }
  return { raw, text, json };
}
