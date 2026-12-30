import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Mic,
  MicOff,
  AlertCircle,
  AlertTriangle,
  X,
  Volume2,
  ArrowRight,
  ShieldCheck,
  Info,
  Keyboard,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { api } from '../../lib/api';
import { formatCurrency } from '../../lib/utils';
import { FinancialAccount, TransactionCategory, PaymentMethod, TransactionType } from '../../types';
import { Button, StatusBadge } from '../ui';

interface VoiceExpenseModalProps {
  isOpen: boolean;
  onClose: () => void;
  onTransactionCreated: () => void;
}

export type MicState =
  'idle' | 'requesting' | 'granted' | 'denied' | 'unavailable' | 'listening' | 'error';

export type SpeechState =
  | 'idle'
  | 'starting'
  | 'listening'
  | 'ended'
  | 'unsupported'
  | 'network-error'
  | 'not-allowed'
  | 'error';

const SAMPLE_VOICE_PROMPTS = [
  'Paid $42.50 at Trader Joes for groceries with debit card',
  'I spent 450 rupees on dinner at Pizza Hut using UPI',
  'Uber cab to airport 850 rupees on credit card',
  'Received $4,500 monthly salary from Meridian Corp via bank transfer',
];

const CATEGORIES: TransactionCategory[] = [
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
  'Salary',
  'Freelance',
  'Other',
];

const PAYMENT_METHODS: PaymentMethod[] = [
  'UPI / Instant Transfer',
  'Credit Card',
  'Debit Card',
  'Net Banking',
  'Bank Transfer',
  'Cash',
];

export const VoiceExpenseModal: React.FC<VoiceExpenseModalProps> = ({
  isOpen,
  onClose,
  onTransactionCreated,
}) => {
  const { currency } = useAuth();
  const { pushToast } = useTheme();

  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [accountId, setAccountId] = useState<string>('');
  const [micState, setMicState] = useState<MicState>('idle');
  const [speechState, setSpeechState] = useState<SpeechState>('idle');

  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [transcript, setTranscript] = useState<string>('');
  const [recordingSeconds, setRecordingSeconds] = useState<number>(0);
  const [step, setStep] = useState<'listen' | 'review'>('listen');
  const [isParsing, setIsParsing] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState<number>(0);

  const [amount, setAmount] = useState<number>(0);
  const [category, setCategory] = useState<TransactionCategory>('Food');
  const [merchant, setMerchant] = useState<string>('');
  const [type, setType] = useState<TransactionType>('EXPENSE');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Debit Card');
  const [date, setDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [notes, setNotes] = useState<string>('');
  const [confidence, setConfidence] = useState<number>(0);
  const [isLowConfidence, setIsLowConfidence] = useState<boolean>(false);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [confirmedReview, setConfirmedReview] = useState<boolean>(false);

  const recognitionRef = useRef<any>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameRef = useRef<number | null>(null);

  const activeAccounts = useMemo(() => accounts.filter((a) => a.status !== 'CLOSED'), [accounts]);

  const cleanupAudio = () => {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (analyserRef.current) {
      try {
        analyserRef.current.disconnect();
      } catch {
        // ignore
      }
      analyserRef.current = null;
    }
    if (audioContextRef.current) {
      try {
        if (audioContextRef.current.state !== 'closed') {
          audioContextRef.current.close();
        }
      } catch {
        // ignore
      }
      audioContextRef.current = null;
    }
    if (mediaStreamRef.current) {
      try {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      } catch {
        // ignore
      }
      mediaStreamRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setIsRecording(false);
    setAudioLevel(0);
  };

  useEffect(() => {
    if (isOpen) {
      setStep('listen');
      setTranscript('');
      setErrorMsg(null);
      setInfoMsg(null);
      setRecordingSeconds(0);
      setIsRecording(false);
      setAudioLevel(0);
      setMicState('idle');
      setConfirmedReview(false);
      setParseWarnings([]);

      const SpeechRecognition =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

      if (!SpeechRecognition) {
        setSpeechState('unsupported');
        setInfoMsg(
          'Browser speech recognition is unavailable in this environment. Type your expense below or switch directly to manual entry.'
        );
      } else {
        setSpeechState('idle');
      }

      api
        .getAccounts()
        .then((res) => {
          const accs: FinancialAccount[] = res.accounts || [];
          setAccounts(accs);
          const firstActive = accs.find((a) => a.status !== 'CLOSED');
          if (firstActive) setAccountId(firstActive.id);
        })
        .catch(() => {});
    } else {
      cleanupAudio();
    }
  }, [isOpen]);

  useEffect(() => {
    if (isRecording) {
      timerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } else if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [isRecording]);

  useEffect(() => () => cleanupAudio(), []);

  if (!isOpen) return null;

  const stopRecording = () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (mediaStreamRef.current) {
      try {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      } catch {
        // ignore
      }
      mediaStreamRef.current = null;
    }
    if (audioContextRef.current) {
      try {
        if (audioContextRef.current.state !== 'closed') audioContextRef.current.close();
      } catch {
        // ignore
      }
      audioContextRef.current = null;
    }
    if (analyserRef.current) {
      try {
        analyserRef.current.disconnect();
      } catch {
        // ignore
      }
      analyserRef.current = null;
    }
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    setIsRecording(false);
    setAudioLevel(0);
    setMicState((prev) => (prev === 'listening' ? 'granted' : prev));
    setSpeechState((prev) => (prev === 'listening' || prev === 'starting' ? 'ended' : prev));
  };

  const startRecording = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setRecordingSeconds(0);
    cleanupAudio();

    setMicState('requesting');
    if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        setMicState('granted');

        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const audioCtx = new AudioCtx();
          audioContextRef.current = audioCtx;
          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 64;
          analyserRef.current = analyser;
          source.connect(analyser);

          const dataArray = new Uint8Array(analyser.frequencyBinCount);
          const updateAudioLevel = () => {
            if (analyserRef.current && mediaStreamRef.current) {
              analyserRef.current.getByteFrequencyData(dataArray);
              let sum = 0;
              for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
              setAudioLevel(Math.min(100, Math.round((sum / dataArray.length / 128) * 100)));
              animFrameRef.current = requestAnimationFrame(updateAudioLevel);
            }
          };
          updateAudioLevel();
        }
      } catch (err: any) {
        if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
          setMicState('denied');
          setErrorMsg(
            'Microphone permission was denied. Type your expense in the manual text box below or enable microphone access in browser settings.'
          );
          return;
        }
        if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
          setMicState('unavailable');
          setErrorMsg(
            'No microphone device was detected. Use manual text entry below to log your expense.'
          );
          return;
        }
        setMicState('error');
        setErrorMsg(
          `Microphone unavailable (${err?.name || 'Error'}). Use manual text entry below instead.`
        );
        return;
      }
    } else {
      setMicState('unavailable');
      setInfoMsg(
        'Microphone recording is not supported in this browser. Type your expense below to parse or enter it manually.'
      );
      return;
    }

    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setSpeechState('unsupported');
      setInfoMsg(
        'Your microphone is connected, but this browser does not support built-in SpeechRecognition. Type your expense below or use manual form entry.'
      );
      stopRecording();
      return;
    }

    try {
      setSpeechState('starting');
      const recognition = new SpeechRecognition();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = navigator.language || 'en-US';
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        setIsRecording(true);
        setMicState('listening');
        setSpeechState('listening');
      };

      recognition.onresult = (event: any) => {
        let interim = '';
        let finalStr = '';
        for (let i = 0; i < event.results.length; i++) {
          const res = event.results[i];
          if (res.isFinal) finalStr += res[0].transcript;
          else interim += res[0].transcript;
        }
        const current = (finalStr || interim).trim();
        if (current) setTranscript(current);
      };

      recognition.onerror = (event: any) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setSpeechState('not-allowed');
          setInfoMsg(
            'Microphone hardware is connected, but browser speech recognition is unavailable in this session. Type your expense text below instead.'
          );
        } else if (event.error === 'network') {
          setSpeechState('network-error');
          setInfoMsg(
            'Speech recognition service is temporarily unreachable. Type your expense text below instead.'
          );
        } else if (event.error === 'no-speech') {
          setSpeechState('ended');
          setInfoMsg('No speech was detected. Try speaking again or type your expense below.');
        } else {
          setSpeechState('error');
          setInfoMsg(
            `Speech recognition paused (${event.error}). Type your expense text below to continue.`
          );
        }
      };

      recognition.onend = () => {
        setSpeechState('ended');
        stopRecording();
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      setSpeechState('error');
      setInfoMsg('Could not start browser speech recognition. Use manual text entry below.');
      stopRecording();
    }
  };

  const handleProcessTranscript = async (textToParse?: string) => {
    const query = (textToParse !== undefined ? textToParse : transcript).trim();
    if (!query) {
      setErrorMsg('Speak into the microphone, type a phrase, or switch to manual entry.');
      return;
    }

    if (isRecording) stopRecording();

    setIsParsing(true);
    setErrorMsg(null);
    setInfoMsg(null);

    try {
      const res = await api.parseVoice(query);
      const parsedAmt = Number(res.amount) || 0;
      const conf = Number(res.confidence) || 30;
      const lowConf = Boolean(res.isLowConfidence || parsedAmt <= 0 || conf < 70);

      setAmount(parsedAmt);
      setCategory(res.category || 'Other');
      setMerchant(res.merchant === 'Spoken Entry' ? '' : res.merchant || '');
      setType(res.type === 'INCOME' ? 'INCOME' : 'EXPENSE');
      setDate(res.date || new Date().toISOString().split('T')[0]);
      setPaymentMethod(res.paymentMethod || 'Debit Card');
      setNotes(res.notes || `Voice/Text Entry: "${query}"`);
      setConfidence(conf);
      setIsLowConfidence(lowConf);
      setParseWarnings(Array.isArray(res.warnings) ? res.warnings : []);
      setConfirmedReview(false);
      setStep('review');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to parse transcript. Switch to manual form entry below.');
    } finally {
      setIsParsing(false);
    }
  };

  const handleSwitchToManualForm = () => {
    cleanupAudio();
    setErrorMsg(null);
    setInfoMsg(null);
    setAmount(0);
    setMerchant('');
    setCategory('Food');
    setType('EXPENSE');
    setDate(new Date().toISOString().split('T')[0]);
    setNotes(
      transcript.trim() ? `Manual entry from "${transcript.trim()}"` : 'Manual expense entry'
    );
    setConfidence(100);
    setIsLowConfidence(false);
    setParseWarnings([]);
    setConfirmedReview(true);
    setStep('review');
  };

  const handleConfirmTransaction = async () => {
    if (!confirmedReview) {
      setErrorMsg('Confirm that you verified the amount, merchant, and date before saving.');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setErrorMsg('Amount must be greater than zero.');
      return;
    }
    if (!merchant.trim()) {
      setErrorMsg('Enter a merchant or description before saving.');
      return;
    }

    setIsSaving(true);
    setErrorMsg(null);

    try {
      await api.createTransaction({
        accountId: accountId || undefined,
        date,
        description: `${merchant.trim()} (${category})`,
        amount: Number(amount),
        type,
        category,
        paymentMethod,
        merchant: merchant.trim(),
        notes,
        source: 'VOICE_ENTRY',
      });

      pushToast({
        title: `Recorded ${formatCurrency(amount, currency)} for "${merchant.trim()}"`,
        variant: 'success',
      });
      onTransactionCreated();
      handleClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to save transaction.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleClose = () => {
    cleanupAudio();
    setStep('listen');
    setTranscript('');
    setErrorMsg(null);
    setInfoMsg(null);
    setMicState('idle');
    setSpeechState('idle');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Voice and natural-language expense entry"
      data-testid="voice-expense-modal"
    >
      <div className="cl-card relative w-full max-w-xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-6 py-4 border-b border-[var(--cl-border)] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] border border-[var(--cl-primary-border)]">
              <Mic className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[var(--cl-text)]">
                Voice &amp; Text Expense Entry
              </h2>
              <p className="text-xs text-[var(--cl-text-secondary)]">
                Dictate or type naturally; review extracted fields before saving
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close voice expense modal"
            className="p-1.5 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-4">
          {/* Permission & Speech Telemetry Strip */}
          <div
            className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-[11px] grid grid-cols-3 gap-2"
            data-testid="voice-status-strip"
          >
            <div>
              <span className="text-[var(--cl-text-muted)] block">Microphone</span>
              <span
                className={`font-semibold ${
                  micState === 'granted' || micState === 'listening'
                    ? 'text-[var(--cl-primary)]'
                    : micState === 'denied'
                      ? 'text-[var(--cl-expense)]'
                      : 'text-[var(--cl-text)]'
                }`}
                data-testid="mic-state-label"
              >
                {micState === 'granted' || micState === 'listening'
                  ? 'Connected'
                  : micState === 'denied'
                    ? 'Denied'
                    : micState === 'unavailable'
                      ? 'Unavailable'
                      : micState === 'requesting'
                        ? 'Requesting...'
                        : 'Idle'}
              </span>
            </div>
            <div>
              <span className="text-[var(--cl-text-muted)] block">Speech Engine</span>
              <span
                className="font-semibold text-[var(--cl-text)]"
                data-testid="speech-state-label"
              >
                {speechState === 'listening'
                  ? 'Listening'
                  : speechState === 'unsupported'
                    ? 'Manual Fallback'
                    : speechState === 'not-allowed' || speechState === 'network-error'
                      ? 'Text Fallback'
                      : 'Ready'}
              </span>
            </div>
            <div className="text-right">
              <span className="text-[var(--cl-text-muted)] block">Audio Input</span>
              <span className="font-mono font-semibold text-[var(--cl-text)]">
                {audioLevel > 3 ? `${audioLevel}%` : 'Idle'}
              </span>
            </div>
          </div>

          {errorMsg && (
            <div
              className="p-3.5 rounded-xl bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-[var(--cl-expense)] text-xs flex items-start gap-2.5"
              role="alert"
              data-testid="voice-error-alert"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {infoMsg && !errorMsg && (
            <div
              className="p-3.5 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-[var(--cl-text-secondary)] text-xs flex items-start gap-2.5"
              role="status"
              data-testid="voice-info-banner"
            >
              <Info className="w-4 h-4 text-[var(--cl-info)] shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          {step === 'listen' && (
            <div className="space-y-5">
              {/* Mic Control */}
              <div className="flex flex-col items-center justify-center py-5 bg-[var(--cl-surface-2)] rounded-xl border border-[var(--cl-border)] space-y-3">
                <button
                  type="button"
                  onClick={() => (isRecording ? stopRecording() : startRecording())}
                  data-testid="voice-mic-toggle-btn"
                  aria-label={isRecording ? 'Stop recording' : 'Start microphone recording'}
                  className={`w-16 h-16 rounded-full flex items-center justify-center transition-colors ${
                    isRecording
                      ? 'bg-[var(--cl-expense)] text-white'
                      : 'bg-[var(--cl-primary)] text-[#090D12] hover:opacity-90'
                  }`}
                >
                  {isRecording ? <MicOff className="w-7 h-7" /> : <Mic className="w-7 h-7" />}
                </button>
                <div className="text-center">
                  <p className="text-sm font-semibold text-[var(--cl-text)]">
                    {isRecording
                      ? `Listening (${recordingSeconds}s)...`
                      : 'Tap microphone or type below'}
                  </p>
                  <p className="text-xs text-[var(--cl-text-muted)] mt-0.5">
                    Speech output is never saved until you confirm the parsed fields
                  </p>
                </div>
              </div>

              {/* Manual Text Entry Fallback */}
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="voice-transcript-input"
                    className="font-semibold text-[var(--cl-text-secondary)]"
                  >
                    Transcript / Manual Text Entry
                  </label>
                  <button
                    type="button"
                    onClick={handleSwitchToManualForm}
                    className="text-[11px] font-medium text-[var(--cl-primary)] hover:underline flex items-center gap-1"
                    data-testid="voice-manual-form-btn"
                  >
                    <Keyboard className="w-3.5 h-3.5" />
                    Enter Form Manually
                  </button>
                </div>
                <textarea
                  id="voice-transcript-input"
                  rows={2}
                  value={transcript}
                  onChange={(e) => {
                    setTranscript(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder='e.g. "Paid $42.50 at Trader Joes for groceries with debit card"'
                  className="w-full px-3.5 py-2.5 text-sm bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] rounded-xl focus:outline-none focus:border-[var(--cl-primary)]"
                  data-testid="voice-transcript-input"
                />
                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={isParsing}
                    disabled={!transcript.trim()}
                    onClick={() => handleProcessTranscript()}
                    rightIcon={<ArrowRight className="w-3.5 h-3.5" />}
                    data-testid="voice-parse-btn"
                  >
                    Parse Expense
                  </Button>
                </div>
              </div>

              {/* Sample Prompts */}
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)]">
                  Example Phrases (Zero-Mic Test)
                </div>
                <div className="space-y-1.5">
                  {SAMPLE_VOICE_PROMPTS.map((prompt, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        cleanupAudio();
                        setTranscript(prompt);
                        handleProcessTranscript(prompt);
                      }}
                      className="w-full text-left px-3 py-2 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface-2)] hover:border-[var(--cl-primary)] text-xs text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] flex items-center justify-between gap-2 transition-colors"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Volume2 className="w-3.5 h-3.5 text-[var(--cl-primary)] shrink-0" />
                        <span className="truncate">"{prompt}"</span>
                      </span>
                      <ArrowRight className="w-3 h-3 shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {step === 'review' && (
            <div className="space-y-4 text-xs" data-testid="voice-review-step">
              <div className="flex items-center justify-between p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
                <span className="font-semibold text-[var(--cl-text)]">
                  Parsed Expense Verification
                </span>
                <StatusBadge
                  tone={confidence >= 80 ? 'positive' : confidence >= 65 ? 'warning' : 'negative'}
                >
                  {confidence}% Confidence
                </StatusBadge>
              </div>

              {(isLowConfidence || parseWarnings.length > 0) && (
                <div
                  className="p-3.5 rounded-xl bg-[var(--cl-warning-subtle)] border border-[var(--cl-warning-border)] text-[var(--cl-warning)] flex items-start gap-2.5"
                  data-testid="voice-low-confidence-warning"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      Uncertain or noisy input — verify all fields before saving.
                    </div>
                    {parseWarnings.length > 0 && (
                      <ul className="list-disc list-inside text-[11px] space-y-0.5">
                        {parseWarnings.map((w, idx) => (
                          <li key={idx}>{w}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Amount ({currency}) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={amount || ''}
                    onChange={(e) => setAmount(parseFloat(e.target.value) || 0)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono font-bold"
                    data-testid="voice-review-amount"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Type
                  </label>
                  <select
                    value={type}
                    onChange={(e) => setType(e.target.value as TransactionType)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  >
                    <option value="EXPENSE">EXPENSE</option>
                    <option value="INCOME">INCOME</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Merchant / Description *
                  </label>
                  <input
                    type="text"
                    value={merchant}
                    onChange={(e) => setMerchant(e.target.value)}
                    placeholder="Merchant name"
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                    data-testid="voice-review-merchant"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Category
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as TransactionCategory)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  >
                    {CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Account
                  </label>
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  >
                    {activeAccounts.length === 0 && <option value="">Unlinked</option>}
                    {activeAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({formatCurrency(acc.currentBalance, acc.currency)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Payment Method
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  >
                    {PAYMENT_METHODS.map((pm) => (
                      <option key={pm} value={pm}>
                        {pm}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Date
                  </label>
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Notes
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-[var(--cl-text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmedReview}
                  onChange={(e) => setConfirmedReview(e.target.checked)}
                  className="mt-0.5 accent-[var(--cl-primary)]"
                  data-testid="voice-confirm-checkbox"
                />
                <span>
                  I confirm the parsed amount, merchant, category, and account are accurate.
                </span>
              </label>

              <div className="flex items-center justify-between pt-2">
                <Button variant="ghost" size="sm" onClick={() => setStep('listen')}>
                  Back
                </Button>
                <div className="flex items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={handleClose}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={isSaving}
                    disabled={!confirmedReview || amount <= 0 || !merchant.trim()}
                    onClick={handleConfirmTransaction}
                    leftIcon={<ShieldCheck className="w-3.5 h-3.5" />}
                    data-testid="voice-save-tx-btn"
                  >
                    Confirm &amp; Save
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
