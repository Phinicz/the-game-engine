import { NextResponse } from "next/server";
import { clearSession, currentUser, login, setSession, signup, userById } from "@/lib/auth";
import { charge } from "@/lib/db";
import { keyStatus } from "@/lib/providers";
import { clientIp, limited, sameOrigin } from "@/lib/http";
import { priceList, toolsFor, type Role } from "@/lib/tools";
import { plannerConfig } from "@/lib/agents";

export const runtime = "nodejs";

const ROLES: Role[] = ["producer" as Role, "design", "art", "model3d", "audio", "code"];

export async function GET() {
  return NextResponse.json({
    user: await currentUser(),
    keys: keyStatus(),
    // the staff card used to hardcode "Opus 5"; report the truth instead
    models: {
      planner: plannerConfig().model,
      executor: process.env.EXEC_MODEL?.trim() || "deepseek-chat",
    },
    prices: priceList(),
    // what each desk can actually do - the office staff card reads this so it
    // shows the real tool set rather than a hardcoded blurb
    tools: Object.fromEntries(
      ROLES.map((r) => [
        r,
        toolsFor(r).map((t) => ({ name: t.name, credits: t.credits, what: t.what })),
      ]),
    ),
  });
}

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "bad origin" }, { status: 403 });
  const b = await req.json().catch(() => ({}));

  // Throttle by IP *and* by account. IP alone lets an attacker rotate
  // addresses; account alone lets them lock a victim out. scrypt makes every
  // guess expensive for us, so unbounded attempts are a DoS on ourselves.
  if (b.action !== "logout" && b.action !== "topup") {
    const email = String(b.email ?? "").toLowerCase();
    if (limited(`ip:${clientIp(req)}`, 20, 60_000) || limited(`acct:${email}`, 8, 60_000))
      return NextResponse.json({ error: "Too many attempts. Wait a minute." }, { status: 429 });
  }

  try {
    if (b.action === "logout") {
      await clearSession();
      return NextResponse.json({ ok: true });
    }

    /**
     * Raise your own budget.
     *
     * Credits meter how much work the studio does, but they were a one-way
     * door: 500 at signup and nothing afterwards, so hitting zero left the app
     * telling you to "top up" with nothing to top up from. On a self-hosted
     * studio the API bills are already yours - the meter is there to stop a
     * runaway plan spending your money by accident, not to sell you anything.
     * So you can refill it, and the UI says plainly that this is a budget and
     * not a purchase. A hosted deployment sets SELF_HOSTED=0 and wires Stripe.
     */
    if (b.action === "topup") {
      if (process.env.SELF_HOSTED === "0")
        return NextResponse.json({ error: "Top-ups are billed on this server." }, { status: 402 });
      const u = await currentUser();
      if (!u) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
      const add = Math.min(2000, Math.max(100, Number(b.amount) || 500));
      charge(u.id, -add); // a negative charge is a credit
      return NextResponse.json({ ok: true, credits: (userById(u.id)?.credits ?? 0) });
    }
    const user =
      b.action === "signup"
        ? signup(b.email ?? "", b.password ?? "", b.studio ?? "")
        : login(b.email ?? "", b.password ?? "");
    await setSession(user.id);
    return NextResponse.json({ ok: true, user });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "failed" },
      { status: 400 },
    );
  }
}
