import {eventWriter} from "@/lib/v2/orchestra/event-writer";
/**
 * POST — Checkpoint sonrası orkestraya kaldığı turdan devam.
 *
 * Kullanıcının checkpoint kararı:
 *  - agent_message olarak kaydedilir,
 *  - scratchpad'e yazılır (böylece TUR 3 sentezinde "kullanıcı yönlendirmesi"
 *    olarak görünür),
 *  - userGuidance olarak engine'e iletilir.
 *
 * Kaldığı tur otomatik hesaplanır:
 *  - Hiç çıktı yoksa      → TUR 1
 *  - Sadece TUR 1 varsa    → TUR 2
 *  - TUR 2 çıktısı da varsa → TUR 3 (dilekçe sentezi)
 */

import { uuid } from "@/lib/v2/utils/uuid";
import { NextRequest } from "next/server";
import { getCurrentUserId } from "@/lib/v2/workspace/auth";
import {
  getWorkspace,
  listDocuments,
  listAgentOutputs, getLatestPetition,
  saveAgentMessage,
  updateWorkspace, beginAnalysis,
} from "@/lib/v2/workspace/db";
import { runOrchestra, type StreamEvent } from "@/lib/v2/orchestra/engine";
import type { AgentId } from "@/lib/v2/orchestra/agents";
import { writeToScratchpad } from "@/lib/v2/memory/db";
import { assertUserCanUseAi } from "@/lib/billing/gate";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Kullanıcı "belge içeriği olmasa bile devam et" dediyse pre-flight'ı atla. */
function isOverrideChoice(choice: string | undefined): boolean {
  if (!choice) return false;
  return /yine de devam/i.test(choice) || choice === "opt_override_unreadable";
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = await getCurrentUserId();
  const body = await req.json().catch(() => ({}));
  const { checkpointId, choice } = body as {
    checkpointId?: string;
    choice?: string;
  };

  const ws = await getWorkspace(id, userId);
  if (!ws) {
    return new Response(JSON.stringify({ error: "Bulunamadı" }), {
      status: 404,
    });
  }

  const quota = await assertUserCanUseAi(userId, 2);
  if (!quota.allowed) {
    return new Response(JSON.stringify({ error: quota.reason, quota }), {
      status: 402,
    });
  }

  if (checkpointId && ws.preferences?.pendingCheckpoint?.id !== checkpointId) return Response.json({error:"Kontrol noktası güncel değil. Davayı yenileyin."},{status:409});
  if (!await beginAnalysis(id,userId,ws.current_round || 1)) return Response.json({error:"Dava üzerinde bir analiz zaten çalışıyor."},{status:409});
  if (checkpointId && choice) {
    await saveAgentMessage(id, userId, {
      id: uuid(),
      from: "user",
      to: "orchestrator",
      round: 1,
      timestamp: new Date().toISOString(),
      content: `Checkpoint ${checkpointId.slice(0, 8)} kararı: ${choice}`,
      type: "directive",
    });
  }

  // Kullanıcının kararını scratchpad'e yaz → TUR 3 sentezi bunu görecek
  const guidance = choice && !isOverrideChoice(choice) ? choice : undefined;
  if (guidance) {
    try {
      await writeToScratchpad(id, userId, {
        writtenBy: "orchestrator",
        roundNumber: 1,
        topic: "checkpoint_kullanici_karari",
        content: `Kullanıcı checkpoint kararı: ${guidance}`,
        metadata: { checkpointId },
      });
    } catch (e) {
      console.warn("[Resume scratchpad yazma hatası]", e);
    }
  }

  const [documents, outputs] = await Promise.all([
    listDocuments(id),
    listAgentOutputs(id),
  ]);

  const rounds:Record<1|2, Map<AgentId,string>>={1:new Map(),2:new Map()};
  for(const result of outputs) {
    if(ws.preferences?.activeRunSince && result.startedAt < ws.preferences.activeRunSince) continue;
    if(result.content && (result.round===1 || result.round===2)) rounds[result.round].set(result.agentId,result.content);
  }
  const priorOutputs={} as Record<AgentId,string>;
  for(const contents of [rounds[1],rounds[2]]) for(const [agent,text] of contents) priorOutputs[agent]=[priorOutputs[agent],text].filter(Boolean).join("\n\n");
  let startRound:1|2|3=ws.current_round===3?3:ws.current_round===2?2:1;
  if(checkpointId && rounds[1].size && ws.current_round===1) startRound=2;
  if(checkpointId && ws.current_round===2) startRound=3;
  const completedAgents={1:[...rounds[1].keys()],2:[...rounds[2].keys()]};
  const versionOffset=(await getLatestPetition(id))?.version || 0;

  await updateWorkspace(id,userId,{preferences:{...ws.preferences,pendingCheckpoint:null}});
  const writer=eventWriter(id,userId);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let lastType = "";
      let lastRound: 1 | 2 | 3 | undefined;
      const emit = (event: StreamEvent) => {
        lastType = event.type;
        if (event.type === "round_start") lastRound=event.round;
        writer.append(event);
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); } catch { /* Kullanıcı ayrıldığında kayıt devam eder. */ }
      };
      try {
        await runOrchestra(
          {
            workspaceId: id,
            userId,
            caseTitle: ws.title,
            caseType: ws.case_type,
            caseDescription: ws.case_description,
            documents,
            resumeFromRound: startRound,
            priorOutputs, completedAgents, versionOffset,
            // Kullanıcının gerçek checkpoint modunu koru: "always_ask" seçmişse
            // sonraki tur sonunda tekrar durup sorar.
            preferences: {
              evidenceMode:ws.preferences?.evidenceMode, cacheEvidence:ws.preferences?.cacheEvidence, testRun:ws.preferences?.testRun,
              petitionLength: ws.preferences?.petitionLength ?? "standard",
              qualityMode: ws.preferences?.qualityMode ?? "strict",
              checkpointMode:
                ws.preferences?.checkpointMode ?? "ask_on_conflict",
              enabledAgents: ws.preferences?.enabledAgents ?? [],
              court: ws.preferences?.court,
              esasNo: ws.preferences?.esasNo,
            },
            userGuidance: guidance,
            forceContinue: isOverrideChoice(choice),
          },
          emit
        );
        await writer.finish();
        const finished = lastType === "completed";
        await updateWorkspace(id, userId, {
          orchestration_status: finished ? "completed" : "paused_for_user",
          current_round: finished ? 3 : (lastRound ?? startRound),
        });
      } catch (e) {
        await writer.finish().catch(()=>{});
        emit({ type: "error", message: String(e) });
        await updateWorkspace(id, userId, { orchestration_status: "error" });
      } finally {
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
