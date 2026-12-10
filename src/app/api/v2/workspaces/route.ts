/**
 * POST /api/v2/workspaces — Yeni Matter Workspace oluştur
 * GET  /api/v2/workspaces — Kullanıcının workspace listesi
 */

import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/v2/workspace/auth";
import {
  listWorkspaces,
  createWorkspace,
} from "@/lib/v2/workspace/db";

export const runtime = "nodejs";

export async function GET() {
  try {
    const userId = await getCurrentUserId();
    const list = await listWorkspaces(userId);
    return NextResponse.json({ workspaces: list });
  } catch (e) {
    return NextResponse.json(
      { error: String(e) },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const userId = await getCurrentUserId();
    const body = await req.json().catch(() => ({}));
    const prefs = body.preferences ?? {};
    if(body.id!==undefined && !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(body.id)) return NextResponse.json({error:"Dava kodu geçersiz."},{status:400});
    const ws = await createWorkspace(userId, {
      id: body.id,
      title: body.title || "Yeni Dava Dosyası",
      case_description: body.case_description ?? "",
      case_type: body.case_type ?? "",
      preferences: {
        petitionLength: "standard",
        qualityMode: "strict",
        checkpointMode: "ask_on_conflict",
        showInternalDialogs: false,
        showRawResponses: false,
        enabledAgents: [],
        evidenceMode:["text","originals","visuals"].includes(prefs.evidenceMode)?prefs.evidenceMode:"text",
        method: prefs.method || "auto", cacheEvidence:prefs.cacheEvidence === true, testRun:prefs.testRun === true,
        court: prefs.court ?? "",
        esasNo: prefs.esasNo ?? "",
      },
    });
    return NextResponse.json({ workspace: ws }, { status: 201 });
  } catch (e) {
    return NextResponse.json(
      { error: String(e) },
      { status: 500 }
    );
  }
}
