import { readFileSync, writeFileSync } from "node:fs";
const edit = (p, pairs) => {
  let s = readFileSync(p, "utf8").split("\r\n").join("\n");
  for (const [a, b] of pairs) {
    if (!s.includes(a)) throw new Error(p + " no match: " + a.slice(0, 70));
    s = s.split(a).join(b);
  }
  writeFileSync(p, s);
  console.log("patched " + p);
};

/* the guard belongs with the tools, not with one caller of them */
edit("lib/tools.ts", [
  [`export const byName = (n: string) => TOOLS.find((t) => t.name === n);`,
   `export const byName = (n: string) => TOOLS.find((t) => t.name === n);

/**
 * The ONLY way anything should call a tool. Validates existence, desk
 * permission and required arguments, and turns every failure into a structured
 * reason the model can act on.
 *
 * This lives here rather than in the runner because a tool body must be safe
 * from any caller: a truncated tool call once reached write_file as {} and blew
 * up on \`undefined.endsWith\`, which the model saw as an opaque TypeError.
 */
export async function invokeTool(
  ctx: Ctx,
  name: string,
  args: any,
  role: Role,
): Promise<{ ok: boolean; reason?: string } | unknown> {
  const tool = byName(name);
  if (!tool) return { ok: false, reason: \`no such tool '\${name}'\` };
  if (!canUse(tool, role))
    return { ok: false, reason: \`\${name} belongs to the \${ROLE_LABEL[tool.role]} desk, not yours\` };

  const missing = tool.params.required.filter(
    (k) => args?.[k] === undefined || args?.[k] === null || args?.[k] === "",
  );
  if (missing.length)
    return { ok: false, reason: \`missing required argument(s): \${missing.join(", ")}\` };

  try {
    return await tool.run(ctx, args);
  } catch (e) {
    // OUT_OF_CREDITS is control flow for the runner, not a tool failure
    if (e instanceof Error && e.message.startsWith("OUT_OF_CREDITS")) throw e;
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}`],
]);

edit("lib/run.ts", [
  [`import { byName, canUse, ROLE_LABEL, type Role } from "./tools";`,
   `import { invokeTool, ROLE_LABEL, type Role } from "./tools";`],
  [`          callTool: async (name, args) => {
            const tool = byName(name);
            if (!tool) return { ok: false, reason: \`no such tool '\${name}'\` };
            if (!canUse(tool, role))
              return { ok: false, reason: \`\${name} belongs to the \${ROLE_LABEL[tool.role]} desk, not yours\` };
            // Validate here, once, rather than in ten tool bodies. Without it a
            // missing field surfaces as "Cannot read properties of undefined"
            // and the model has no idea what to fix.
            const missing = tool.params.required.filter((k) => args?.[k] === undefined || args?.[k] === null);
            if (missing.length)
              return { ok: false, reason: \`missing required argument(s): \${missing.join(", ")}\` };
            return await tool.run(ctx, args);
          },`,
   `          callTool: (name, args) => invokeTool(ctx, name, args, role),`],
]);

edit("app/api/selftest/route.ts", [
  [`import { byName, canUse, jfetch, openaiSchemas, priceList, toolbook, TOOLS } from "@/lib/tools";`,
   `import { byName, canUse, invokeTool, openaiSchemas, priceList, toolbook, TOOLS } from "@/lib/tools";`],
  [`    const wf: any = await byName("write_file")!.run(ctx, {}).catch((e: any) => ({ threw: String(e.message) }));
    ok("write_file with no args fails safely, not with a TypeError",
      !String(wf?.threw ?? "").includes("Cannot read properties"),
      String(wf?.threw ?? "returned a value"));`,
   `    const wf: any = await invokeTool(ctx, "write_file", {}, "code");
    ok("missing args are rejected with a usable reason",
      wf?.ok === false && /missing required argument/.test(wf.reason), wf?.reason);
    const unknown: any = await invokeTool(ctx, "nope", {}, "code");
    ok("unknown tool is rejected", unknown?.ok === false && /no such tool/.test(unknown.reason));
    const wrongDesk: any = await invokeTool(ctx, "generate_image", { name: "x", prompt: "y" }, "audio");
    ok("wrong desk is rejected", wrongDesk?.ok === false && /belongs to the/.test(wrongDesk.reason));`],
]);
