/**
 * POST /api/v2/workspaces/[id]/orchestrate
 *
 * 3-tur orkestra akışını başlatır, SSE (Server-Sent Events) ile event'leri
 * client'a yollar. UI workspace-client.tsx tarafında consume edilir.
 */

import {eventWriter} from "@/lib/v2/orchestra/event-writer";
import { NextRequest } from "next/server";
import { getCurrentUserId } from "@/lib/v2/workspace/auth";
import {
  getWorkspace, beginAnalysis,
  listDocuments,
  getLatestPetition,
  updateWorkspace,
} from "@/lib/v2/workspace/db";
import {
  runOrchestra,
  type StreamEvent,
} from "@/lib/v2/orchestra/engine";
import { assertUserCanUseAi } from "@/lib/billing/gate";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = await getCurrentUserId();
  const ws = await getWorkspace(id, userId);
  if (!ws) {
    return new Response(JSON.stringify({ error: "Bulunamadı" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }
  const quota = await assertUserCanUseAi(userId, 4);
  if (!quota.allowed) {
    return new Response(JSON.stringify({ error: quota.reason, quota }), {
      status: 402,
      headers: { "Content-Type": "application/json" },
    });
  }

  const documents = await listDocuments(id);

  if (!await beginAnalysis(id,userId,1)) return Response.json({error:"Dava üzerinde bir analiz zaten çalışıyor."},{status:409});
  const versionOffset=(await getLatestPetition(id))?.version || 0;
  await updateWorkspace(id,userId,{preferences:{...ws.preferences,activeRunSince:new Date().toISOString(),pendingCheckpoint:null}});
  const writer=eventWriter(id,userId);
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`));
        } catch {
          /* stream kapandı */
        }
      }, 15_000);

      let lastType = "";
      let lastRound: 1 | 2 | 3 | undefined;
      const emit = (event: StreamEvent) => {
        lastType = event.type;
        if (event.type === "round_start") lastRound = event.round;
        writer.append(event);
        try {
          if (event.type === "petition_draft") {
            console.log(
              `[SSE→] petition_draft v${event.version} · ${event.markdown?.length ?? 0} chars`
            );
          } else {
            console.log(`[SSE→] ${event.type}`);
          }
          const line = `data: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(line));
        } catch (e) {
          console.error("[SSE emit hatası]", e);
        }
      };

      try {
        await runOrchestra(
          {
            workspaceId: id,
            userId,
            caseTitle: ws.title,
            caseType: ws.case_type,
            caseDescription: [
              ws.case_description,
              ws.preferences?.court ? `Mahkeme: ${ws.preferences.court}` : "",
              ws.preferences?.esasNo ? `Esas: ${ws.preferences.esasNo}` : "",
            ]
              .filter(Boolean)
              .join("\n"),
            documents, versionOffset,
            preferences: {
              evidenceMode:ws.preferences?.evidenceMode, cacheEvidence:ws.preferences?.cacheEvidence, testRun:ws.preferences?.testRun,
              petitionLength:
                ws.preferences?.petitionLength ?? "standard",
              qualityMode: ws.preferences?.qualityMode ?? "strict",
              checkpointMode:
                ws.preferences?.checkpointMode ?? "ask_on_conflict",
              enabledAgents: ws.preferences?.enabledAgents ?? [],
              court: ws.preferences?.court,
              esasNo: ws.preferences?.esasNo,
            },
          },
          emit
        );
        await writer.finish();
        const finished = lastType === "completed";
        await updateWorkspace(id, userId, {
          orchestration_status: finished ? "completed" : "paused_for_user",
          current_round: finished ? 3 : (lastRound ?? 1),
        });
      } catch (e) {
        await writer.finish().catch(()=>{});
        emit({ type: "error", message: String(e) });
        await updateWorkspace(id, userId, {
          orchestration_status: "error",
        });
      } finally {
        closed = true;
        clearInterval(heartbeat);
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
