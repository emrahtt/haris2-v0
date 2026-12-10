import {buildSourcePacket,evidenceInstructions,type SourcePacket} from "@/lib/v2/orchestra/source-packet";
import { withModelActivity } from "@/lib/v2/providers/record-activity";
import type { ModelActivity } from "@/lib/v2/providers/model-receipt";
import {callEvidenceModel} from "@/lib/v2/providers/evidence-call";
/**
 * POST /api/v2/workspaces/[id]/chat
 *
 * Faz 13.5 — Fable 5 + Prompt Caching + 50 mesaj hafıza
 *
 * OPTIMIZASYON:
 *   - Stable prefix (system + memory + docs) cache_control ile işaretlenir (%90 tasarruf)
 *   - Konuşma geçmişi: son 70 mesaj tam + öncesi rolling summary
 *   - Fable 5 effort: "medium" (routine chat için)
 *   - Retry + fallback
 *
 * Prompt yapısı (cache friendly):
 *   1. STABLE (cache'lenir):
 *      - System prompt (agent role)
 *      - Matter memory block
 *      - Belgelerin tam metni
 *      - Ajan çıktıları
 *      - Chat summary (varsa)
 *   2. VOLATILE (cache dışı):
 *      - Konuşma geçmişi (son 70)
 *      - Kullanıcının yeni mesajı
 */

import { NextRequest, NextResponse } from "next/server";
import { uuid } from "@/lib/v2/utils/uuid";
import { getCurrentUserId } from "@/lib/v2/workspace/auth";
import {
  getWorkspace,
  listDocuments,
  listAgentOutputs,
  listAgentMessages,
  saveAgentMessage,
} from "@/lib/v2/workspace/db";
import { AGENTS, type AgentId } from "@/lib/v2/orchestra/agents";
import { MODEL_REGISTRY } from "@/lib/v2/providers";
import { callAnthropicOptimized } from "@/lib/v2/providers/anthropic-client";
import { getMatterMemory, readScratchpad } from "@/lib/v2/memory/db";
import { prepareChatMemory } from "@/lib/v2/memory/summarizer";
import { buildMemoryPromptBlock } from "@/lib/v2/memory/prompt-builder";
import { retrieve, formatRetrievalForPrompt } from "@/lib/v2/rag/retriever";
import { assertUserCanUseAi, consumeAiCall } from "@/lib/billing/gate";
import type { RetrievalResult } from "@/lib/v2/rag/types";
import type { VaultDocument } from "@/lib/v2/state/workspace-state";
import type { AnthropicMessage } from "@/lib/v2/providers/anthropic-client";

export const runtime = "nodejs";
export const maxDuration = 180;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = await getCurrentUserId();
  const body = await req.json().catch(() => ({}));
  const { content, mentionedAgents = [] } = body as {
    content: string;
    mentionedAgents: AgentId[];
  };

  if (!content?.trim()) {
    return NextResponse.json({ error: "İçerik boş" }, { status: 400 });
  }

  const quota = await assertUserCanUseAi(userId, 1);
  if (!quota.allowed) {
    return NextResponse.json(
      { error: quota.reason, reply: quota.reason, quota },
      { status: 402 }
    );
  }

  const ws = await getWorkspace(id, userId);
  if (!ws) {
    return NextResponse.json({ error: "Workspace yok" }, { status: 404 });
  }

  // Kullanıcı mesajını kaydet
  await saveAgentMessage(id, userId, {
    id: uuid(),
    from: "user",
    to: mentionedAgents[0] ?? "orchestrator",
    round: (ws.current_round || 1) as 1 | 2 | 3,
    timestamp: new Date().toISOString(),
    content,
    type: "user_chat",
  });

  // Context çekimi (paralel) — Faz 13.6: RAG retrieve de dahil
  const activity: ModelActivity[] = [];
  const [documents, agentOutputs, allMessages, matterMemory, scratchpad, ragResult] =
    await Promise.all([
      listDocuments(id),
      listAgentOutputs(id),
      listAgentMessages(id),
      getMatterMemory(id, userId),
      readScratchpad(id, userId),
      // RAG: kullanıcının sorusuna göre matter + global chunks
      withModelActivity(activity, () => retrieve({
        workspaceId: id,
        query: content,
        matterK: 6,
        globalK: 4,
        minSimilarity: 0.55,
        includeGlobal: true,
      })).catch((err) => {
        console.warn("[chat RAG hata]", err);
        return { matter: [], global: [], query: content, totalHits: 0, durationMs: 0 };
      }),
    ]);

  const ragBlock = formatRetrievalForPrompt(ragResult);

  // Rolling summary: 50 mesaj tam + öncesi özet
  const { summary: chatSummary, recentMessages } = await withModelActivity(activity, () => prepareChatMemory(id, userId, allMessages));

  // Hedef ajan
  const targetAgentId: AgentId =
    mentionedAgents.length > 0 ? mentionedAgents[0] : "orchestrator";
  const agent = AGENTS[targetAgentId];
  const modelInfo = MODEL_REGISTRY[agent.modelRole];

  // Memory prompt bloğu
  const memoryPromptBlock = buildMemoryPromptBlock(
    matterMemory,
    scratchpad,
    chatSummary
  );

  // Belgeler kategorize
  const readyDocs = documents.filter(
    (d) => d.status === "ready" && d.extractedText && d.extractedText.length > 50
  );
  const errorDocs = documents.filter((d) => d.status === "error");
  const pendingDocs = documents.filter(
    (d) =>
      d.status === "uploading" ||
      d.status === "extracting" ||
      d.status === "classifying"
  );

  let packet: SourcePacket;
  try { packet = await buildSourcePacket(id,userId,documents,ws.preferences); }
  catch(e) { return NextResponse.json({error:String(e)},{status:422}); }
  const documentContext = packet.coverage.join("\n")+"\n"+evidenceInstructions;

  // Hata + bekleyen belgeler bilgisi
  let docStatusInfo = "";
  if (errorDocs.length > 0) {
    docStatusInfo += `\n\n⚠️ **${errorDocs.length} belge HATA durumunda**:\n${errorDocs
      .map((d) => `- ${d.filename}: ${d.errorMessage ?? "bilinmeyen"}`)
      .join("\n")}`;
  }
  if (pendingDocs.length > 0) {
    docStatusInfo += `\n\n⏳ **${pendingDocs.length} belge işleniyor**:\n${pendingDocs
      .map((d) => `- ${d.filename} (${d.status})`)
      .join("\n")}`;
  }

  // Ajan çıktıları özeti
  const outputsSummary = agentOutputs.length
    ? agentOutputs
        .slice(0, 5)
        .map(
          (o) =>
            `### ${AGENTS[o.agentId].displayName} (TUR ${o.round})\n${(
              o.content ?? ""
            ).slice(0, 1500)}`
        )
        .join("\n\n")
    : "(henüz ajan çıktısı yok)";

  // ─── STABLE PREFIX (cache'lenecek) ─────────────────────
  const systemPrompt = agent.systemPrompt;

  const stableContext = `# WORKSPACE BAĞLAMI

## Dava
**Başlık:** ${ws.title}
${ws.case_description ? `**Açıklama:** ${ws.case_description}\n` : ""}
**Durum:** ${ws.status} · TUR ${ws.current_round || 0}/3
**Belge sayısı:** ${documents.length} (${readyDocs.length} hazır, ${errorDocs.length} hata, ${pendingDocs.length} işleniyor)
${docStatusInfo}

## Belgelerin TAM METNİ

${documentContext}

## Önceki Ajan Çıktıları (Orkestra TUR'larından)
${outputsSummary}

${memoryPromptBlock}

${ragBlock ? `\n---\n\n# İLGİLİ REFERANSLAR (Semantic Search)\n\n${ragBlock}` : ""}

---

# TALİMATLAR

${
  targetAgentId === "orchestrator"
    ? `Orkestra Şefi olarak yukarıdaki BELGE METİNLERİNİ DETAYLI INCELEYEREK ve KONUŞMA GEÇMİŞİNİ HATIRLAYARAK kullanıcıya doğal Türkçe yanıt ver. Kıdemli ortak avukat tonunda konuş.

ÖNEMLİ KURALLAR:
1. Yukarıda **belgelerin tam metni** yazıyor — onları gerçekten oku, "okuyamadım" deme
2. Yukarıda **memory + konuşma geçmişi** var — daha önce söylediklerini HATIRLA, aynı soruyu tekrar sorma
3. Kullanıcı zaten cevapladıysa TEKRAR SORMA, o cevabı kullan
4. Belgelerden somut alıntı yap (sayfa, paragraf belirt)
5. Bir sorudan diğerine ilerle, döngü yapma
6. Her yanıtta en fazla 1-2 yeni soru sor
7. Hata durumundaki belgeler varsa uyar`
    : `${agent.displayName} olarak yukarıdaki belgelerin tam metnini ve KONUŞMA GEÇMİŞİNİ inceleyerek kendi uzmanlık alanından yanıt ver.

KURALLAR:
1. Konuşma geçmişindeki bilgileri HATIRLA, tekrarlama
2. Belgelerden somut alıntı yap
3. Kullanıcı bir konuyu cevapladıysa aynı soruyu tekrar sorma
4. Kısa ve öz ol`
}`;

  // Cacheable prefix = system + stable context (byte-identical her istekte)
  const cacheablePrefix = systemPrompt + "\n\n---\n\n" + stableContext;

  // ─── VOLATILE PART ─────────────────────────────────────
  // Konuşma geçmişi (son 70) → Anthropic message formatına çevir
  const historyForApi: AnthropicMessage[] = recentMessages
    .slice(0, -1) // son mesaj (kullanıcının şimdiki) hariç
    .map((m) => ({
      role: m.from === "user" ? ("user" as const) : ("assistant" as const),
      content: m.content,
    }));

  try {
    if (modelInfo.provider === "anthropic") {
      // Fable 5 + cache + effort
      const result = await callAnthropicOptimized({
        role: agent.modelRole,
        cacheablePrefix,
        userMessage: content,
        evidence:packet,
        cacheEvidence:ws.preferences.cacheEvidence,
        conversationHistory: historyForApi,
        maxTokens: ws.preferences.testRun ? 900 : 4000,
        effort: modelInfo.supportsEffort ? "medium" : undefined,
      });

      const receipt = { ...result.rawResponse.sourceDelivery, activity };
      const messageId = uuid();
      // Yanıtı kaydet
      await saveAgentMessage(id, userId, {
        id: messageId,
        from: targetAgentId === "orchestrator" ? "orchestrator" : targetAgentId,
        to: "user",
        round: (ws.current_round || 1) as 1 | 2 | 3,
        timestamp: new Date().toISOString(),
        content: result.content,
        sourceDelivery: receipt,
        type: "agent_chat",
      });

      await consumeAiCall(userId, 1);
      const citedReply = appendFootnotes(result.content, ragResult, documents);

      return NextResponse.json({
        messageId, sourceDelivery: receipt,
        reply: citedReply,
        rawResponse: result.rawResponse,
        tokensUsed: {
          input: result.usage.inputTokens,
          output: result.usage.outputTokens,
          cacheWrite: result.usage.cacheCreationTokens,
          cacheRead: result.usage.cacheReadTokens,
        },
        cost: result.cost,
        cacheSavings: result.cacheSavings,
        cacheHitRate: result.cacheHitRate,
        agent: {
          id: targetAgentId,
          displayName: agent.displayName,
          model: result.modelUsed,
        },
        contextStats: {
          documentsTotal: documents.length,
          documentsReady: readyDocs.length,
          documentsError: errorDocs.length,
          documentsPending: pendingDocs.length,
          totalCharsSent: cacheablePrefix.length + packet.text.length,
          memoryBlocks:
            matterMemory.entities.length +
            matterMemory.facts.length +
            matterMemory.decisions.length +
            matterMemory.userNotes.length +
            matterMemory.preferences.length +
            matterMemory.insights.length,
          scratchpadEntries: scratchpad.length,
          chatSummaryUsed: !!chatSummary,
          recentMessagesCount: recentMessages.length,
        },
        citations: {
          matter: ragResult.matter.map((h) => ({
            documentId: h.documentId,
            filename: documents.find((d) => d.id === h.documentId)?.filename ?? "?",
            sectionTitle: h.sectionTitle,
            pageNumber: h.pageNumber,
            snippet: h.content.slice(0, 200),
            similarity: h.similarity,
          })),
          global: ragResult.global.map((h) => ({
            id: h.id,
            category: h.category,
            title: h.title,
            court: h.court,
            caseNo: h.caseNo,
            lawName: h.lawName,
            articleNo: h.articleNo,
            date: h.date,
            url: h.url,
            snippet: h.content.slice(0, 200),
            similarity: h.similarity,
          })),
          totalHits: ragResult.totalHits,
          durationMs: ragResult.durationMs,
        },
      });
    }

    // OpenAI fallback (drafter için değişebilir)
    const questionWithHistory=[...historyForApi.map(m=>m.role+" · "+m.content),"user · "+content].join("\n\n");
    const result = await callEvidenceModel(modelInfo,cacheablePrefix,questionWithHistory,packet,ws.preferences.testRun ? 900 : 4000);
    await consumeAiCall(userId,1);
    const receipt = { ...result.rawResponse.sourceDelivery, activity };
    const messageId = uuid();

    await saveAgentMessage(id, userId, {
      id: messageId,
      from: targetAgentId === "orchestrator" ? "orchestrator" : targetAgentId,
      to: "user",
      round: (ws.current_round || 1) as 1 | 2 | 3,
      timestamp: new Date().toISOString(),
      content: result.content,
        sourceDelivery: receipt,
      type: "agent_chat",
    });

    return NextResponse.json({
      messageId, sourceDelivery: receipt,
      reply: appendFootnotes(result.content, ragResult, documents),
      rawResponse: result.rawResponse,
      tokensUsed: result.tokensUsed,
      cost: result.cost,
      agent: {
        id: targetAgentId,
        displayName: agent.displayName,
        model: receipt.model,
      },
      contextStats: {
        documentsTotal: documents.length,
        documentsReady: readyDocs.length,
        documentsError: errorDocs.length,
        documentsPending: pendingDocs.length,
        totalCharsSent: cacheablePrefix.length + packet.text.length,
      },
      citations: {
        matter: ragResult.matter.map((h) => ({
          documentId: h.documentId,
          filename: documents.find((d) => d.id === h.documentId)?.filename ?? "?",
          sectionTitle: h.sectionTitle,
          pageNumber: h.pageNumber,
          snippet: h.content.slice(0, 200),
          similarity: h.similarity,
        })),
        global: ragResult.global.map((h) => ({
          id: h.id,
          category: h.category,
          title: h.title,
          court: h.court,
          caseNo: h.caseNo,
          lawName: h.lawName,
          articleNo: h.articleNo,
          date: h.date,
          url: h.url,
          snippet: h.content.slice(0, 200),
          similarity: h.similarity,
        })),
        totalHits: ragResult.totalHits,
      },
    });
  } catch (e) {
    const errStr = String(e);
    // Server console'a detay logu (CMD'de görünsün)
    console.error("[CHAT API HATA]");
    console.error("  Ajan:", targetAgentId);
    console.error("  Model role:", agent.modelRole);
    console.error("  Model spec:", `${modelInfo.provider}:${modelInfo.modelId}`);
    console.error("  Display:", modelInfo.displayName);
    console.error("  Anthropic base:", process.env.ANTHROPIC_BASE_URL || "default");
    console.error("  Hata:", errStr.slice(0, 500));

    // Kullanıcı dostu mesaj
    let userMsg = errStr;
    if (errStr.includes("404")) {
      userMsg = `❌ Model "${modelInfo.modelId}" ${modelInfo.provider === "anthropic" ? "OneProvider'da" : "OpenAI'da"} bulunamadı.\n\nÇözüm: .env.local'de HARIS_${agent.modelRole.toUpperCase()}_MODEL değerini kontrol et. Çalışan modeller: claude-opus-4-8, claude-opus-4-7, claude-opus-4-6, claude-sonnet-4-6.`;
    } else if (errStr.includes("401") || errStr.includes("403")) {
      userMsg = `🔑 API key geçersiz veya süresi dolmuş (${modelInfo.provider}).\n\nÇözüm: .env.local'de ANTHROPIC_API_KEY veya OPENAI_API_KEY kontrol et.`;
    } else if (errStr.includes("429")) {
      userMsg = `⏸ Rate limit — çok fazla istek. 30 saniye bekleyip tekrar dene.`;
    } else if (errStr.includes("500") || errStr.includes("502") || errStr.includes("503")) {
      userMsg = `🔌 AI sunucusu geçici olarak hizmet dışı. Birkaç dakika bekle.`;
    } else if (errStr.includes("timeout") || errStr.includes("aborted")) {
      userMsg = `⏱ İşlem çok uzun sürdü (3 dakika). Belgeleri azalt veya daha basit soru sor.`;
    }

    return NextResponse.json(
      {
        error: errStr,
        reply: `Hata: ${userMsg}`,
        debug: {
          agent: targetAgentId,
          model: modelInfo.displayName,
          modelId: modelInfo.modelId,
          provider: modelInfo.provider,
          baseURL: process.env.ANTHROPIC_BASE_URL || "default",
        },
      },
      { status: 500 }
    );
  }
}

// ─────────────────────────────────────────────────────────
function appendFootnotes(
  reply: string,
  rag: RetrievalResult,
  documents: VaultDocument[]
): string {
  if (!rag || rag.totalHits === 0) return reply;
  const lines: string[] = ["", "---", "Kaynaklar:"];
  let n = 1;
  for (const h of rag.matter.slice(0, 6)) {
    const name =
      documents.find((d) => d.id === h.documentId)?.filename ?? "Belge";
    lines.push(
      `[${n++}] ${name}${h.pageNumber ? ` s.${h.pageNumber}` : ""} — ${h.content.slice(0, 120)}`
    );
  }
  for (const h of rag.global.slice(0, 4)) {
    lines.push(
      `[${n++}] ${h.lawName ?? h.court ?? h.title}${h.articleNo ? ` m.${h.articleNo}` : ""}`
    );
  }
  return `${reply}\n${lines.join("\n")}`;
}
