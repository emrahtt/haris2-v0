/**
 * GET  /api/v2/workspaces/[id]/petition/versions — versiyon listesi
 * POST /api/v2/workspaces/[id]/petition/versions — yeni versiyon kaydet (kullanıcı düzenlemesi)
 */

import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/v2/workspace/auth";
import {
  getWorkspace,
  getLatestPetition,
  savePetitionVersion,
} from "@/lib/v2/workspace/db";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = await getCurrentUserId();
  const ws = await getWorkspace(id, userId);
  if (!ws) return NextResponse.json({ error: "Workspace yok" }, { status: 404 });
  const latest = await getLatestPetition(id);
  // Şimdilik sadece latest döner (Sprint 14'te tüm versiyon listesi UI)
  return NextResponse.json({ latest });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = await getCurrentUserId();
  const ws = await getWorkspace(id, userId);
  if (!ws) return NextResponse.json({ error: "Workspace yok" }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const { markdown,baseVersion } = body as { markdown?: string; baseVersion?:number };
  if(ws.orchestration_status==="running") return NextResponse.json({error:"Analiz tamamlanınca taslağı kaydedin."},{status:409});
  if (!markdown || markdown.length < 10) {
    return NextResponse.json(
      { error: "Markdown içerik boş veya çok kısa" },
      { status: 400 }
    );
  }

  const latest = await getLatestPetition(id);
  const nextVersion = (latest?.version ?? 0) + 1;

  if(baseVersion!==undefined && baseVersion!==(latest?.version||0)) return NextResponse.json({error:"Dilekçenin yeni bir sürümü var. Taslağınız bu tarayıcıda saklandı."},{status:409});
  try { await savePetitionVersion(id, userId, {
    versionNumber: nextVersion,
    contentMarkdown: markdown,
    createdByAgent: "user",
  }); } catch { return NextResponse.json({error:"Sürüm kaydedilemedi. Güncel dava kaydını kontrol edin."},{status:409}); }

  return NextResponse.json({ ok: true, version: nextVersion });
}
