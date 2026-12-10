/**
 * GET    /api/v2/workspaces/[id] — Workspace + documents + outputs + messages
 * PATCH  /api/v2/workspaces/[id] — Workspace alanı güncelle (preferences, title)
 */

import { NextRequest, NextResponse } from "next/server";
import {documentPreview} from "@/lib/v2/ingest/options";
import { getCurrentUserId } from "@/lib/v2/workspace/auth";
import {
  getWorkspace,
  updateWorkspace,
  listDocuments,
  listAgentOutputs,
  listAgentMessages,
  getLatestPetition,
} from "@/lib/v2/workspace/db";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = await getCurrentUserId();
  const ws = await getWorkspace(id, userId);
  if (!ws) {
    return NextResponse.json({ error: "Bulunamadı" }, { status: 404 });
  }
  const [documents, agentOutputs, agentMessages, petition] =
    await Promise.all([
      listDocuments(id),
      listAgentOutputs(id),
      listAgentMessages(id),
      getLatestPetition(id),
    ]);
  return NextResponse.json({
    workspace: ws,
    documents:_req.nextUrl.searchParams.get("view")==="display" ? documents.map(documentPreview) : documents,
    agentOutputs,
    agentMessages,
    petition,
  });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = await getCurrentUserId();
  const body = await req.json().catch(() => ({}));
  const ws=await getWorkspace(id,userId);
  if (!ws) return NextResponse.json({error:"Dava bulunamadı."},{status:404});
  if (ws.orchestration_status==="running" && Date.parse(ws.updated_at)>Date.now()-360000) return NextResponse.json({error:"Analiz bitince ayarlar güncellenebilir."},{status:409});
  const allowed = ["petitionLength","qualityMode","checkpointMode","enabledAgents","showInternalDialogs","showRawResponses","court","esasNo","method","evidenceMode","cacheEvidence","testRun"];
  const prefs = Object.fromEntries(Object.entries(body.preferences || {}).filter(([key])=>allowed.includes(key)));
  if (prefs.evidenceMode && !["text","originals","visuals"].includes(String(prefs.evidenceMode))) return NextResponse.json({error:"Geçersiz belge ayarı."},{status:400});
  const patch = Object.fromEntries(Object.entries(body).filter(([key,value])=>["title","case_description","case_type"].includes(key) && typeof value==="string"));
  const updated={...ws.preferences,...prefs};
  const changedInput=["method","evidenceMode","testRun","court","esasNo","enabledAgents","petitionLength","qualityMode"].some(k=>k in prefs && JSON.stringify(prefs[k])!==JSON.stringify((ws.preferences as unknown as Record<string,unknown>)[k])) || Object.entries(patch).some(([k,v])=>v!==ws[k as keyof typeof ws]);
  if(changedInput){delete updated.activeRunSince;updated.pendingCheckpoint=null;}
  try {await updateWorkspace(id,userId,{...patch,preferences:updated,...(changedInput?{orchestration_status:"idle",current_round:0}:{})},ws.updated_at);}
  catch {return NextResponse.json({error:"Ayarlar kaydedilemedi. Son dava durumunu yenileyip tekrar deneyin."},{status:409});}
  return NextResponse.json({ ok: true });
}
