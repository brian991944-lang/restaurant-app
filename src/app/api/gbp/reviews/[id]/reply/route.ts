/**
 * PUT    /api/gbp/reviews/:id/reply   { comment: string }  → post/overwrite owner reply
 * DELETE /api/gbp/reviews/:id/reply                         → remove owner reply
 *
 * :id = GbpReview.id (Google reviewId). Admin-only.
 *
 * Errors come back as { error: <code>, detail?: string } so the Reputación
 * card can say why a reply did not post, and every failure is logged.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { replyToReview, deleteReviewReply } from "@/lib/gbp/client";
import { STAFF_COOKIE, staffGateOn, verifyStaffSession } from "@/lib/staffSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * With the staff gate on, a signed manager session is the proof of Admin: it is
 * signed by the server and lasts the whole shift, while the 12-hour
 * `fusionista_admin` cookie the browser sets can run out mid-shift on a page
 * that stays open. With the gate off, the old cookie check stands.
 */
async function isAdmin(req: NextRequest): Promise<boolean> {
  if (staffGateOn()) {
    const s = await verifyStaffSession(req.cookies.get(STAFF_COOKIE)?.value);
    return s?.r === "manager";
  }
  return req.cookies.get("fusionista_admin")?.value === "true";
}

/** Google's own status and message out of a gfetch error, for the log and the card. */
function googleError(e: unknown): { status: number; detail: string } {
  const msg = e instanceof Error ? e.message : String(e);
  const status = Number(msg.match(/→ (\d{3}):/)?.[1] ?? 0);
  let detail = msg;
  const json = msg.slice(msg.indexOf("{"));
  try {
    const parsed = JSON.parse(json) as { error?: { status?: string; message?: string } };
    if (parsed?.error) detail = [parsed.error.status, parsed.error.message].filter(Boolean).join(": ");
  } catch {
    /* not JSON: keep the raw message */
  }
  if (/invalid_grant/i.test(msg)) detail = "invalid_grant: Google sign-in expired or was revoked";
  return { status, detail: detail.slice(0, 300) };
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await isAdmin(req))) {
    console.warn(`[gbp/reply] PUT ${id}: not admin (manager session missing or expired)`);
    return NextResponse.json({ error: "not_admin" }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as { comment?: string };
  const comment = body.comment?.trim();
  if (!comment) return NextResponse.json({ error: "comment_required" }, { status: 400 });
  if (comment.length > 4096) return NextResponse.json({ error: "comment_too_long" }, { status: 400 });

  const review = await prisma.gbpReview.findUnique({ where: { id }, select: { name: true } });
  if (!review) {
    console.warn(`[gbp/reply] PUT ${id}: review not in GbpReview`);
    return NextResponse.json({ error: "review_not_found" }, { status: 404 });
  }

  try {
    await replyToReview(review.name, comment);
  } catch (e) {
    const g = googleError(e);
    console.error(`[gbp/reply] PUT ${id}: Google refused (${g.status}) ${g.detail}`);
    return NextResponse.json({ error: "google", googleStatus: g.status, detail: g.detail }, { status: 502 });
  }

  const now = new Date();
  await prisma.gbpReview.update({ where: { id }, data: { replyComment: comment, replyTime: now } });
  console.log(`[gbp/reply] PUT ${id}: posted (${comment.length} chars)`);
  return NextResponse.json({ ok: true, replyComment: comment, replyTime: now });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await isAdmin(req))) return NextResponse.json({ error: "not_admin" }, { status: 403 });
  const review = await prisma.gbpReview.findUnique({ where: { id }, select: { name: true } });
  if (!review) return NextResponse.json({ error: "review_not_found" }, { status: 404 });

  try {
    await deleteReviewReply(review.name);
  } catch (e) {
    const g = googleError(e);
    console.error(`[gbp/reply] DELETE ${id}: Google refused (${g.status}) ${g.detail}`);
    return NextResponse.json({ error: "google", googleStatus: g.status, detail: g.detail }, { status: 502 });
  }
  await prisma.gbpReview.update({ where: { id }, data: { replyComment: null, replyTime: null } });
  return NextResponse.json({ ok: true });
}
