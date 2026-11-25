import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS } from './responseInstructions';

interface FreeLLMCallOptions {
  messages: Array<{ role: string; content: string }>;
}

const executeAIRequestMock = vi.fn<
  (prompt: string, systemInstruction?: string) => Promise<{ text: string; provider: string; model: string }>
>(async () => ({
  text: '## Overview\n\nHere is a structured explanation.',
  provider: 'MockProvider',
  model: 'mock-model',
}));

const sendChatCompletionMock = vi.fn<
  (opts: FreeLLMCallOptions) => Promise<{ text: string; providerUsed: string; modelUsed: string }>
>(async () => ({
  text: '## Response\n\nClear answer.',
  providerUsed: 'MockFreeLLM',
  modelUsed: 'mock-freellm',
}));

const analyzeMultimodalMock = vi.fn<
  (
    prompt: string,
    attachments: Array<{ name: string; type: string; dataUrl: string }>,
    systemPrompt?: string
  ) => Promise<{ text: string; model: string }>
>(async () => ({
  text: '## Analysis\n\nVision details.',
  model: 'gemini-mock',
}));

vi.mock('@/lib/server/auth', () => ({
  getSessionUser: vi.fn().mockResolvedValue({ authenticated: true, userId: 'owner' }),
}));

vi.mock('@/lib/server/ai/providers', () => ({
  executeAIRequestWithFallback: executeAIRequestMock,
  streamAIRequestWithFallback: vi.fn(),
}));

vi.mock('@/lib/server/freellm/gateway', () => ({
  sendChatCompletionWithFallback: sendChatCompletionMock,
  streamChatCompletionWithFallback: vi.fn(),
}));

vi.mock('@/lib/server/freellm/multimodal', () => ({
  isImageGenerationRequest: () => false,
  isVideoGenerationRequest: () => false,
  cleanMediaPrompt: (s: string) => s,
  generateImage: vi.fn(),
  startVideoGeneration: vi.fn(),
  analyzeMultimodalWithGemini: analyzeMultimodalMock,
}));

vi.mock('@/lib/server/moonBookTools', () => ({
  detectGenerateAndSendTelegramIntent: () => ({ isGenerateAndSend: false }),
  detectMoonBookIntent: () => null,
  executeMoonBookIntent: vi.fn().mockResolvedValue({ handled: false }),
  getMoonApplicationContext: vi.fn().mockResolvedValue('No workspace records are relevant to this request.'),
}));

describe('Website AI Professional Response & Completeness Instructions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('includes all required structure, completeness, technical explanation, Markdown, adaptability, and quality checks', () => {
    expect(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS).toContain('1. Response Structure');
    expect(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS).toContain('2. Completeness & Accuracy');
    expect(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS).toContain('3. Technical Explanations');
    expect(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS).toContain('4. Markdown & Visual Formatting');
    expect(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS).toContain('5. Adaptability');
    expect(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS).toContain('6. Pre-Response Verification');
    expect(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS).toContain('Purpose of each component');
    expect(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS).toContain('Dependencies and possible failure points');
    expect(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS).toContain('Security, reliability, and error handling');
  });

  it("applies professional response instructions to /api/ai/chat systemInstruction while preserving Sam's AI workspace rules", async () => {
    const { POST } = await import('@/app/api/ai/chat/route');
    const req = new Request('http://localhost/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stream: false,
        messages: [{ role: 'user', content: 'Explain how offline sync works.' }],
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(executeAIRequestMock).toHaveBeenCalledTimes(1);
    const passedSystemInstruction = executeAIRequestMock.mock.calls[0]?.[1];
    expect(passedSystemInstruction).toContain("You are Sam’s AI");
    expect(passedSystemInstruction).toContain('RULES FOR ACTIONS');
    expect(passedSystemInstruction).toContain(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS);
  });

  it('applies professional response instructions to /api/ai/freellm/chat standard and vision paths', async () => {
    const { POST } = await import('@/app/api/ai/freellm/chat/route');

    const textReq = new Request('http://localhost/api/ai/freellm/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stream: false,
        messages: [{ role: 'user', content: 'Compare Flexbox vs CSS Grid.' }],
      }),
    }) as unknown as NextRequest;
    const textRes = await POST(textReq);
    expect(textRes.status).toBe(200);
    expect(sendChatCompletionMock).toHaveBeenCalledTimes(1);
    const callArg = sendChatCompletionMock.mock.calls[0]?.[0];
    expect(callArg?.messages[0].role).toBe('system');
    expect(callArg?.messages[0].content).toContain(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS);

    const visionReq = new Request('http://localhost/api/ai/freellm/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stream: false,
        messages: [
          {
            role: 'user',
            content: 'Explain this architecture diagram.',
            attachments: [{ name: 'arch.png', type: 'image/png', dataUrl: 'data:image/png;base64,AAAA' }],
          },
        ],
      }),
    }) as unknown as NextRequest;
    const visionRes = await POST(visionReq);
    expect(visionRes.status).toBe(200);
    expect(analyzeMultimodalMock).toHaveBeenCalledTimes(1);
    expect(analyzeMultimodalMock.mock.calls[0]?.[2]).toContain(AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS);
  });
});
