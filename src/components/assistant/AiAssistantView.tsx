import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Send,
  Bot,
  User,
  RefreshCw,
  ShieldCheck,
  AlertTriangle,
  Download,
  Trash2,
  ArrowRight,
  BrainCircuit,
  FileCheck2,
  CheckCircle2,
  XCircle,
  Lock,
  Tag,
  ShieldAlert,
  Info,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../lib/api';
import { formatCurrency } from '../../lib/utils';
import type { TransactionCategory } from '../../types';
import { Button, EmptyState, FinancialCard, StatusBadge } from '../ui';

interface SourceReference {
  type:
    | 'ACCOUNT'
    | 'TRANSACTION'
    | 'BUDGET'
    | 'GOAL'
    | 'BILL'
    | 'SUBSCRIPTION'
    | 'LOAN'
    | 'ANOMALY';
  id?: string;
  label: string;
  amount?: number;
  date?: string;
}

interface ProposedAction {
  id: string;
  userId: string;
  actionType: 'CREATE_TRANSACTION' | 'UPDATE_TRANSACTION_CATEGORY';
  status: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';
  summary: string;
  payload: Record<string, unknown>;
  createdAt: string;
  expiresAt: string;
}

interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  citations?: string[];
  source?: 'GEMINI_SERVER_AI' | 'LOCAL_GROUNDED_ENGINE' | 'GUARDRAIL_REFUSAL';
  engineMode?: 'DETERMINISTIC_LOCAL' | 'GEMINI_ENHANCED' | 'GUARDRAIL_BLOCKED';
  providerStatus?: string;
  fallbackReason?: string;
  externalDataSentSummary?: string;
  uncertaintyLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
  uncertaintyReasons?: string[];
  structuredMetrics?: Array<{ label: string; value: string; numericValue?: number }>;
  sourceReferences?: SourceReference[];
  proposedAction?: ProposedAction;
  proposalResolution?: { status: 'CONFIRMED' | 'CANCELLED'; message: string };
  disclaimer?: string;
  timestamp: string;
}

interface CategoryRule {
  id: string;
  description: string;
  originalPrediction?: TransactionCategory;
  userCategory: TransactionCategory;
  timestamp: string;
}

const ALL_CATEGORIES: TransactionCategory[] = [
  'Food',
  'Groceries',
  'Transport',
  'Shopping',
  'Entertainment',
  'Bills',
  'Utilities',
  'Healthcare',
  'Education',
  'Travel',
  'Subscriptions',
  'Rent',
  'Insurance',
  'Investment',
  'Salary',
  'Freelance',
  'Other',
];

export const AiAssistantView: React.FC = () => {
  const { currency, user, setActiveTab } = useAuth();
  const [activeSubTab, setActiveSubTab] = useState<'chat' | 'categorizer'>('chat');

  const [aiStatus, setAiStatus] = useState<{
    externalProviderConfigured: boolean;
    externalProviderName: string;
    aiPersonalizationConsent: boolean;
    dataSharingConsent: boolean;
    learnedRulesCount: number;
  } | null>(null);
  const [useExternalAi, setUseExternalAi] = useState<boolean>(false);

  const firstName = user?.name?.trim().split(/\s+/)[0] || 'there';

  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    {
      id: 'welcome-1',
      sender: 'assistant',
      text: `Hello ${firstName}. Ask about your balances, category spending, budgets, savings goals, bills, subscriptions, or loans.\n\nAll numerical figures are calculated deterministically outside any language model from your authenticated ledger records. If you ask me to log or recategorize a transaction, I will stage a confirmation card first before modifying any data.`,
      citations: ['Authoritative PostgreSQL Ledger', 'Deterministic Minor-Unit Math'],
      source: 'LOCAL_GROUNDED_ENGINE',
      engineMode: 'DETERMINISTIC_LOCAL',
      externalDataSentSummary: 'None — computed 100% locally',
      uncertaintyLevel: 'LOW',
      uncertaintyReasons: [],
      timestamp: new Date().toISOString(),
    },
  ]);

  const [inputValue, setInputValue] = useState<string>('');
  const [isSending, setIsSending] = useState<boolean>(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);

  // Smart Categorization Trainer State
  const [catDesc, setCatDesc] = useState<string>('');
  const [catAmount, setCatAmount] = useState<string>('45');
  const [catType, setCatType] = useState<'EXPENSE' | 'INCOME'>('EXPENSE');
  const [catPreview, setCatPreview] = useState<{
    cleanDescription: string;
    extractedMerchant: string;
    predictedCategory: TransactionCategory;
    subcategory: string;
    confidence: number;
    isUncertain: boolean;
    learnedFromUserFeedback: boolean;
    alternativeCategories: Array<{ category: TransactionCategory; confidence: number }>;
    reasons: string[];
    explanation: string;
  } | null>(null);
  const [selectedOverrideCategory, setSelectedOverrideCategory] =
    useState<TransactionCategory>('Food');
  const [catRules, setCatRules] = useState<CategoryRule[]>([]);
  const [catFeedbackMsg, setCatFeedbackMsg] = useState<string | null>(null);
  const [isPreviewingCat, setIsPreviewingCat] = useState<boolean>(false);
  const [isSavingRule, setIsSavingRule] = useState<boolean>(false);

  const promptCategories = useMemo(() => {
    const samplePurchase = formatCurrency(currency === 'INR' ? 5000 : 250, currency);
    const sampleCoffee = formatCurrency(currency === 'INR' ? 350 : 12, currency);
    return [
      {
        category: 'Balances & Spending',
        prompts: [
          'Give me an overview of my net worth, income, and expenses.',
          'How much did I spend on Food and Groceries?',
          'What are my top 3 largest expenses?',
        ],
      },
      {
        category: 'Budgets, Goals & Obligations',
        prompts: [
          'How much of my monthly budget is remaining?',
          'Show my savings goals progress and estimated timelines.',
          'Summarize my unpaid bills, subscriptions, and loan EMIs.',
        ],
      },
      {
        category: 'Affordability & Confirmation-Gated Actions',
        prompts: [
          `Can I afford a ${samplePurchase} purchase right now?`,
          `Add an expense of ${sampleCoffee} at Blue Bottle Coffee for Food`,
          'Are there any flagged unusual expenses requiring review?',
        ],
      },
    ];
  }, [currency]);

  const loadAiMeta = useCallback(async () => {
    try {
      const [statusRes, rulesRes] = await Promise.all([
        api.getAiStatus(),
        api.getCategoryFeedbackRules(),
      ]);
      setAiStatus(statusRes);
      setCatRules(rulesRes.rules || []);
    } catch {
      // Non-fatal on initial load
    }
  }, []);

  useEffect(() => {
    loadAiMeta();
  }, [loadAiMeta]);

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, isSending]);

  const navigateForRefType = (type: SourceReference['type']) => {
    if (type === 'ACCOUNT') setActiveTab('accounts');
    else if (type === 'TRANSACTION') setActiveTab('transactions');
    else if (type === 'BUDGET') setActiveTab('budgets');
    else if (type === 'GOAL') setActiveTab('goals');
    else if (type === 'BILL') setActiveTab('bills');
    else if (type === 'SUBSCRIPTION') setActiveTab('subscriptions');
    else if (type === 'LOAN') setActiveTab('debt');
    else if (type === 'ANOMALY') setActiveTab('insights');
  };

  const handleSend = async (textToSend?: string) => {
    const query = (textToSend ?? inputValue).trim();
    if (!query || isSending) return;

    const userMsg: ChatMessage = {
      id: 'usr-' + Date.now(),
      sender: 'user',
      text: query,
      timestamp: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, userMsg]);
    if (!textToSend) setInputValue('');
    setIsSending(true);

    try {
      const res = await api.sendChatMessage(query, useExternalAi);
      const botMsg: ChatMessage = {
        id: 'bot-' + Date.now(),
        sender: 'assistant',
        text: res.reply,
        citations: res.citations,
        source: res.source,
        engineMode: res.engineMode,
        providerStatus: res.providerStatus,
        fallbackReason: res.fallbackReason,
        externalDataSentSummary: res.externalDataSentSummary,
        uncertaintyLevel: res.uncertaintyLevel,
        uncertaintyReasons: res.uncertaintyReasons,
        structuredMetrics: res.structuredMetrics,
        sourceReferences: res.sourceReferences,
        proposedAction: res.proposedAction,
        disclaimer: res.disclaimer,
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, botMsg]);
    } catch (err: unknown) {
      const errText =
        err instanceof Error
          ? err.message
          : 'Unable to reach the assistant right now. Check AI Personalization consent in Security & Privacy settings.';
      setMessages((prev) => [
        ...prev,
        {
          id: 'err-' + Date.now(),
          sender: 'assistant',
          text: errText,
          source: 'LOCAL_GROUNDED_ENGINE',
          uncertaintyLevel: 'HIGH',
          uncertaintyReasons: ['Request could not be completed.'],
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsSending(false);
    }
  };

  const handleProposalDecision = async (
    messageId: string,
    proposalId: string,
    confirmed: boolean
  ) => {
    if (confirmingId) return;
    try {
      setConfirmingId(proposalId);
      const res = await api.confirmChatAction(proposalId, confirmed);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                proposalResolution: {
                  status: res.status,
                  message: res.message,
                },
              }
            : m
        )
      );
      if (confirmed) {
        loadAiMeta();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to process action confirmation.';
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                proposalResolution: {
                  status: 'CANCELLED',
                  message: msg,
                },
              }
            : m
        )
      );
    } finally {
      setConfirmingId(null);
    }
  };

  const handleClearHistory = () => {
    setMessages([
      {
        id: 'welcome-reset-' + Date.now(),
        sender: 'assistant',
        text: 'Conversation cleared. Ask about your balances, spending breakdown, budgets, goals, or stage a confirmed transaction.',
        citations: ['Authoritative PostgreSQL Ledger'],
        source: 'LOCAL_GROUNDED_ENGINE',
        engineMode: 'DETERMINISTIC_LOCAL',
        externalDataSentSummary: 'None — computed 100% locally',
        uncertaintyLevel: 'LOW',
        uncertaintyReasons: [],
        timestamp: new Date().toISOString(),
      },
    ]);
  };

  const handleExportTranscript = () => {
    const textContent = messages
      .map(
        (m) =>
          `[${new Date(m.timestamp).toLocaleTimeString()}] ${m.sender.toUpperCase()} (${m.engineMode || 'USER'}):\n${m.text}\n${
            m.citations && m.citations.length > 0 ? `Citations: ${m.citations.join('; ')}\n` : ''
          }\n----------------------------------------\n`
      )
      .join('\n');

    const blob = new Blob([textContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cipherledger-ai-transcript-${new Date().toISOString().split('T')[0]}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePreviewCategory = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!catDesc.trim()) return;
    try {
      setIsPreviewingCat(true);
      setCatFeedbackMsg(null);
      const parsedAmt = Math.max(0, Number(catAmount) || 0);
      const res = await api.previewTransactionCategory(catDesc.trim(), parsedAmt, catType);
      setCatPreview(res);
      setSelectedOverrideCategory(res.predictedCategory);
    } catch (err: unknown) {
      setCatFeedbackMsg(
        err instanceof Error ? err.message : 'Unable to preview transaction categorization.'
      );
    } finally {
      setIsPreviewingCat(false);
    }
  };

  const handleSaveCategoryRule = async () => {
    if (!catDesc.trim()) return;
    try {
      setIsSavingRule(true);
      setCatFeedbackMsg(null);
      await api.saveCategoryFeedbackRule(
        catDesc.trim(),
        selectedOverrideCategory,
        catPreview?.predictedCategory
      );
      setCatFeedbackMsg(
        `Saved personal rule: "${catDesc.trim()}" → ${selectedOverrideCategory}. Applied strictly to your account.`
      );
      await loadAiMeta();
      const parsedAmt = Math.max(0, Number(catAmount) || 0);
      const updated = await api.previewTransactionCategory(catDesc.trim(), parsedAmt, catType);
      setCatPreview(updated);
    } catch (err: unknown) {
      setCatFeedbackMsg(
        err instanceof Error ? err.message : 'Failed to save categorization feedback rule.'
      );
    } finally {
      setIsSavingRule(false);
    }
  };

  const handleDeleteRule = async (id: string) => {
    try {
      await api.deleteCategoryFeedbackRule(id);
      setCatRules((prev) => prev.filter((r) => r.id !== id));
      setAiStatus((prev) =>
        prev ? { ...prev, learnedRulesCount: Math.max(0, prev.learnedRulesCount - 1) } : prev
      );
    } catch {
      // Ignore deletion failure quietly
    }
  };

  const externalReady = Boolean(
    aiStatus?.externalProviderConfigured &&
      aiStatus?.aiPersonalizationConsent &&
      aiStatus?.dataSharingConsent
  );

  return (
    <div className="space-y-6 pb-12" data-testid="ai-assistant-view">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl font-bold text-[var(--cl-text)] tracking-tight">
              AI Financial Assistant
            </h1>
            <StatusBadge tone="ai">Privacy-Aware · Grounded</StatusBadge>
          </div>
          <p className="text-xs text-[var(--cl-text-muted)] mt-1">
            Deterministic ledger calculations, prompt-injection guardrails, confirmation-gated
            actions, and personal categorization rules
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <div
            className="inline-flex rounded-[var(--cl-radius-md)] p-0.5 bg-[var(--cl-surface)] border border-[var(--cl-border)]"
            role="tablist"
            aria-label="Assistant mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeSubTab === 'chat'}
              data-testid="ai-tab-chat"
              onClick={() => setActiveSubTab('chat')}
              className={`px-3 py-1.5 rounded-[var(--cl-radius-sm)] text-xs font-medium transition-colors cursor-pointer ${
                activeSubTab === 'chat'
                  ? 'bg-[var(--cl-primary)] text-[var(--cl-bg)] font-semibold'
                  : 'text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]'
              }`}
            >
              Financial Assistant
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSubTab === 'categorizer'}
              data-testid="ai-tab-categorizer"
              onClick={() => setActiveSubTab('categorizer')}
              className={`px-3 py-1.5 rounded-[var(--cl-radius-sm)] text-xs font-medium transition-colors cursor-pointer flex items-center gap-1.5 ${
                activeSubTab === 'categorizer'
                  ? 'bg-[var(--cl-primary)] text-[var(--cl-bg)] font-semibold'
                  : 'text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]'
              }`}
            >
              <Tag className="w-3.5 h-3.5" />
              <span>Smart Categorizer ({catRules.length})</span>
            </button>
          </div>

          {activeSubTab === 'chat' && (
            <>
              <Button variant="secondary" size="sm" onClick={handleExportTranscript}>
                <Download className="w-3.5 h-3.5" />
                <span>Export</span>
              </Button>
              <Button variant="ghost" size="sm" onClick={handleClearHistory}>
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Privacy & Engine Control Strip */}
      <div
        className="p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border)] flex flex-col md:flex-row md:items-center justify-between gap-3"
        data-testid="ai-privacy-bar"
      >
        <div className="flex items-center gap-2.5 flex-wrap text-xs">
          <StatusBadge tone="positive">
            <Lock className="w-3 h-3" /> Local Deterministic Math
          </StatusBadge>
          <span className="text-[var(--cl-text-secondary)]">
            {useExternalAi
              ? externalReady
                ? 'External Gemini enabled (minimized aggregate totals only; zero PII or raw notes).'
                : 'External Gemini unavailable or missing Data Sharing consent — requests answer locally.'
              : '100% local grounded mode — zero data leaves your server.'}
          </span>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-[var(--cl-text-secondary)] cursor-pointer shrink-0">
          <input
            type="checkbox"
            checked={useExternalAi}
            onChange={(e) => setUseExternalAi(e.target.checked)}
            data-testid="ai-external-toggle"
            className="rounded border-[var(--cl-border-strong)] accent-[var(--cl-ai)] cursor-pointer"
          />
          <span>Optional Gemini phrasing (minimized aggregates)</span>
        </label>
      </div>

      {activeSubTab === 'chat' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Chat Panel */}
          <div className="lg:col-span-2 cl-card flex flex-col h-[660px] overflow-hidden">
            <div className="px-5 py-3 border-b border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-[var(--cl-radius-md)] bg-[var(--cl-ai-subtle)] border border-[var(--cl-ai-border)] flex items-center justify-center text-[var(--cl-ai)] shrink-0">
                  <BrainCircuit className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--cl-text)]">
                    Grounded Ledger Session
                  </div>
                  <div className="text-[11px] text-[var(--cl-text-muted)] truncate">
                    Numeric checks + prompt-injection guardrails active
                  </div>
                </div>
              </div>

              <StatusBadge tone="positive" className="shrink-0 whitespace-nowrap">
                <ShieldCheck className="w-3 h-3" /> Tenant Isolated
              </StatusBadge>
            </div>

            <div
              ref={messagesContainerRef}
              className="flex-1 p-5 overflow-y-auto space-y-4"
              data-testid="ai-message-list"
            >
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex gap-3 ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  {msg.sender === 'assistant' && (
                    <div
                      className={`w-8 h-8 rounded-[var(--cl-radius-md)] border flex items-center justify-center shrink-0 mt-0.5 ${
                        msg.source === 'GUARDRAIL_REFUSAL'
                          ? 'bg-[var(--cl-expense-subtle)] border-[var(--cl-expense-border)] text-[var(--cl-expense)]'
                          : 'bg-[var(--cl-ai-subtle)] border-[var(--cl-ai-border)] text-[var(--cl-ai)]'
                      }`}
                    >
                      {msg.source === 'GUARDRAIL_REFUSAL' ? (
                        <ShieldAlert className="w-4 h-4" />
                      ) : (
                        <Bot className="w-4 h-4" />
                      )}
                    </div>
                  )}

                  <div
                    className={`max-w-[88%] rounded-[var(--cl-radius-lg)] p-4 text-xs leading-relaxed space-y-3 ${
                      msg.sender === 'user'
                        ? 'bg-[var(--cl-primary)] text-[var(--cl-bg)] font-medium rounded-tr-none'
                        : 'bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-[var(--cl-text)] rounded-tl-none'
                    }`}
                  >
                    {msg.sender === 'assistant' && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {msg.source === 'GUARDRAIL_REFUSAL' ? (
                          <StatusBadge tone="negative" data-testid="ai-guardrail-badge">
                            Security Guardrail
                          </StatusBadge>
                        ) : msg.engineMode === 'GEMINI_ENHANCED' ? (
                          <StatusBadge tone="ai">Gemini (Minimized)</StatusBadge>
                        ) : (
                          <StatusBadge tone="neutral">Deterministic Local</StatusBadge>
                        )}

                        {msg.uncertaintyLevel && msg.source !== 'GUARDRAIL_REFUSAL' && (
                          <StatusBadge
                            tone={
                              msg.uncertaintyLevel === 'LOW'
                                ? 'positive'
                                : msg.uncertaintyLevel === 'MEDIUM'
                                  ? 'warning'
                                  : 'negative'
                            }
                            data-testid="ai-uncertainty-badge"
                          >
                            {msg.uncertaintyLevel} UNCERTAINTY
                          </StatusBadge>
                        )}
                      </div>
                    )}

                    <p className="whitespace-pre-line">{msg.text}</p>

                    {msg.fallbackReason && (
                      <div
                        className="flex items-start gap-2 p-2.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-warning-subtle)] border border-[var(--cl-warning-border)] text-[11px] text-[var(--cl-warning)]"
                        data-testid="ai-fallback-banner"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{msg.fallbackReason}</span>
                      </div>
                    )}

                    {msg.structuredMetrics && msg.structuredMetrics.length > 0 && (
                      <div
                        className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                        data-testid="ai-structured-metrics"
                      >
                        {msg.structuredMetrics.map((metric, idx) => (
                          <div
                            key={idx}
                            className="p-2.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface)] border border-[var(--cl-border)]"
                          >
                            <div className="text-[10px] uppercase tracking-wider text-[var(--cl-text-muted)]">
                              {metric.label}
                            </div>
                            <div className="text-xs font-mono font-semibold text-[var(--cl-text)] mt-0.5 tabular-nums">
                              {metric.value}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Explicit Confirmation Gate for Proposed Mutations */}
                    {msg.proposedAction && (
                      <div
                        className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface)] border border-[var(--cl-warning-border)] space-y-2.5"
                        data-testid="ai-proposal-card"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-[var(--cl-warning)] uppercase tracking-wider">
                            Confirmation Required Before Execution
                          </span>
                          <span className="text-[10px] font-mono text-[var(--cl-text-muted)]">
                            {msg.proposedAction.actionType}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--cl-text)]">{msg.proposedAction.summary}</p>

                        {msg.proposalResolution ? (
                          <div
                            data-testid="ai-proposal-resolution"
                            className={`flex items-center gap-2 p-2 rounded-[var(--cl-radius-sm)] text-[11px] font-medium ${
                              msg.proposalResolution.status === 'CONFIRMED'
                                ? 'bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)]'
                                : 'bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)]'
                            }`}
                          >
                            {msg.proposalResolution.status === 'CONFIRMED' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>{msg.proposalResolution.message}</span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 pt-1">
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={confirmingId === msg.proposedAction.id}
                              onClick={() =>
                                handleProposalDecision(msg.id, msg.proposedAction!.id, true)
                              }
                              data-testid="ai-confirm-action-btn"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>
                                {confirmingId === msg.proposedAction.id
                                  ? 'Executing...'
                                  : 'Confirm & Execute'}
                              </span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={confirmingId === msg.proposedAction.id}
                              onClick={() =>
                                handleProposalDecision(msg.id, msg.proposedAction!.id, false)
                              }
                              data-testid="ai-cancel-action-btn"
                            >
                              Cancel
                            </Button>
                          </div>
                        )}
                      </div>
                    )}

                    {msg.sourceReferences && msg.sourceReferences.length > 0 && (
                      <div className="pt-2 border-t border-[var(--cl-border)] space-y-1.5">
                        <div className="flex items-center gap-1 text-[10px] font-semibold text-[var(--cl-text-muted)] uppercase tracking-wider">
                          <FileCheck2 className="w-3 h-3 text-[var(--cl-primary)]" />
                          <span>Source Ledger References</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {msg.sourceReferences.map((ref, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => navigateForRefType(ref.type)}
                              className="px-2 py-0.5 rounded-[var(--cl-radius-sm)] text-[10px] font-mono bg-[var(--cl-surface)] border border-[var(--cl-border)] text-[var(--cl-text-secondary)] hover:border-[var(--cl-primary-border)] hover:text-[var(--cl-text)] transition-colors cursor-pointer"
                            >
                              {ref.type}: {ref.label}
                              {ref.amount !== undefined
                                ? ` (${formatCurrency(ref.amount, currency)})`
                                : ''}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {msg.uncertaintyReasons && msg.uncertaintyReasons.length > 0 && (
                      <p className="text-[11px] text-[var(--cl-text-muted)] flex items-start gap-1.5">
                        <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--cl-warning)]" />
                        <span>{msg.uncertaintyReasons.join(' ')}</span>
                      </p>
                    )}

                    <div
                      className={`flex items-center justify-between gap-2 text-[10px] ${
                        msg.sender === 'user'
                          ? 'text-[var(--cl-bg)]/80'
                          : 'text-[var(--cl-text-muted)]'
                      }`}
                    >
                      <span>{msg.externalDataSentSummary || ''}</span>
                      <span className="font-mono">
                        {new Date(msg.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  </div>

                  {msg.sender === 'user' && (
                    <div className="w-8 h-8 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface-2)] border border-[var(--cl-border-strong)] flex items-center justify-center text-[var(--cl-text)] shrink-0 mt-0.5">
                      <User className="w-4 h-4" />
                    </div>
                  )}
                </div>
              ))}

              {isSending && (
                <div className="flex gap-3 items-center text-xs text-[var(--cl-text-muted)]">
                  <div className="w-8 h-8 rounded-[var(--cl-radius-md)] bg-[var(--cl-ai-subtle)] border border-[var(--cl-ai-border)] flex items-center justify-center text-[var(--cl-ai)] shrink-0">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  </div>
                  <div className="px-3.5 py-2.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                    Computing deterministic totals from your ledger...
                  </div>
                </div>
              )}

            </div>

            <div className="p-4 border-t border-[var(--cl-border)] bg-[var(--cl-surface)]">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSend();
                }}
                className="flex items-center gap-2"
              >
                <label htmlFor="ai-chat-input" className="sr-only">
                  Ask the financial assistant
                </label>
                <input
                  id="ai-chat-input"
                  data-testid="ai-chat-input"
                  type="text"
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  placeholder="Ask about spending, budgets, affordability, or stage a confirmed entry..."
                  disabled={isSending}
                  className="flex-1 px-3.5 py-2.5 text-xs bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] rounded-[var(--cl-radius-md)] text-[var(--cl-text)] placeholder-[var(--cl-text-muted)] focus:outline-none focus:border-[var(--cl-primary)] disabled:opacity-50"
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={isSending || !inputValue.trim()}
                  data-testid="ai-chat-send-btn"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Send</span>
                </Button>
              </form>
            </div>
          </div>

          {/* Right Rail: Prompts & Privacy Disclosure */}
          <div className="space-y-4">
            <FinancialCard title="Suggested Queries" subtitle="Grounded on your authenticated ledger">
              <div className="space-y-4">
                {promptCategories.map((cat, idx) => (
                  <div key={idx} className="space-y-1.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)]">
                      {cat.category}
                    </p>
                    <div className="space-y-1.5">
                      {cat.prompts.map((p, pIdx) => (
                        <button
                          key={pIdx}
                          type="button"
                          onClick={() => handleSend(p)}
                          className="w-full text-left px-3 py-2 rounded-[var(--cl-radius-md)] text-xs text-[var(--cl-text-secondary)] bg-[var(--cl-bg-elevated)] hover:bg-[var(--cl-surface-hover)] hover:text-[var(--cl-text)] border border-[var(--cl-border)] transition-colors flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <span className="line-clamp-2">{p}</span>
                          <ArrowRight className="w-3.5 h-3.5 text-[var(--cl-text-muted)] shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </FinancialCard>

            <FinancialCard
              title="Privacy & Safety Boundaries"
              action={<ShieldCheck className="w-4 h-4 text-[var(--cl-primary)]" />}
            >
              <ul className="space-y-2 text-xs text-[var(--cl-text-secondary)]">
                <li>• API keys remain strictly server-side — never bundled in client code.</li>
                <li>• Monetary arithmetic runs deterministically outside the language model.</li>
                <li>
                  • Optional external Gemini calls send minimized aggregates only — never names,
                  emails, account IDs, or raw transaction notes.
                </li>
                <li>
                  • Assistant-proposed transactions or recategorizations require explicit
                  confirmation before any ledger change.
                </li>
              </ul>
              <div className="mt-3 pt-3 border-t border-[var(--cl-border)] flex items-center justify-between text-[11px]">
                <span className="text-[var(--cl-text-muted)]">Manage AI & Data consent</span>
                <button
                  type="button"
                  onClick={() => setActiveTab('security')}
                  className="font-semibold text-[var(--cl-primary)] hover:underline cursor-pointer"
                >
                  Security Settings →
                </button>
              </div>
            </FinancialCard>
          </div>
        </div>
      ) : (
        /* Smart Categorization & Personal Feedback Studio */
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6" data-testid="ai-categorizer-panel">
          <FinancialCard
            title="Test & Train Smart Categorization"
            subtitle="Preview deterministic taxonomy matching and save private per-user correction rules"
          >
            <form onSubmit={handlePreviewCategory} className="space-y-4">
              <div className="space-y-1">
                <label
                  htmlFor="cat-desc-input"
                  className="text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  Transaction Description or Merchant
                </label>
                <input
                  id="cat-desc-input"
                  data-testid="cat-desc-input"
                  type="text"
                  value={catDesc}
                  onChange={(e) => setCatDesc(e.target.value)}
                  placeholder="e.g., Blue Bottle Coffee Roasters or Kyoto Aikido Dojo"
                  className="w-full px-3 py-2 text-xs rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="cat-amount-input"
                    className="text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Amount ({currency})
                  </label>
                  <input
                    id="cat-amount-input"
                    type="number"
                    min="0"
                    step="any"
                    value={catAmount}
                    onChange={(e) => setCatAmount(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="cat-type-select"
                    className="text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Type
                  </label>
                  <select
                    id="cat-type-select"
                    value={catType}
                    onChange={(e) => setCatType(e.target.value as 'EXPENSE' | 'INCOME')}
                    className="w-full px-3 py-2 text-xs rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                  >
                    <option value="EXPENSE">Expense</option>
                    <option value="INCOME">Income</option>
                  </select>
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={isPreviewingCat || !catDesc.trim()}
                data-testid="cat-preview-btn"
              >
                {isPreviewingCat ? 'Analyzing...' : 'Preview Category'}
              </Button>
            </form>

            {catFeedbackMsg && (
              <div
                role="status"
                data-testid="cat-feedback-status"
                className="mt-4 p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-xs text-[var(--cl-primary)]"
              >
                {catFeedbackMsg}
              </div>
            )}

            {catPreview && (
              <div
                className="mt-4 p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] space-y-3"
                data-testid="cat-preview-result"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-[var(--cl-text)]">
                      {catPreview.predictedCategory}
                    </span>
                    <StatusBadge tone={catPreview.isUncertain ? 'warning' : 'positive'}>
                      {catPreview.confidence}% confidence
                    </StatusBadge>
                    {catPreview.learnedFromUserFeedback && (
                      <StatusBadge tone="ai" data-testid="cat-learned-badge">
                        Personal Rule
                      </StatusBadge>
                    )}
                  </div>
                  <span className="text-[11px] text-[var(--cl-text-muted)]">
                    {catPreview.subcategory}
                  </span>
                </div>

                <ul className="space-y-1 text-[11px] text-[var(--cl-text-secondary)]">
                  {catPreview.reasons.map((r, i) => (
                    <li key={i}>• {r}</li>
                  ))}
                </ul>

                <div className="pt-3 border-t border-[var(--cl-border)] flex flex-col sm:flex-row sm:items-center gap-2">
                  <label htmlFor="cat-override-select" className="sr-only">
                    Correct category
                  </label>
                  <select
                    id="cat-override-select"
                    data-testid="cat-override-select"
                    value={selectedOverrideCategory}
                    onChange={(e) =>
                      setSelectedOverrideCategory(e.target.value as TransactionCategory)
                    }
                    className="flex-1 px-3 py-1.5 text-xs rounded-[var(--cl-radius-md)] bg-[var(--cl-surface)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  >
                    {ALL_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={isSavingRule}
                    onClick={handleSaveCategoryRule}
                    data-testid="cat-save-rule-btn"
                  >
                    {isSavingRule ? 'Saving...' : 'Save Personal Rule'}
                  </Button>
                </div>
              </div>
            )}
          </FinancialCard>

          <FinancialCard
            title="Your Learned Categorization Rules"
            subtitle="Strictly scoped to your account and persisted in PostgreSQL"
            data-testid="cat-rules-list"
          >
            {catRules.length === 0 ? (
              <EmptyState
                icon={<Tag className="w-6 h-6" />}
                title="No personal rules saved yet"
                description="Correct any transaction category or use the trainer on the left to teach custom merchant mappings."
              />
            ) : (
              <div className="divide-y divide-[var(--cl-border)] -mx-5 -mb-5">
                {catRules.map((rule) => (
                  <div
                    key={rule.id}
                    className="px-5 py-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--cl-text)] truncate">
                        {rule.description}
                      </p>
                      <p className="text-[11px] text-[var(--cl-text-muted)]">
                        {rule.originalPrediction ? `${rule.originalPrediction} → ` : 'Maps to '}
                        <span className="font-semibold text-[var(--cl-primary)]">
                          {rule.userCategory}
                        </span>
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleDeleteRule(rule.id)}
                      aria-label={`Delete rule for ${rule.description}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </FinancialCard>
        </div>
      )}
    </div>
  );
};
