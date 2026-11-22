/**
 * FreeLLM shared types — extracted from FreeLLMAssistant to reduce
 * the monolith and allow imports from sub-components without circular deps.
 */

export interface AttachmentItem {
  id: string;
  name: string;
  type: string;
  size: number;
  dataUrl?: string;
  textContent?: string;
  url?: string;
}

export interface GeneratedMedia {
  type: 'image' | 'video';
  url: string;
  prompt: string;
  model?: string;
  width?: number;
  height?: number;
  duration?: number;
}

export interface FreeLLMMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  model?: string;
  provider?: string;
  fallbackFrom?: string;
  latencyMs?: number;
  operation?: boolean;
  attachments?: AttachmentItem[];
  generatedMedia?: GeneratedMedia;
}

export interface FreeLLMConversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: FreeLLMMessage[];
}

export const STORAGE_KEY_CONVERSATIONS = 'np_freellm_conversations';
export const STORAGE_KEY_ACTIVE_CONV   = 'np_freellm_active_conv_id';
export const STORAGE_KEY_HISTORY       = 'np_freellm_chat_history';
export const STORAGE_KEY_MODEL         = 'np_freellm_selected_model';
export const STORAGE_KEY_POS           = 'np_freellm_moon_btn_pos';

export const STARTER_PROMPTS = [
  '🎨 Generate an image of a cybernetic lunar city',
  '🎬 Create a video showing galaxy nebulas and stars',
  '🎙️ Start voice conversation mode',
  'Compare Gemini 2.5 Flash vs Llama 3.3 70B',
] as const;
