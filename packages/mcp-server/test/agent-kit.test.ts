import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const kit = join(resolve(import.meta.dirname, "..", "..", ".."), "examples", "agent-kit");
const read = (rel: string): string => readFileSync(join(kit, rel), "utf8");

describe("examples/agent-kit", () => {
  it("ships every file the README promises", () => {
    for (const f of [
      "README.md",
      "AGENTS.snippet.md",
      "CODEOWNERS.example",
      "mcp.config.example.json",
      ".claude/settings.snippet.json",
      ".claude/skills/truspec-behavior/SKILL.md",
    ]) {
      expect(existsSync(join(kit, f)), f).toBe(true);
    }
  });

  it("its JSON files parse", () => {
    const mcp = JSON.parse(read("mcp.config.example.json")) as {
      mcpServers: { truspec: { command: string; env: Record<string, string> } };
    };
    expect(mcp.mcpServers.truspec.command).toBe("npx");
    expect(Object.keys(mcp.mcpServers.truspec.env)).toEqual(
      expect.arrayContaining(["TRUSPEC_ALLOW_HOSTS", "TRUSPEC_AUDIT_LOG", "TRUSPEC_ACTOR"]),
    );
    const settings = JSON.parse(read(".claude/settings.snippet.json")) as {
      hooks: { Stop: Array<{ hooks: Array<{ type: string; command: string }> }> };
    };
    expect(settings.hooks.Stop[0]?.hooks[0]?.type).toBe("command");
    expect(settings.hooks.Stop[0]?.hooks[0]?.command).toMatch(/truspec verify .*--hook/);
  });

  it("the skill has frontmatter with a name and a description, and forbids the shortcuts", () => {
    const text = read(".claude/skills/truspec-behavior/SKILL.md").replace(/\r\n/g, "\n");
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
    expect(fm).toBeTruthy();
    expect(fm?.[1]).toMatch(/^name: truspec-behavior$/m);
    expect(fm?.[1]).toMatch(/^description: .{20,}/m);
    expect(text).toMatch(/never (hand-)?edit/i);
    expect(text).toContain("truspec approve");
  });

  it("the snippets state the same rules", () => {
    expect(read("AGENTS.snippet.md")).toContain("truspec verify");
    expect(read("AGENTS.snippet.md")).toMatch(/never .*approve/i);
    expect(read("CODEOWNERS.example")).toContain("*.behavior.yaml");
  });
});
