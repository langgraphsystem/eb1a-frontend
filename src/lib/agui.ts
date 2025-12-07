/**
 * AG-UI Protocol Types and Hook for Next.js
 */

export enum EventType {
  // Lifecycle
  RUN_STARTED = 'RUN_STARTED',
  RUN_FINISHED = 'RUN_FINISHED',
  RUN_ERROR = 'RUN_ERROR',

  // Text streaming
  TEXT_MESSAGE_START = 'TEXT_MESSAGE_START',
  TEXT_MESSAGE_CONTENT = 'TEXT_MESSAGE_CONTENT',
  TEXT_MESSAGE_END = 'TEXT_MESSAGE_END',

  // Tool calls
  TOOL_CALL_START = 'TOOL_CALL_START',
  TOOL_CALL_ARGS = 'TOOL_CALL_ARGS',
  TOOL_CALL_END = 'TOOL_CALL_END',

  // State sync
  STATE_SNAPSHOT = 'STATE_SNAPSHOT',
  STATE_DELTA = 'STATE_DELTA',

  // Workflow steps
  STEP_STARTED = 'STEP_STARTED',
  STEP_FINISHED = 'STEP_FINISHED',

  // EB-1A Custom
  AGENT_HANDOFF = 'AGENT_HANDOFF',
  VALIDATION_REQUIRED = 'VALIDATION_REQUIRED',
  VALIDATION_RESULT = 'VALIDATION_RESULT',
  DOCUMENT_GENERATED = 'DOCUMENT_GENERATED',
  INTAKE_QUESTION = 'INTAKE_QUESTION',
  INTAKE_ANSWER = 'INTAKE_ANSWER',
}

export interface AGUIEvent {
  type: EventType;
  timestamp: number;
  event_id: string;
  message_id?: string;
  content?: string;
  delta?: string;
  role?: string;
  tool_call_id?: string;
  tool_name?: string;
  tool_args?: Record<string, unknown>;
  tool_result?: unknown;
  state?: Record<string, unknown>;
  state_delta?: Record<string, unknown>;
  agent_name?: string;
  next_agent?: string;
  step_name?: string;
  case_id?: string;
  error?: string;
  error_code?: string;
  metadata?: Record<string, unknown>;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
  isStreaming?: boolean;
}

export interface Case {
  id: string;
  client_name: string;
  status: string;
  created_at: string;
  updated_at: string;
  case_type?: string;
}

// API Configuration
export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'https://refreshing-reprieve-production-9802.up.railway.app';

// AG-UI API functions
export async function fetchCases(): Promise<Case[]> {
  const response = await fetch(`${API_BASE_URL}/cases`, {
    headers: { 'Content-Type': 'application/json' },
  });
  if (!response.ok) {
    throw new Error('Failed to fetch cases');
  }
  return response.json();
}

export async function fetchCase(caseId: string): Promise<Case> {
  const response = await fetch(`${API_BASE_URL}/cases/${caseId}`, {
    headers: { 'Content-Type': 'application/json' },
  });
  if (!response.ok) {
    throw new Error('Failed to fetch case');
  }
  return response.json();
}

export function createAGUIStream(
  endpoint: 'run' | 'agent',
  body: Record<string, unknown>,
  onEvent: (event: AGUIEvent) => void,
  onError: (error: Error) => void,
  onComplete: () => void
): () => void {
  const controller = new AbortController();

  fetch(`${API_BASE_URL}/agui/${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal: controller.signal,
  })
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('No response body');
      }

      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.slice(6));
              onEvent(data as AGUIEvent);
            } catch {
              // Skip invalid JSON
            }
          }
        }
      }

      onComplete();
    })
    .catch((error) => {
      if (error.name !== 'AbortError') {
        onError(error);
      }
    });

  return () => controller.abort();
}
