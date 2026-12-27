import type { ToolCall } from './ai-tool-types';

/** SSE framing is separate from JSON so split UTF-8, CRLF and keepalive comments are safe. */
export class AiSseParser {
  private buffer = '';
  private data: string[] = [];
  private event = '';
  private skipLf = false;
  constructor(private readonly receive: (data: string, event: string) => void) {}
  push(text: string): void {
    for (const character of text) {
      if (this.skipLf) { this.skipLf = false; if (character === '\n') continue; }
      if (character === '\r' || character === '\n') {
        this.line(this.buffer); this.buffer = ''; this.skipLf = character === '\r';
      } else this.buffer += character;
    }
  }
  finish(): void {
    // SSE events are only complete at their blank-line delimiter. An unterminated
    // final event must not make a truncated tool look like a finished response.
    if ((this.buffer.trim() && !this.buffer.startsWith(':')) || this.data.length) throw new Error('AI 응답 연결이 완료 전에 끊겼습니다. 완성되지 않은 변경은 적용하지 않았습니다.');
  }
  private line(line: string): void {
    if (!line) {
      if (this.data.length) this.receive(this.data.join('\n'), this.event);
      this.data = []; this.event = ''; return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'data') this.data.push(value);
    if (field === 'event') this.event = value;
  }
}

type WireCall = { type: string; function: { name: string; arguments: string } };
export type StreamActivity = 'thinking' | 'receiving';
export class AiCompletionStream {
  private readonly calls = new Map<number, WireCall>();
  private emitted: ToolCall[] = [];
  private content = '';
  private seenChoice = false;
  private finished = false;
  private done = false;
  constructor(
    private readonly validate: (call: WireCall) => ToolCall,
    private readonly completed: (calls: ToolCall[]) => void,
    private readonly activity: (phase: StreamActivity) => void,
  ) {}
  accept(raw: string, event = ''): void {
    if (event === 'error') throw new Error('AI 서비스가 응답을 생성하던 중 오류를 반환했습니다. 완성되지 않은 변경은 적용하지 않았습니다.');
    if (raw.trim() === '[DONE]') { this.done = true; return; }
    if (this.done) throw new Error('AI 응답의 종료 순서가 올바르지 않습니다.');
    let data: any; try { data = JSON.parse(raw); } catch { throw new Error('AI 스트리밍 응답이 올바르지 않습니다.'); }
    if (data?.error) throw new Error('AI 서비스가 응답을 생성하던 중 오류를 반환했습니다. 완성되지 않은 변경은 적용하지 않았습니다.');
    const choice = data?.choices?.[0];
    if (!choice) { if (Array.isArray(data?.choices) && !data.choices.length) return; throw new Error('AI 응답이 올바르지 않습니다.'); }
    this.seenChoice = true;
    if (choice.finish_reason === 'length') throw new Error('AI 제안이 중간에 잘렸습니다. 요청 범위를 줄여 주세요.');
    if (choice.finish_reason === 'content_filter' || choice.finish_reason === 'error') throw new Error('AI 서비스가 변경안 생성을 완료하지 못했습니다. 요청을 확인해 주세요.');
    const delta = choice.delta;
    if (!delta || typeof delta !== 'object') throw new Error('AI 스트리밍 응답이 올바르지 않습니다.');
    if (this.finished && (delta.content || delta.tool_calls?.length)) throw new Error('AI 응답의 종료 순서가 올바르지 않습니다.');
    const thinking = (typeof delta.reasoning === 'string' && delta.reasoning.length > 0)
      || (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0)
      || (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length > 0);
    if (thinking) this.activity('thinking');
    if (typeof delta.content === 'string') { this.content += delta.content; if (delta.content) this.activity('receiving'); }
    if (delta.tool_calls !== undefined) {
      if (!Array.isArray(delta.tool_calls)) throw new Error('AI 도구 호출 형식이 올바르지 않습니다.');
      for (const fragment of delta.tool_calls) {
        const index = fragment?.index;
        if (!Number.isInteger(index) || index < 0 || index >= 40) throw new Error('도구 호출 개수가 올바르지 않습니다.');
        const call = this.calls.get(index) ?? { type: 'function', function: { name: '', arguments: '' } };
        if (fragment.type !== undefined) call.type = fragment.type;
        if (fragment.function?.name !== undefined) {
          if (typeof fragment.function.name !== 'string') throw new Error('AI 도구 호출 형식이 올바르지 않습니다.');
          call.function.name += fragment.function.name;
        }
        if (fragment.function?.arguments !== undefined) {
          if (typeof fragment.function.arguments !== 'string') throw new Error('AI 도구 인자가 올바르지 않습니다.');
          call.function.arguments += fragment.function.arguments;
        }
        this.calls.set(index, call);
      }
      this.activity('receiving');
      this.emitCompletePrefix();
    }
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
      if (!['stop', 'tool_calls'].includes(choice.finish_reason)) throw new Error('AI 응답이 정상적으로 완료되지 않았습니다.');
      this.finished = true;
    }
  }
  finish(): { calls: ToolCall[]; message?: string } {
    if (!this.seenChoice || !this.finished) throw new Error('AI 응답 연결이 완료 전에 끊겼습니다. 완성되지 않은 변경은 적용하지 않았습니다.');
    const calls: ToolCall[] = [];
    for (let index = 0; index < this.calls.size; index++) {
      const call = this.calls.get(index); if (!call) throw new Error('AI 도구 호출 순서가 올바르지 않습니다.');
      calls.push(this.validate(call));
    }
    if (!calls.length && !this.content.trim()) throw new Error('AI 제안이 비어 있습니다.');
    return { calls, message: this.content || undefined };
  }
  private emitCompletePrefix(): void {
    const complete: ToolCall[] = [];
    for (let index = 0; index < this.calls.size; index++) {
      const call = this.calls.get(index); if (!call?.function.name) break;
      try { JSON.parse(call.function.arguments); } catch { break; }
      complete.push(this.validate(call));
    }
    // Once shown, a complete call cannot be amended by an additional argument
    // fragment. A malformed suffix invalidates the request rather than changing
    // an already selected proposal silently.
    for (let index = 0; index < this.emitted.length; index++) {
      if (!complete[index] || JSON.stringify(complete[index]) !== JSON.stringify(this.emitted[index])) throw new Error('AI가 이미 완성한 변경안을 다시 수정하여 요청을 중단했습니다. 다시 시도해 주세요.');
    }
    if (complete.length > this.emitted.length) {
      this.emitted = structuredClone(complete); this.completed(structuredClone(complete));
    }
  }
}
