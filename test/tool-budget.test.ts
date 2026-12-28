import assert from "node:assert/strict";
import { test } from "node:test";
import memoryExtension from "../extensions/memory.ts";

interface Definition {
  name: string;
  description: string;
  parameters: unknown;
  exposure?: string;
  promptGuidelines?: string[];
}

function host(search = true) {
  const tools: Definition[] = [];
  const hooks: Record<string, (event: unknown, ctx?: unknown) => unknown> = {};
  let active: string[] = [];
  memoryExtension({
    registerTool(tool: Definition) { tools.push(tool); if (!tool.exposure) active.push(tool.name); },
    registerCommand() {}, on(name: string, fn: (event: unknown) => void) { hooks[name] = fn; },
    getAllTools: () => search ? [...tools, { name: "tool_search", reachesTools: () => "all" }] : tools,
    getActiveTools: () => active, setActiveTools: (names: string[]) => { active = names; },
  } as never);
  const start = (prompt = "", entries: object[] = []) => hooks.before_agent_start?.({ prompt }, { sessionManager: { buildContextEntries: () => entries } });
  return { tools, start, hooks, active: () => active };
}

test("only write and search contribute to opening size; no loader preserves all five tools", () => {
  const h = host();
  h.start("memory_restore and memory_read are mentioned");
  const direct = h.tools.filter(t => h.active().includes(t.name));
  const size = direct.reduce((sum, { name: n, description: d, parameters: p, promptGuidelines = [] }) => sum + JSON.stringify({ n, d, p }).length + promptGuidelines.join("\n").length, 0);
  assert.ok(size <= 1063, String(size));
  assert.deepEqual(h.active(), ["memory_write", "memory_search", "tool_search"]);
  const old = host(false);
  old.start();
  assert.equal(old.active().length, 5);
});

for (const route of ["declared", "stored", "steered", "bash", "injector"]) test(`memory skill loads recovery tools via ${route}`, () => {
  const saved = process.env.PI_SUBAGENT_SKILLS;
  if (route === "injector") process.env.PI_SUBAGENT_SKILLS = '["memory"]';
  const h = host();
  if (saved === undefined) delete process.env.PI_SUBAGENT_SKILLS;
  else process.env.PI_SUBAGENT_SKILLS = saved;
  if (route === "injector") h.hooks.before_agent_start!({ prompt: "task", systemPromptOptions: { skills: [{ name: "memory" }] } }, { sessionManager: { buildContextEntries: () => [] } });
  const text = '<skill name="memory" location="/x">use memory_forget and memory_restore</skill>';
  const message = { role: "custom", customType: "pi-herdr-agents:declared-skills", content: [{ type: "text", text }] };
  if (route === "declared") h.hooks.before_agent_start!({ messageType: "custom", message }, { sessionManager: { buildContextEntries: () => [] } });
  if (route === "stored") h.start("task", [{ ...message, type: "custom_message" }]);
  if (route === "steered") assert.match(JSON.stringify(h.hooks.message_end?.({ message: { role: "user", content: text } })) ?? "", /memory_forget is loaded/);
  if (route === "bash") h.hooks.tool_result!({ toolName: "bash", input: { command: 'cat "/skills/memory/SKILL.md"' }, content: message.content });
  assert.ok(h.active().includes("memory_forget"));
  assert.ok(h.active().includes("memory_restore"));
});

test("the truncation notice brings read, the memory skill brings deletion and undo, and selections stick", () => {
  const h = host();
  h.start("", [{ type: "custom_message", customType: "memory-context", content: "… (truncated — read the full file with memory_read)\nNot shown, in demo: omitted (line 2, 1 entry)." }]);
  assert.ok(h.active().includes("memory_read"));
  assert.ok(!h.active().includes("memory_forget"));
  h.hooks.tool_result!({ toolName: "read", input: { path: "/skills/memory/SKILL.md" }, content: [{ type: "text", text: "memory_forget / memory_restore" }] });
  h.start();
  assert.equal(new Set(h.active()).size, 6);
  const slash = host();
  slash.start('<skill name="maintaining-pi-setup" location="/x">');
  assert.ok(slash.active().includes("memory_forget"));
});
