import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import type { SpendBudget } from '@/core/budget';
import type { Logger } from '@/core/logger';
import { estimateCostUsd } from '@/llm/models';
import type { RouteSummary } from '@/routing/router';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface StructuredRequest<S extends z.ZodType> {
  /** Short name used in logs ("review", "ci", "chat"). */
  label: string;
  /** Model id, chosen per request by the router. */
  model: string;
  schema: S;
  system: string;
  /**
   * Stable text sent before `prompt` behind a cache breakpoint: repository rules and docs, the part
   * every request of a multi-request job shares. A repeat within five minutes reads it at a
   * twentieth of the input price instead of paying for it again.
   */
  context?: string;
  prompt: string;
  effort: Effort;
  maxTokens?: number;
}

export interface Usage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** Estimated from list prices; includes failed attempts when the router escalated. */
  costUsd: number;
  /** How the router picked the model (absent for direct calls). */
  route?: RouteSummary;
}

/** A model and an effort level for one request. */
export interface ModelChoice {
  model: string;
  effort: Effort;
}

export interface StructuredResult<T> {
  data: T;
  usage: Usage;
}

export interface LlmClient {
  structured<S extends z.ZodType>(request: StructuredRequest<S>): Promise<StructuredResult<z.infer<S>>>;
}

/** Errors raised after Claude answered carry the usage, so retries on another model can be priced. */
export class LlmRefusalError extends Error {
  constructor(
    readonly category: string | null,
    readonly usage?: Usage,
  ) {
    super(`Claude declined the request${category ? ` (${category})` : ''}`);
    this.name = 'LlmRefusalError';
  }
}

export class LlmTruncatedError extends Error {
  constructor(readonly usage?: Usage) {
    super('Claude ran out of output tokens before finishing');
    this.name = 'LlmTruncatedError';
  }
}

export class LlmInvalidOutputError extends Error {
  constructor(
    detail: string,
    readonly usage?: Usage,
  ) {
    super(`Claude returned output that does not match the expected format: ${detail}`);
    this.name = 'LlmInvalidOutputError';
  }
}

export class BudgetExceededError extends Error {
  constructor() {
    super('The daily spending limit for Lyzard is used up; it resets at 00:00 UTC');
    this.name = 'BudgetExceededError';
  }
}

/** Models that accept the server-side refusal fallback (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set([
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-sonnet-5-5',
]);

/** Text of the final answer: blocks after the last fallback switch, if a fallback model took over. */
function finalText(content: Anthropic.Beta.BetaContentBlock[]): string {
  const lastFallback = content.findLastIndex((block) => block.type === 'fallback');
  return content
    .slice(lastFallback + 1)
    .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

export interface LlmClientOptions {
  apiKey?: string;
  budget?: SpendBudget;
  logger: Logger;
}

export function createLlmClient(options: LlmClientOptions): LlmClient {
  // Without an explicit key the SDK resolves ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / `ant` profiles.
  const client = new Anthropic(options.apiKey ? { apiKey: options.apiKey } : {});

  return {
    async structured<S extends z.ZodType>(request: StructuredRequest<S>) {
      if (options.budget && !options.budget.canSpend()) throw new BudgetExceededError();

      const useFallback = FALLBACK_MODELS.has(request.model);
      const started = Date.now();
      const stream = client.beta.messages.stream({
        model: request.model,
        max_tokens: request.maxTokens ?? 64000,
        ...(useFallback
          ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
          : {}),
        system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
        messages: [
          {
            role: 'user',
            content: request.context
              ? [
                  { type: 'text', text: request.context, cache_control: { type: 'ephemeral' } },
                  { type: 'text', text: request.prompt },
                ]
              : request.prompt,
          },
        ],
        output_config: {
          effort: request.effort,
          format: betaZodOutputFormat(request.schema),
        },
      });
      const message = await stream.finalMessage();

      const cacheRead = message.usage.cache_read_input_tokens ?? 0;
      const cacheWrite = message.usage.cache_creation_input_tokens ?? 0;
      const usage: Usage = {
        model: message.model,
        inputTokens: message.usage.input_tokens + cacheRead + cacheWrite,
        outputTokens: message.usage.output_tokens,
        cacheReadTokens: cacheRead,
        costUsd: estimateCostUsd(message.model, {
          uncachedInput: message.usage.input_tokens,
          cacheRead,
          cacheWrite,
          output: message.usage.output_tokens,
        }),
      };
      options.budget?.record(usage.costUsd);
      options.logger.info(
        {
          label: request.label,
          ...usage,
          cacheWriteTokens: cacheWrite,
          requestedModel: request.model,
          effort: request.effort,
          stopReason: message.stop_reason,
          ms: Date.now() - started,
        },
        'claude request finished',
      );

      if (message.stop_reason === 'refusal') {
        throw new LlmRefusalError(message.stop_details?.category ?? null, usage);
      }
      if (message.stop_reason === 'max_tokens') throw new LlmTruncatedError(usage);

      let json: unknown;
      try {
        json = JSON.parse(finalText(message.content));
      } catch {
        throw new LlmInvalidOutputError('the response is not valid JSON', usage);
      }
      const parsed = request.schema.safeParse(json);
      if (!parsed.success) throw new LlmInvalidOutputError(parsed.error.message, usage);
      return { data: parsed.data as z.infer<S>, usage };
    },
  };
}

/** One line a human can read, for dashboards and replies. */
export function describeLlmError(error: unknown): string {
  if (error instanceof BudgetExceededError) return error.message;
  if (error instanceof LlmRefusalError) return error.message;
  if (error instanceof LlmTruncatedError) return error.message;
  if (error instanceof LlmInvalidOutputError) return 'Claude returned an unexpected format';
  if (error instanceof Anthropic.AuthenticationError) return 'The Claude API key is invalid';
  if (error instanceof Anthropic.PermissionDeniedError) return 'The Claude API key has no access to this model';
  if (error instanceof Anthropic.RateLimitError) return 'Claude rate limit reached, try again later';
  if (error instanceof Anthropic.APIError) return `Claude API error ${error.status ?? ''}`.trim();
  return 'Unexpected error';
}
