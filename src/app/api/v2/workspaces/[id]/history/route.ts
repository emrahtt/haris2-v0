import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/v2/workspace/auth";
import { getWorkspace } from "@/lib/v2/workspace/db";
import { createClient } from "@/lib/supabase/server";
type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  if (!(await getWorkspace(id, await getCurrentUserId())))
    return NextResponse.json({ error: "Dava bulunamadı." }, { status: 404 });
  const db = await createClient();
  if (!db)
    return NextResponse.json(
      { error: "Kalıcı adım geçmişi için Supabase bağlantısı gerekir." },
      { status: 503 },
    );
  const step = req.nextUrl.searchParams.get("step");
  if (step) {
    const { data, error } = await db.rpc("haris_case_preview", { p_workspace: id, p_step: step });
    return error
      ? NextResponse.json({ error: "Adım okunamadı." }, { status: 404 })
      : NextResponse.json(data);
  }
  let query = db
    .from("case_steps")
    .select("step,parent_step,continued_from,label,created_at")
    .eq("workspace_id", id)
    .order("step", { ascending: false })
    .limit(50);
  const before = req.nextUrl.searchParams.get("before");
  if (before) query = query.lt("step", before);
  const { data, error } = await query;
  return error
    ? NextResponse.json(
        { error: "Adım geçmişi okunamadı. Veritabanı güncellemesini kontrol edin." },
        { status: 503 },
      )
    : NextResponse.json({ steps: data });
}
export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const db = await createClient();
  if (!db || !(await getWorkspace(id, await getCurrentUserId())))
    return NextResponse.json({ error: "Dava bulunamadı." }, { status: 404 });
  const { step, head } = await req.json();
  if (![step, head].every((n) => Number.isSafeInteger(n) && n > 0))
    return NextResponse.json({ error: "Adım kodu geçersiz." }, { status: 400 });
  const { data, error } = await db.rpc("haris_case_continue", {
    p_workspace: id,
    p_step: step,
    p_expected_head: head,
  });
  return error
    ? NextResponse.json({ error: error.message }, { status: 409 })
    : NextResponse.json({ step: data });
}
