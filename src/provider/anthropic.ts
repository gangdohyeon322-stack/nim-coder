import Anthropic from '@anthropic-ai/sdk';
import type { ChatRequest, ChatResult, StreamEvent, ToolCall } from '../types.ts';
import { registerProvider, type Provider } from './index.ts';
import type { ProviderConfig } from '../config.ts';

class AnthropicProvider implements Provider {
  name = 'anthropic';
  supportsTools = true;
  private client: Anthropic;
  private enablePromptCaching: boolean;

  constructor(config: ProviderConfig, apiKey: string, enablePromptCaching: boolean = true) {
    this.client = new Anthropic({
      apiKey,
      baseURL: config.baseURL,
    });
    this.enablePromptCaching = enablePromptCaching;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const { system, messages } = this.convertMessages(req.messages);
    const tools = req.tools?.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters as Anthropic.Tool.InputSchema,
    }));

    // Apply prompt caching: cache system prompt and last tool definition
    // Anthropic SDK accepts system as string or array of text blocks with cache_control
    const cachedSystem = this.enablePromptCaching && system
      ? [
          {
            type: 'text' as const,
            text: system,
            cache_control: { type: 'ephemeral' as const },
          },
        ]
      : system;

    // Cache the last tool if caching is enabled
    const cachedTools = this.enablePromptCaching && tools && tools.length > 0
      ? tools.map((tool, idx) => {
          if (idx === tools.length - 1) {
            return {
              ...tool,
              cache_control: { type: 'ephemeral' as const },
            };
          }
          return tool;
        })
      : tools;

    const response = await this.client.messages.create({
      model: req.model,
      max_tokens: req.maxTokens || 4096,
      system: cachedSystem as string | Anthropic.TextBlockParam[],
      messages,
      tools: cachedTools as Anthropic.Tool[] | undefined,
    });

    const toolCalls: ToolCall[] = [];
    let textContent = '';

    for (const block of response.content) {
      if (block.type === 'text') {
        textContent += block.text;
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          name: block.name,
          argsJson: JSON.stringify(block.input),
        });
      }
    }

    return {
      message: {
        role: 'assistant',
        content: textContent,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      },
      usage: {
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
      },
    };
  }

  async *chatStream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const { system, messages } = this.convertMessages(req.messages);
    const tools = req.tools?.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters as Anthropic.Tool.InputSchema,
    }));

    const stream = await this.client.messages.create({
      model: req.model,
      max_tokens: req.maxTokens || 4096,
      system,
      messages,
      tools,
      stream: true,
    });

    let fullContent = '';

    // Track tool_use blocks by their content block index.
    // content_block_start gives us the id + name at a given index.
    // content_block_delta with input_json_delta appends JSON fragments to that index.
    // content_block_stop signals the block is complete.
    interface ToolBlockState {
      id: string;
      name: string;
      jsonFragments: string[];
    }
    const toolBlocksByIndex = new Map<number, ToolBlockState>();

    for await (const event of stream) {
      if (event.type === 'content_block_start') {
        const block = event.content_block;
        if (block.type === 'tool_use') {
          toolBlocksByIndex.set(event.index, {
            id: block.id,
            name: block.name,
            jsonFragments: [],
          });
        }
      } else if (event.type === 'content_block_delta') {
        const delta = event.delta;
        if (delta.type === 'text_delta') {
          fullContent += delta.text;
          yield { type: 'textDelta', text: delta.text };
        } else if (delta.type === 'input_json_delta') {
          const blockState = toolBlocksByIndex.get(event.index);
          if (blockState) {
            blockState.jsonFragments.push(delta.partial_json);
          }
        }
      }
      // content_block_stop: no action needed — fragments are already accumulated
    }

    // Assemble completed tool calls from accumulated fragments
    const toolCalls: ToolCall[] = [];
    for (const [, block] of toolBlocksByIndex) {
      const argsJson = block.jsonFragments.join('');
      toolCalls.push({
        id: block.id,
        name: block.name,
        argsJson: argsJson || '{}',
      });
    }

    yield {
      type: 'done',
      message: {
        role: 'assistant',
        content: fullContent,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      },
    };
  }

  async listModels(): Promise<string[]> {
    // Anthropic doesn't have a public list models endpoint
    // Return common models
    return [
      'claude-sonnet-4-5',
      'claude-opus-4-1',
      'claude-haiku-4',
    ];
  }

  private extractText(content: string | import('../types.ts').ContentBlock[]): string {
    if (typeof content === 'string') return content;
    return content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }

  private convertMessages(messages: ChatRequest['messages']): {
    system: string | undefined;
    messages: Anthropic.MessageParam[];
  } {
    let system: string | undefined;
    const converted: Anthropic.MessageParam[] = [];

    for (const msg of messages) {
      const text = this.extractText(msg.content);

      if (msg.role === 'system') {
        system = text;
        continue;
      }

      if (msg.role === 'user') {
        converted.push({
          role: 'user',
          content: text,
        });
        continue;
      }

      if (msg.role === 'assistant') {
        const content: Anthropic.ContentBlockParam[] = [];
        if (text) {
          content.push({ type: 'text', text });
        }
        if (msg.toolCalls) {
          for (const tc of msg.toolCalls) {
            content.push({
              type: 'tool_use',
              id: tc.id,
              name: tc.name,
              input: JSON.parse(tc.argsJson || '{}'),
            });
          }
        }
        converted.push({
          role: 'assistant',
          content,
        });
        continue;
      }

      if (msg.role === 'tool') {
        converted.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: msg.toolCallId || '',
              content: text,
            },
          ],
        });
        continue;
      }
    }

    return { system, messages: converted };
  }
}

registerProvider('anthropic', (config, apiKey, options) =>
  new AnthropicProvider(config, apiKey, options?.enablePromptCaching ?? true)
);