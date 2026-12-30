import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Send,
  Bot,
  User,
  X,
  RefreshCw,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  ShieldAlert,
  BrainCircuit,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../lib/api';
import { formatCurrency } from '../../lib/utils';
import { Button, StatusBadge } from '../ui';

interface DrawerMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  citations?: string[];
  source?: 'GEMINI_SERVER_AI' | 'LOCAL_GROUNDED_ENGINE' | 'GUARDRAIL_REFUSAL';
  uncertaintyLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
  structuredMetrics?: Array<{ label: string; value: string }>;
  proposedAction?: {
    id: string;
    actionType: 'CREATE_TRANSACTION' | 'UPDATE_TRANSACTION_CATEGORY';
    summary: string;
  };
  proposalResolution?: { status: 'CONFIRMED' | 'CANCELLED'; message: string };
  timestamp: string;
}

export const AiAssistantDrawer: React.FC = () => {
  const { isChatOpen, setIsChatOpen, currency, user } = useAuth();
  const firstName = user?.name?.trim().split(/\s+/)[0] || 'there';

  const [messages, setMessages] = useState<DrawerMessage[]>(() => [
    {
      id: 'init-1',
      sender: 'assistant',
      text: `Hello ${firstName}. Ask about your balances, spending categories, budgets, or savings goals. Every figure is computed deterministically from your private ledger.`,
      citations: ['Local Deterministic Engine'],
      source: 'LOCAL_GROUNDED_ENGINE',
      uncertaintyLevel: 'LOW',
      timestamp: new Date().toISOString(),
    },
  ]);
  const [inputValue, setInputValue] = useState<string>('');
  const [isSending, setIsSending] = useState<boolean>(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);

  const suggestedQueries = useMemo(() => {
    const samplePurchase = formatCurrency(currency === 'INR' ? 5000 : 250, currency);
    return [
      'How much did I spend on Food?',
      'What are my top 3 largest expenses?',
      'How much of my monthly budget is remaining?',
      `Can I afford a ${samplePurchase} purchase?`,
    ];
  }, [currency]);

  useEffect(() => {
    if (!isChatOpen) return;
    const el = messagesContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsChatOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [messages, isSending, isChatOpen, setIsChatOpen]);

  const handleSend = async (textToSend?: string) => {
    const q = (textToSend ?? inputValue).trim();
    if (!q || isSending) return;

    setMessages((prev) => [
      ...prev,
      {
        id: 'usr-' + Date.now(),
        sender: 'user',
        text: q,
        timestamp: new Date().toISOString(),
      },
    ]);
    if (!textToSend) setInputValue('');
    setIsSending(true);

    try {
      const res = await api.sendChatMessage(q, false);
      setMessages((prev) => [
        ...prev,
        {
          id: 'bot-' + Date.now(),
          sender: 'assistant',
          text: res.reply,
          citations: res.citations,
          source: res.source,
          uncertaintyLevel: res.uncertaintyLevel,
          structuredMetrics: res.structuredMetrics,
          proposedAction: res.proposedAction,
          timestamp: new Date().toISOString(),
        },
      ]);
    } catch (err: unknown) {
      setMessages((prev) => [
        ...prev,
        {
          id: 'err-' + Date.now(),
          sender: 'assistant',
          text:
            err instanceof Error
              ? err.message
              : 'Unable to complete your request. Verify AI consent settings and try again.',
          source: 'LOCAL_GROUNDED_ENGINE',
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsSending(false);
    }
  };

  const handleProposalDecision = async (
    msgId: string,
    proposalId: string,
    confirmed: boolean
  ) => {
    if (confirmingId) return;
    try {
      setConfirmingId(proposalId);
      const res = await api.confirmChatAction(proposalId, confirmed);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, proposalResolution: { status: res.status, message: res.message } }
            : m
        )
      );
    } catch (err: unknown) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                proposalResolution: {
                  status: 'CANCELLED',
                  message: err instanceof Error ? err.message : 'Action failed.',
                },
              }
            : m
        )
      );
    } finally {
      setConfirmingId(null);
    }
  };

  if (!isChatOpen) return null;

  return (
    <div
      role="dialog"
      aria-label="Grounded Financial Assistant"
      data-testid="ai-assistant-drawer"
      className="fixed inset-y-0 right-0 z-50 w-full sm:w-[440px] bg-[var(--cl-surface)] border-l border-[var(--cl-border-strong)] shadow-[var(--cl-shadow-lg)] flex flex-col"
    >
      <div className="p-4 border-b border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-[var(--cl-radius-md)] bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)] border border-[var(--cl-ai-border)] shrink-0">
            <BrainCircuit className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className="text-sm font-semibold text-[var(--cl-text)] truncate">
                Financial Assistant
              </h3>
              <StatusBadge tone="positive">Local</StatusBadge>
            </div>
            <p className="text-[11px] text-[var(--cl-text-muted)] truncate">
              Deterministic calculations · Private ledger
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setIsChatOpen(false)}
          aria-label="Close assistant drawer"
          className="p-1.5 rounded-[var(--cl-radius-sm)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div ref={messagesContainerRef} className="flex-1 overflow-y-auto p-4 space-y-3.5">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex gap-2.5 ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            {msg.sender === 'assistant' && (
              <div className="w-7 h-7 rounded-[var(--cl-radius-sm)] bg-[var(--cl-ai-subtle)] border border-[var(--cl-ai-border)] flex items-center justify-center text-[var(--cl-ai)] shrink-0 mt-0.5">
                {msg.source === 'GUARDRAIL_REFUSAL' ? (
                  <ShieldAlert className="w-3.5 h-3.5 text-[var(--cl-expense)]" />
                ) : (
                  <Bot className="w-3.5 h-3.5" />
                )}
              </div>
            )}

            <div
              className={`max-w-[85%] rounded-[var(--cl-radius-lg)] p-3 text-xs leading-relaxed space-y-2 ${
                msg.sender === 'user'
                  ? 'bg-[var(--cl-primary)] text-[var(--cl-bg)] font-medium'
                  : 'bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-[var(--cl-text)]'
              }`}
            >
              <p className="whitespace-pre-wrap">{msg.text}</p>

              {msg.structuredMetrics && msg.structuredMetrics.length > 0 && (
                <div className="grid grid-cols-2 gap-1.5">
                  {msg.structuredMetrics.slice(0, 4).map((m, i) => (
                    <div
                      key={i}
                      className="p-2 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-border)]"
                    >
                      <div className="text-[9px] uppercase text-[var(--cl-text-muted)] truncate">
                        {m.label}
                      </div>
                      <div className="text-[11px] font-mono font-semibold text-[var(--cl-text)] truncate">
                        {m.value}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {msg.proposedAction && (
                <div className="p-2.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface)] border border-[var(--cl-warning-border)] space-y-2">
                  <p className="text-[11px] font-semibold text-[var(--cl-warning)]">
                    Confirm Proposed Action
                  </p>
                  <p className="text-[11px] text-[var(--cl-text)]">{msg.proposedAction.summary}</p>
                  {msg.proposalResolution ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-[var(--cl-primary)]">
                      {msg.proposalResolution.status === 'CONFIRMED' ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-[var(--cl-text-muted)]" />
                      )}
                      <span>{msg.proposalResolution.message}</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={confirmingId === msg.proposedAction.id}
                        onClick={() =>
                          handleProposalDecision(msg.id, msg.proposedAction!.id, true)
                        }
                      >
                        Confirm
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={confirmingId === msg.proposedAction.id}
                        onClick={() =>
                          handleProposalDecision(msg.id, msg.proposedAction!.id, false)
                        }
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {msg.citations && msg.citations.length > 0 && (
                <div className="pt-1.5 border-t border-[var(--cl-border)] flex flex-wrap gap-1">
                  {msg.citations.slice(0, 3).map((cite, idx) => (
                    <span
                      key={idx}
                      className="px-1.5 py-0.5 rounded text-[9px] font-mono bg-[var(--cl-surface)] text-[var(--cl-text-secondary)] border border-[var(--cl-border)]"
                    >
                      {cite}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {msg.sender === 'user' && (
              <div className="w-7 h-7 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface-2)] border border-[var(--cl-border-strong)] text-[var(--cl-text)] flex items-center justify-center shrink-0 mt-0.5">
                <User className="w-3.5 h-3.5" />
              </div>
            )}
          </div>
        ))}

        {isSending && (
          <div className="flex gap-2.5 items-center text-xs text-[var(--cl-text-muted)]">
            <div className="w-7 h-7 rounded-[var(--cl-radius-sm)] bg-[var(--cl-ai-subtle)] border border-[var(--cl-ai-border)] flex items-center justify-center text-[var(--cl-ai)] shrink-0">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            </div>
            <div className="px-3 py-2 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
              Analyzing your private records...
            </div>
          </div>
        )}

      </div>

      <div className="px-4 py-2.5 border-t border-[var(--cl-border)] bg-[var(--cl-bg-elevated)]">
        <p className="text-[10px] font-semibold text-[var(--cl-text-muted)] uppercase tracking-wider mb-1.5">
          Quick Queries
        </p>
        <div className="flex flex-wrap gap-1.5">
          {suggestedQueries.map((q, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => handleSend(q)}
              className="text-[11px] px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] hover:bg-[var(--cl-surface-hover)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] border border-[var(--cl-border)] transition-colors text-left cursor-pointer"
            >
              {q}
            </button>
          ))}
        </div>
      </div>

      <div className="p-4 border-t border-[var(--cl-border)] bg-[var(--cl-surface)]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
          className="flex items-center gap-2"
        >
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder="Ask about spending, budgets, or goals..."
            className="flex-1 bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] rounded-[var(--cl-radius-md)] px-3 py-2 text-xs text-[var(--cl-text)] placeholder-[var(--cl-text-muted)] focus:outline-none focus:border-[var(--cl-primary)]"
          />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={!inputValue.trim() || isSending}
            aria-label="Send message"
          >
            <Send className="w-3.5 h-3.5" />
          </Button>
        </form>

        <p className="text-[10px] text-[var(--cl-text-muted)] text-center mt-2 flex items-center justify-center gap-1">
          <ShieldCheck className="w-3 h-3 text-[var(--cl-primary)]" />
          <span>Deterministic ledger calculations. Not regulated financial advice.</span>
        </p>
      </div>
    </div>
  );
};
