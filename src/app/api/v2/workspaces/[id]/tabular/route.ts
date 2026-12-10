/**
 * POST /api/v2/workspaces/[id]/tabular
 *
 * Body: { columns: [{ id, question }] }
 * Response: { review: TabularReview }
 */

import { NextRequest, NextResponse } from "next/server";
import { getCurrentUserId } from "@/lib/v2/workspace/auth";
import { getWorkspace, listDocuments } from "@/lib/v2/workspace/db";
import {
  generateTabularReview,
  detectConflicts,
  type TabularColumn,
} from "@/lib/v2/tabular/generator";

import {createClient} from "@/lib/supabase/server";
import {assertUserCanUseAi,consumeAiCall} from "@/lib/billing/gate";
import type {TabularReview} from "@/lib/v2/tabular/generator";
const demoReviews=new Map<string,TabularReview>();
export async function GET(_req:NextRequest,{params}:{params:Promise<{id:string}>}) {
  const {id}=await params, user=await getCurrentUserId();
  if (!await getWorkspace(id,user)) return NextResponse.json({error:"Dava bulunamadı."},{status:404});
  const db=await createClient();
  if(!db) return NextResponse.json({review:demoReviews.get(id)||null});
  const {data,error}=await db.from("tabular_reviews").select("columns,rows,source_delivery").eq("workspace_id",id).eq("user_id",user).order("created_at",{ascending:false}).limit(1).maybeSingle();
  if(error) return NextResponse.json({error:"Kayıtlı belge tablosu okunamadı."},{status:503});
  return NextResponse.json({review:data?{columns:data.columns,rows:data.rows,deliveries:data.source_delivery}:null});
}
export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = await getCurrentUserId();
  const ws = await getWorkspace(id, userId);
  if (!ws) return NextResponse.json({ error: "Workspace yok" }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const columns = body.columns as TabularColumn[];
  if (!Array.isArray(columns) || columns.length === 0) {
    return NextResponse.json({ error: "Kolon listesi boş" }, { status: 400 });
  }

  const documents = await listDocuments(id);
  if (documents.length === 0) {
    return NextResponse.json({ error: "Belge yok" }, { status: 400 });
  }

  try {
    const quota=await assertUserCanUseAi(userId,documents.length);
    if(!quota.allowed) return NextResponse.json({error:quota.reason},{status:402});
    const review = await generateTabularReview(documents, columns, ws);
    const withConflicts = detectConflicts(review);
    await consumeAiCall(userId,documents.length);
    const db=await createClient();
    if(db) await db.from("tabular_reviews").insert({workspace_id:id,user_id:userId,columns,rows:withConflicts.rows,source_delivery:withConflicts.deliveries}).throwOnError();
    else demoReviews.set(id,withConflicts);
    return NextResponse.json({ review: withConflicts });
  } catch (e) {
    return NextResponse.json(
      { error: String(e).slice(0, 300) },
      { status: 500 }
    );
  }
}
