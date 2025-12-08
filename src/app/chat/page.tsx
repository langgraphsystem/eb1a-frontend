"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { API_BASE_URL, EventType, type AGUIEvent, type Message, type Case, fetchCases } from "@/lib/agui";

// LocalStorage key prefix for chat history
const CHAT_HISTORY_PREFIX = "eb1a_chat_history_";

// Helper functions for localStorage
function loadChatHistory(caseId: string): Message[] {
  if (typeof window === "undefined") return [];
  try {
    const stored = localStorage.getItem(`${CHAT_HISTORY_PREFIX}${caseId}`);
    if (stored) {
      const parsed = JSON.parse(stored);
      // Convert timestamp strings back to Date objects
      return parsed.map((msg: Message & { timestamp: string }) => ({
        ...msg,
        timestamp: new Date(msg.timestamp),
      }));
    }
  } catch (e) {
    console.error("Failed to load chat history:", e);
  }
  return [];
}

function saveChatHistory(caseId: string, messages: Message[]): void {
  if (typeof window === "undefined") return;
  try {
    // Don't save streaming messages
    const toSave = messages.filter((m) => !m.isStreaming);
    localStorage.setItem(`${CHAT_HISTORY_PREFIX}${caseId}`, JSON.stringify(toSave));
  } catch (e) {
    console.error("Failed to save chat history:", e);
  }
}

function getWelcomeMessage(): Message {
  return {
    id: "welcome",
    role: "assistant",
    content: "Привет! Я ваш AI-ассистент по иммиграционным вопросам EB-1A. Чем могу помочь?",
    timestamp: new Date(),
  };
}

export default function ChatPage() {
  // Case management
  const [cases, setCases] = useState<Case[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState<string>("");
  const [casesLoading, setCasesLoading] = useState(true);
  const [casesError, setCasesError] = useState<string | null>(null);

  // Chat state
  const [messages, setMessages] = useState<Message[]>([getWelcomeMessage()]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [currentStep, setCurrentStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Load cases on mount
  useEffect(() => {
    async function loadCases() {
      try {
        setCasesLoading(true);
        const data = await fetchCases();
        setCases(data);
        // Select first case by default or from localStorage
        if (data.length > 0) {
          const savedCaseId = localStorage.getItem("eb1a_selected_case");
          const validCase = data.find((c) => c.id === savedCaseId);
          setSelectedCaseId(validCase ? validCase.id : data[0].id);
        }
      } catch (e) {
        setCasesError((e as Error).message);
      } finally {
        setCasesLoading(false);
      }
    }
    loadCases();
  }, []);

  // Load chat history when case changes
  useEffect(() => {
    if (selectedCaseId) {
      // Save selected case to localStorage
      localStorage.setItem("eb1a_selected_case", selectedCaseId);

      // Load chat history for this case
      const history = loadChatHistory(selectedCaseId);
      if (history.length > 0) {
        setMessages(history);
      } else {
        setMessages([getWelcomeMessage()]);
      }
    }
  }, [selectedCaseId]);

  // Save chat history when messages change
  useEffect(() => {
    if (selectedCaseId && messages.length > 0) {
      // Don't save if only welcome message or contains streaming
      const hasStreaming = messages.some((m) => m.isStreaming);
      if (!hasStreaming && messages.length > 1) {
        saveChatHistory(selectedCaseId, messages);
      }
    }
  }, [selectedCaseId, messages]);

  // Auto-scroll to bottom
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const handleCaseChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newCaseId = e.target.value;
    setSelectedCaseId(newCaseId);
    setError(null);
  };

  const handleSubmit = useCallback(async () => {
    if (!input.trim() || isLoading || !selectedCaseId) return;

    const userMessage: Message = {
      id: `user-${Date.now()}`,
      role: "user",
      content: input.trim(),
      timestamp: new Date(),
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setIsLoading(true);
    setError(null);

    // Create assistant message placeholder
    const assistantMessageId = `assistant-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: assistantMessageId,
        role: "assistant",
        content: "",
        timestamp: new Date(),
        isStreaming: true,
      },
    ]);

    try {
      abortControllerRef.current = new AbortController();

      const response = await fetch(`${API_BASE_URL}/agui/agent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          agent_name: "mega_agent",
          prompt: userMessage.content,
          case_id: selectedCaseId,
        }),
        signal: abortControllerRef.current.signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error("No response body");
      }

      const decoder = new TextDecoder();
      let buffer = "";
      let fullContent = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (line.startsWith("data: ")) {
            try {
              const event: AGUIEvent = JSON.parse(line.slice(6));

              switch (event.type) {
                case EventType.TEXT_MESSAGE_CONTENT:
                  if (event.delta) {
                    fullContent += event.delta;
                    setMessages((prev) =>
                      prev.map((msg) =>
                        msg.id === assistantMessageId
                          ? { ...msg, content: fullContent }
                          : msg
                      )
                    );
                  }
                  break;

                case EventType.STEP_STARTED:
                  setCurrentStep(event.step_name || null);
                  break;

                case EventType.STEP_FINISHED:
                  setCurrentStep(null);
                  break;

                case EventType.RUN_ERROR:
                  setError(event.error || "Unknown error");
                  break;

                case EventType.RUN_FINISHED:
                  setMessages((prev) =>
                    prev.map((msg) =>
                      msg.id === assistantMessageId
                        ? { ...msg, isStreaming: false }
                        : msg
                    )
                  );
                  break;
              }
            } catch {
              // Skip invalid JSON
            }
          }
        }
      }

      // Mark message as complete
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === assistantMessageId
            ? { ...msg, isStreaming: false, content: fullContent || "Ответ получен." }
            : msg
        )
      );
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setError((err as Error).message);
        // Remove empty assistant message on error
        setMessages((prev) =>
          prev.filter((msg) => msg.id !== assistantMessageId)
        );
      }
    } finally {
      setIsLoading(false);
      setCurrentStep(null);
      abortControllerRef.current = null;
    }
  }, [input, isLoading, selectedCaseId]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const stopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      setIsLoading(false);
    }
  };

  const clearHistory = () => {
    if (selectedCaseId) {
      localStorage.removeItem(`${CHAT_HISTORY_PREFIX}${selectedCaseId}`);
      setMessages([getWelcomeMessage()]);
    }
  };

  // Get selected case info
  const selectedCase = cases.find((c) => c.id === selectedCaseId);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="border-b border-border p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h1 className="text-xl font-semibold">Chat with AI Agent</h1>
            <p className="text-sm text-muted-foreground">
              Ask questions about your EB-1A case
            </p>
          </div>
          <div className="flex items-center gap-2">
            {currentStep && (
              <Badge variant="outline" className="animate-pulse">
                {currentStep}
              </Badge>
            )}
            <Badge variant="secondary">GPT-5.1</Badge>
          </div>
        </div>

        {/* Case Selector */}
        <div className="flex items-center gap-3">
          <label className="text-sm font-medium text-muted-foreground">
            Case:
          </label>
          {casesLoading ? (
            <Skeleton className="h-9 w-[300px]" />
          ) : casesError ? (
            <span className="text-sm text-destructive">Error: {casesError}</span>
          ) : (
            <select
              value={selectedCaseId}
              onChange={handleCaseChange}
              className="flex h-9 w-full max-w-md rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {cases.length === 0 ? (
                <option value="">No cases found</option>
              ) : (
                cases.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.client_name || "Unnamed"} - {c.status} ({c.id.slice(0, 8)}...)
                  </option>
                ))
              )}
            </select>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={clearHistory}
            title="Clear chat history for this case"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </Button>
        </div>

        {selectedCase && (
          <div className="mt-2 text-xs text-muted-foreground">
            Created: {new Date(selectedCase.created_at).toLocaleDateString()} |
            Updated: {new Date(selectedCase.updated_at).toLocaleDateString()}
          </div>
        )}
      </div>

      {/* Messages */}
      <ScrollArea className="flex-1 p-4" ref={scrollRef}>
        <div className="space-y-4 max-w-3xl mx-auto">
          {messages.map((message) => (
            <div
              key={message.id}
              className={`flex gap-3 ${
                message.role === "user" ? "flex-row-reverse" : ""
              }`}
            >
              <Avatar className="w-8 h-8">
                <AvatarFallback>
                  {message.role === "user" ? "U" : "AI"}
                </AvatarFallback>
              </Avatar>
              <Card
                className={`p-4 max-w-[80%] ${
                  message.role === "user"
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted"
                }`}
              >
                <div className="whitespace-pre-wrap text-sm">
                  {message.content}
                  {message.isStreaming && (
                    <span className="inline-block w-2 h-4 bg-current animate-pulse ml-1" />
                  )}
                </div>
                {!message.isStreaming && (
                  <p className="text-xs opacity-50 mt-2">
                    {message.timestamp.toLocaleTimeString()}
                  </p>
                )}
              </Card>
            </div>
          ))}

          {isLoading && messages[messages.length - 1]?.content === "" && (
            <div className="flex gap-3">
              <Avatar className="w-8 h-8">
                <AvatarFallback>AI</AvatarFallback>
              </Avatar>
              <Card className="p-4 bg-muted">
                <div className="space-y-2">
                  <Skeleton className="h-4 w-[250px]" />
                  <Skeleton className="h-4 w-[200px]" />
                </div>
              </Card>
            </div>
          )}
        </div>
      </ScrollArea>

      {/* Error */}
      {error && (
        <div className="px-4 py-2 bg-destructive/10 text-destructive text-sm">
          Error: {error}
        </div>
      )}

      {/* Input */}
      <div className="border-t border-border p-4">
        <div className="max-w-3xl mx-auto flex gap-2">
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={selectedCaseId ? "Задайте вопрос об EB-1A..." : "Выберите кейс для начала..."}
            className="min-h-[60px] max-h-[200px] resize-none"
            disabled={isLoading || !selectedCaseId}
          />
          {isLoading ? (
            <Button variant="destructive" onClick={stopGeneration}>
              <svg
                className="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </Button>
          ) : (
            <Button onClick={handleSubmit} disabled={!input.trim() || !selectedCaseId}>
              <svg
                className="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"
                />
              </svg>
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground text-center mt-2">
          Press Enter to send, Shift+Enter for new line
        </p>
      </div>
    </div>
  );
}
