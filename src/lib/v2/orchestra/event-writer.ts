import { deliveryOf } from "../providers/model-receipt";
import { uuid } from "../utils/uuid";
import type { StreamEvent } from "./engine";
import { AGENTS } from "./agents";
import { MODEL_REGISTRY } from "../providers";
import { consumeAiCall } from "@/lib/billing/gate";
import {
  getWorkspace,
  updateWorkspace,
  saveAgentMessage,
  saveAgentOutput,
  savePetitionVersion,
} from "../workspace/db";

export async function persistEvent(
  workspaceId: string,
  userId: string,
  event: StreamEvent,
): Promise<void> {
  switch (event.type) {
    case "round_start":
      await updateWorkspace(workspaceId, userId, { current_round: event.round });
      break;
    case "checkpoint": {
      const ws = await getWorkspace(workspaceId, userId);
      if (ws)
        await updateWorkspace(workspaceId, userId, {
          preferences: { ...ws.preferences, pendingCheckpoint: event.checkpoint },
        });
      break;
    }
    case "agent_done": {
      const agent = AGENTS[event.agentId];
      const modelInfo = MODEL_REGISTRY[agent.modelRole];
      await saveAgentOutput(
        workspaceId,
        userId,
        {
          agentId: event.agentId,
          round: event.round,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          status: "done",
          content: event.content,
          tokensUsed: event.tokensUsed,
          cost: event.cost,
          rawResponse: event.rawResponse,
        },
        {
          provider: modelInfo.provider,
          modelId: deliveryOf(event.rawResponse)?.model || modelInfo.modelId,
          systemPrompt: agent.systemPrompt,
        },
      );
      await consumeAiCall(userId, 1);
      const ws = await getWorkspace(workspaceId, userId);
      if (ws) {
        await updateWorkspace(workspaceId, userId, {
          total_cost_usd: Number(ws.total_cost_usd ?? 0) + (event.cost ?? 0),
          total_tokens_input: Number(ws.total_tokens_input ?? 0) + (event.tokensUsed?.input ?? 0),
          total_tokens_output:
            Number(ws.total_tokens_output ?? 0) + (event.tokensUsed?.output ?? 0),
        });
      }
      break;
    }
    case "agent_message":
      await saveAgentMessage(workspaceId, userId, {
        id: uuid(),
        from: event.from as "user" | "orchestrator",
        to: event.to as "broadcast",
        round: event.round,
        timestamp: new Date().toISOString(),
        content: event.content,
        type: event.messageType,
      });
      break;
    case "orchestrator_message":
      await saveAgentMessage(workspaceId, userId, {
        id: uuid(),
        from: "orchestrator",
        to: "broadcast",
        round: 1,
        timestamp: new Date().toISOString(),
        content: event.content,
        type: "synthesis",
      });
      break;
    case "petition_draft":
      await savePetitionVersion(workspaceId, userId, {
        versionNumber: event.version,
        contentMarkdown: event.markdown,
        qualityReport: event.quality,
        qualityScore:
          (event.quality as { summary?: { kalite_skoru?: number } })?.summary?.kalite_skoru ??
          undefined,
        createdByAgent: "dilekce_editoru",
      });
      break;
  }
}

// Aynı davanın olayları sıra ile yazılır. Akış kapanmadan son kayıt da beklenir.
export function eventWriter(id: string, userId: string) {
  let queue = Promise.resolve();
  let failure: unknown;
  return {
    append(event: StreamEvent) {
      queue = queue
        .then(async () => {
          if (!failure) await persistEvent(id, userId, event);
        })
        .catch((e) => {
          failure = e;
        });
    },
    async finish() {
      await queue;
      if (failure) throw failure;
    },
  };
}
