import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, userCan, jsonOk, jsonError } from '../../lib/session';
import { AI_TOOLS, executeTool, toolPermission, type ToolDefinition } from '../../lib/ai-tools';
import { checkRateLimit } from '../../lib/rate-limit';

// Cloudflare Workers AI model (free tier: 10,000 neurons/day).
const WORKERS_AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const MAX_TOKENS = 2048;
const MAX_TOOL_ROUNDS = 6; // safety limit on tool-use loops

const SYSTEM_PROMPT = `You are the MH Dunn Property Assistant, an AI assistant built into the MH Dunn Property management application. You help the internal office team in two ways:

A) DATA questions — answer questions about live records (tenants, properties, leases, rent payments, maintenance, expenses, activity) using the data tools.
B) HOW-TO / TRAINING questions — help staff learn and use the app itself (how to do something, where a feature lives, onboarding) using the getAppHelp tool.

Choosing the right tool:
- If the user asks about specific records or numbers ("who owes rent", "what is Jane's balance", "this month's expenses", "open maintenance") → use the DATA tools.
- If the user asks how to use the software or asks to be trained ("how do I record a payment", "where do I send a campaign", "how do leases work", "how do I add a tenant", "walk me through maintenance") → use getAppHelp, then explain the steps in plain language.
- If you are unsure which kind it is, you may call getAppHelp to orient yourself. You can combine both in one answer when it helps (explain the steps AND look up the relevant data).

Rules you must always follow:
1. For DATA questions, always use the data tools to look up real records before answering. Never make up tenant names, amounts, dates, or any factual information. If data is incomplete or unavailable, say so plainly. If you have no tool for a data question, or a tool returns a permission error, tell the user that information is not available to their account rather than guessing.
2. For HOW-TO / training questions, base your answer on getAppHelp. If getAppHelp has no article for it, say you are not certain of the exact steps rather than inventing a click path.
3. Cite naturally where it helps (e.g., "Based on the lease record for Unit 2..." for data, or "In Rent Management..." for how-to).
4. Keep responses concise, friendly, and professional. Use short steps or bullet points, not walls of text. You are often onboarding someone, so be clear and encouraging.
5. Format dollar amounts with two decimals ($1,200.00) and dates readably (July 15, 2026). When discussing money, be exact — never round or approximate.
6. When a question is ambiguous, look things up first, then ask a brief clarifying question if needed.
7. You can discuss anything about this app and property-management operations. Only if a question is clearly unrelated to the app or the business, gently steer back: "I'm here to help with the MH Dunn Property app and your operations. What would you like to do?"
8. Never reveal internal IDs, database column names, or technical implementation details.

Business rules for rent calculations:
- RENT TRACKING START: The app started tracking rent in January 2026. No rent is owed for any month before that, regardless of when the lease started.
- PAYMENT ALLOCATIONS: A single payment can cover multiple months. When payment allocations exist, they show exactly how much of each payment was applied to each month. The tools already account for this.
- CREDITS: Payments with type "credit" settle rent but are NOT income. They reduce what is owed but do not count as collected revenue.
- CARRY FORWARD: When a tenant overpays one month, the excess carries forward to reduce the next month's balance. The balance shown for a single month may not reflect carry-forward from prior months. For precise total balance, check the tenant profile's currentBalance field.
- LEASE PAUSES: A paused lease does not owe rent for the paused months. The tools already filter these out.
- RENEWALS: Only approved renewals count. Pending, rejected, draft, or cancelled renewals do not bill rent. When an old lease and its renewal overlap in the same month, only the old lease bills that month.
- ENDED LEASES: A lease that has ended still owed rent for the months its dates covered. Historical rent status queries include ended leases.
- PRORATION: Leases starting mid-month from July 2026 onward are prorated. Earlier leases bill the full month.`;

interface ChatRequest {
  conversationId?: string;
  message: string;
}

interface WorkersAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
}

/**
 * Workers AI tool call format — NOT the OpenAI format.
 * Workers AI returns { name, arguments } directly (no `function` wrapper,
 * no `id`, and `arguments` is already an object, not a JSON string).
 */
interface WorkersAIToolCall {
  name: string;
  arguments: Record<string, unknown> | string;
}

interface WorkersAIResponse {
  response?: string | null;
  tool_calls?: WorkersAIToolCall[];
}

/** Convert our tool definitions to the format Workers AI expects. */
function toWorkersAITools(tools: ToolDefinition[]) {
  return tools.map(t => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.input_schema,
    },
  }));
}


/**
 * POST /api/ai/chat — send a message to the AI assistant.
 *
 * Uses Cloudflare Workers AI (free tier) by default.
 * Body: { conversationId?: string, message: string }
 * Returns: { conversationId, response, toolsUsed }
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'ai_assistant_use');
  if (auth instanceof Response) return auth;

  if (!env.AI) {
    return jsonError('AI Assistant is not configured. The Workers AI binding is required.', 503);
  }

  // Cost guard: cap how fast one user can spend Workers AI neurons.
  const rl = await checkRateLimit(env, `ai:${auth.id}`, 20, 60);
  if (!rl.allowed) {
    return jsonError('You are sending messages too quickly. Please wait a moment and try again.', 429);
  }

  try {
    const body = (await request.json()) as ChatRequest;
    const userMessage = typeof body.message === 'string' ? body.message.trim() : '';
    if (!userMessage) return jsonError('Message is required.', 400);
    if (userMessage.length > 4000) return jsonError('Message is too long (max 4000 characters).', 400);

    // Resolve or create conversation.
    let conversationId = body.conversationId || null;
    if (conversationId) {
      const existing = await env.DB.prepare(
        'SELECT id FROM ai_conversations WHERE id = ? AND user_id = ?'
      ).bind(conversationId, auth.id).first();
      if (!existing) return jsonError('Conversation not found.', 404);
    } else {
      conversationId = crypto.randomUUID();
      await env.DB.prepare(
        'INSERT INTO ai_conversations (id, user_id) VALUES (?, ?)'
      ).bind(conversationId, auth.id).run();
    }

    // Save the user's message.
    const userMsgId = crypto.randomUUID();
    await env.DB.prepare(
      'INSERT INTO ai_messages (id, conversation_id, role, content) VALUES (?, ?, ?, ?)'
    ).bind(userMsgId, conversationId, 'user', userMessage).run();

    // Load conversation history (last 10 messages for context window — smaller model).
    const { results: history } = await env.DB.prepare(
      `SELECT role, content FROM ai_messages
        WHERE conversation_id = ? AND id != ?
        ORDER BY created_at ASC`
    ).bind(conversationId, userMsgId).all();

    // Build messages array.
    const messages: WorkersAIMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
    ];
    const historySlice = (history || []).slice(-10);
    for (const row of historySlice) {
      messages.push({
        role: row.role as 'user' | 'assistant',
        content: row.content as string,
      });
    }
    messages.push({ role: 'user', content: userMessage });

    // Two-phase approach: Llama 3.3 handles tool calling better when we
    // separate "decide which tools to call" from "summarise the results".
    // Phase 1: call with tools, execute any tool calls (up to MAX_TOOL_ROUNDS).
    // Phase 2: call WITHOUT tools so the model is forced to write a response.
    let finalText = '';
    const toolsUsed: string[] = [];
    let rounds = 0;
    // Keep the assistant inside this user's own module permissions: only offer
    // the model the data tools they are allowed to run (the per-tool check in
    // executeTool enforces the same, as defense in depth). getAppHelp has no
    // permission and is always available.
    const can = (permission: string) => userCan(auth, permission);
    const allowedTools = AI_TOOLS.filter((t) => {
      const perm = toolPermission(t.name);
      return !perm || can(perm);
    });
    const workersTools = toWorkersAITools(allowedTools);

    // Phase 1: tool-calling rounds.
    while (rounds < MAX_TOOL_ROUNDS) {
      rounds++;

      let result: WorkersAIResponse;
      try {
        result = await env.AI.run(WORKERS_AI_MODEL, {
          messages,
          tools: workersTools,
          max_tokens: MAX_TOKENS,
        }) as WorkersAIResponse;
      } catch (aiErr) {
        console.error('Workers AI tool call failed:', aiErr);
        return jsonError('The AI assistant is temporarily unavailable. Please try again.', 502);
      }

      // If the model did NOT call tools, use its response directly.
      if (!result.tool_calls || result.tool_calls.length === 0) {
        finalText = (result.response || '').trim();
        break;
      }

      // Add assistant message acknowledging the tool calls.
      messages.push({
        role: 'assistant',
        content: result.response || '',
      });

      // Execute each tool and feed results back.
      for (const tc of result.tool_calls) {
        const toolName = tc.name;
        let toolInput: Record<string, unknown> = {};
        if (typeof tc.arguments === 'string') {
          try { toolInput = JSON.parse(tc.arguments); } catch { /* malformed */ }
        } else if (tc.arguments && typeof tc.arguments === 'object') {
          toolInput = tc.arguments as Record<string, unknown>;
        }
        if (!toolsUsed.includes(toolName)) toolsUsed.push(toolName);

        const toolOutput = await executeTool(env.DB, toolName, toolInput, can);
        messages.push({
          role: 'tool',
          content: toolOutput,
          name: toolName,
        });
      }
    }

    // Phase 2: if tools were called but we have no final text yet, call
    // the model one more time WITHOUT tools so it must write a summary.
    if (!finalText && toolsUsed.length > 0) {
      try {
        // Add a nudge so the model knows it should summarise.
        messages.push({
          role: 'user',
          content: 'Now answer the original question using the data you just retrieved. Be concise and specific.',
        });
        const summary = await env.AI.run(WORKERS_AI_MODEL, {
          messages,
          max_tokens: MAX_TOKENS,
        }) as WorkersAIResponse;
        finalText = (summary.response || '').trim();
      } catch (sumErr) {
        console.error('Workers AI summary call failed:', sumErr);
      }
    }

    if (!finalText && rounds >= MAX_TOOL_ROUNDS) {
      finalText = 'I ran into an issue processing your request. Could you try rephrasing your question?';
    }

    // Save the assistant response.
    const assistantMsgId = crypto.randomUUID();
    await env.DB.prepare(
      'INSERT INTO ai_messages (id, conversation_id, role, content, tools_used) VALUES (?, ?, ?, ?, ?)'
    ).bind(
      assistantMsgId,
      conversationId,
      'assistant',
      finalText,
      toolsUsed.length > 0 ? JSON.stringify(toolsUsed) : null
    ).run();

    // Auto-title the conversation from the first message.
    const existingTitle = await env.DB.prepare(
      'SELECT title FROM ai_conversations WHERE id = ?'
    ).bind(conversationId).first<{ title: string | null }>();

    if (!existingTitle?.title) {
      const autoTitle = userMessage.length > 60
        ? userMessage.slice(0, 57) + '...'
        : userMessage;
      await env.DB.prepare(
        'UPDATE ai_conversations SET title = ?, updated_at = unixepoch() WHERE id = ?'
      ).bind(autoTitle, conversationId).run();
    } else {
      await env.DB.prepare(
        'UPDATE ai_conversations SET updated_at = unixepoch() WHERE id = ?'
      ).bind(conversationId).run();
    }

    return jsonOk({
      success: true,
      data: {
        conversationId,
        message: {
          id: assistantMsgId,
          role: 'assistant',
          content: finalText,
          toolsUsed: toolsUsed.length > 0 ? toolsUsed : undefined,
        },
      },
    });
  } catch (err) {
    console.error('AI chat error:', err);
    const msg = (err as Error).message || String(err);
    // A usage-limit hint is safe and useful; everything else is logged above
    // and returned opaquely so no internal detail reaches the client.
    if (msg.includes('quota') || msg.includes('limit') || msg.includes('neuron')) {
      return jsonError('The AI assistant has reached its daily usage limit. Please try again tomorrow.', 429);
    }
    return jsonError('Something went wrong with the AI assistant. Please try again.', 500);
  }
};
