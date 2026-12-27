import OpenAI from 'openai';
import type { ChatRequest, ChatResult, StreamEvent, ToolCall } from '../types.ts';
import { registerProvider, type Provider } from './index.ts';
import type { ProviderConfig } from '../config.ts';

class OpenAICompatProvider implements Provider {
  name: string;
  supportsTools = true;
  private client: OpenAI;

  constructor(config: ProviderConfig, apiKey: string, name: string) {
    this.name = name;
    this.client = new OpenAI({
      apiKey,
      baseURL: config.baseURL || 'https://api.openai.com/v1',
    });
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const messages = this.convertMessages(req.messages);
    const tools = req.tools?.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));

    const response = await this.client.chat.completions.create({
      model: req.model,
      messages,
      tools,
      max_tokens: req.maxTokens,
      temperature: req.temperature,
      stream: false,
    });

    const choice = response.choices[0];
    if (!choice?.message) {
      throw new Error('No response from model');
    }

    const toolCalls: ToolCall[] = [];
    if (choice.message.tool_calls) {
      for (const tc of choice.message.tool_calls) {
        if (tc.type === 'function') {
          toolCalls.push({
            id: tc.id,
            name: tc.function.name,
            argsJson: tc.function.arguments,
          });
        }
      }
    }

    return {
      message: {
        role: 'assistant',
        content: choice.message.content || '',
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      },
      usage: response.usage
        ? {
            promptTokens: response.usage.prompt_tokens,
            completionTokens: response.usage.completion_tokens,
          }
        : undefined,
    };
  }

  async *chatStream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const messages = this.convertMessages(req.messages);
    const tools = req.tools?.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));

    const stream = await this.client.chat.completions.create({
      model: req.model,
      messages,
      tools,
      max_tokens: req.maxTokens,
      temperature: req.temperature,
      stream: true,
    });

    let fullContent = '';
    const toolCallsMap = new Map<number, { id: string; name: string; argsJson: string }>();

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;
      if (!delta) continue;

      // Text content
      if (delta.content) {
        fullContent += delta.content;
        yield { type: 'textDelta', text: delta.content };
      }

      // Tool calls
      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          if (!toolCallsMap.has(idx)) {
            toolCallsMap.set(idx, { id: tc.id || '', name: '', argsJson: '' });
          }
          const existing = toolCallsMap.get(idx)!;
          if (tc.id) existing.id = tc.id;
          if (tc.function?.name) existing.name = tc.function.name;
          if (tc.function?.arguments) existing.argsJson += tc.function.arguments;

          yield {
            type: 'toolCallDelta',
            toolCall: { index: idx },
          };
        }
      }
    }

    const toolCalls: ToolCall[] = Array.from(toolCallsMap.values()).map((tc) => ({
      id: tc.id,
      name: tc.name,
      argsJson: tc.argsJson,
    }));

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
    const response = await this.client.models.list();
    return response.data.map((m) => m.id);
  }

  private extractText(content: string | import('../types.ts').ContentBlock[]): string {
    if (typeof content === 'string') return content;
    return content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }

  private convertMessages(messages: ChatRequest['messages']): OpenAI.ChatCompletionMessageParam[] {
    return messages.map((msg): OpenAI.ChatCompletionMessageParam => {
      const text = this.extractText(msg.content);
      if (msg.role === 'system') {
        return { role: 'system', content: text };
      }
      if (msg.role === 'user') {
        return { role: 'user', content: text };
      }
      if (msg.role === 'assistant') {
        const result: OpenAI.ChatCompletionMessageParam = {
          role: 'assistant',
          content: text || null,
        };
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          (result as OpenAI.ChatCompletionAssistantMessageParam).tool_calls = msg.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function' as const,
            function: {
              name: tc.name,
              arguments: tc.argsJson,
            },
          }));
        }
        return result;
      }
      if (msg.role === 'tool') {
        return {
          role: 'tool',
          content: text,
          tool_call_id: msg.toolCallId || '',
        };
      }
      throw new Error(`Unknown role: ${msg.role}`);
    });
  }
}

registerProvider('openai', (config, apiKey) => new OpenAICompatProvider(config, apiKey, 'openai'));
registerProvider('nim', (config, apiKey) => new OpenAICompatProvider(config, apiKey, 'nim'));
registerProvider('litellm', (config, apiKey) => new OpenAICompatProvider(config, apiKey, 'litellm'));