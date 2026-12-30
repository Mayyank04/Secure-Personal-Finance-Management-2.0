import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { User, UserProfile, NotificationItem, Transaction } from '../types';
import { api } from '../lib/api';
import { clearPwaCaches } from '../lib/pwa';

export type NavigationTab =
  | 'landing'
  | 'dashboard'
  | 'accounts'
  | 'transactions'
  | 'calendar'
  | 'bills'
  | 'subscriptions'
  | 'debt'
  | 'receipts'
  | 'import'
  | 'assistant'
  | 'budgets'
  | 'goals'
  | 'insights'
  | 'analytics'
  | 'blockchain'
  | 'security'
  | 'reports'
  | 'kyc'
  | 'settings'
  | 'terms'
  | 'privacy';

export type AuthModalMode = 'login' | 'signup' | 'forgot' | 'reset' | 'verify-email';

interface AuthContextType {
  user: User | null;
  profile: UserProfile | null;
  currency: string;
  activeTab: NavigationTab;
  setActiveTab: (tab: NavigationTab) => void;
  setCurrency: (c: 'INR' | 'USD' | 'EUR' | 'GBP') => void;
  isLoading: boolean;
  isAuthenticated: boolean;
  isDemoMode: boolean;
  setIsDemoMode: (demo: boolean) => void;
  login: (data: {
    email: string;
    password: string;
  }) => Promise<{ mfaRequired?: boolean; mfaTicket?: string } | void>;
  completeMfa: (data: { mfaTicket: string; code: string }) => Promise<void>;
  enterDemoMode: () => Promise<void>;
  register: (data: {
    name: string;
    email: string;
    password: string;
    currency?: string;
  }) => Promise<{
    emailDelivery?: { delivered: boolean; blocked: boolean; provider: string };
    message?: string;
  }>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  resetDemoDataset: () => Promise<void>;
  notifications: NotificationItem[];
  unreadNotifsCount: number;
  loadNotifications: () => Promise<void>;
  markNotifAsRead: (id: string) => void;
  markAllNotifsAsRead: () => void;
  isMfaActive: boolean;
  setIsMfaActive: (active: boolean) => void;
  isMfaEnabled?: boolean;
  setIsMfaEnabled?: (active: boolean) => void;
  isTampered?: boolean;
  setIsTampered?: (tampered: boolean) => void;
  refreshBlockchainStatus?: () => Promise<void>;
  openAuthModal: (mode?: AuthModalMode | 'LOGIN' | 'SIGNUP', token?: string) => void;
  verifyTxModalData: Transaction | null;
  openVerifyModal: (tx: Transaction) => void;
  closeVerifyModal: () => void;
  explainModalData: {
    title: string;
    explanation: string;
    signals: string[];
    action?: string;
  } | null;
  openExplainModal: (data: {
    title: string;
    explanation: string;
    signals: string[];
    action?: string;
  }) => void;
  closeExplainModal: () => void;
  isReceiptModalOpen: boolean;
  setIsReceiptModalOpen: (open: boolean) => void;
  isVoiceModalOpen: boolean;
  setIsVoiceModalOpen: (open: boolean) => void;
  isAddTxModalOpen: boolean;
  setIsAddTxModalOpen: (open: boolean) => void;
  isCommandMenuOpen: boolean;
  setIsCommandMenuOpen: (open: boolean) => void;
  isCurrencyModalOpen: boolean;
  setIsCurrencyModalOpen: (open: boolean) => void;
  isChatOpen: boolean;
  setIsChatOpen: (open: boolean) => void;
  isAuthModalOpen: boolean;
  setIsAuthModalOpen: (open: boolean) => void;
  authModalMode: AuthModalMode;
  setAuthModalMode: (mode: AuthModalMode) => void;
  authActionToken: string | null;
  setAuthActionToken: (token: string | null) => void;
  isOnboardingOpen: boolean;
  setIsOnboardingOpen: (open: boolean) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

function consumeDeepLinkAuthParams(): {
  mode: 'verify-email' | 'reset' | null;
  token: string | null;
} {
  if (typeof window === 'undefined') return { mode: null, token: null };
  try {
    const url = new URL(window.location.href);
    const verifyToken =
      url.searchParams.get('verifyEmailToken') ||
      url.searchParams.get('verify_token') ||
      url.searchParams.get('verifyToken');
    const resetToken =
      url.searchParams.get('resetPasswordToken') ||
      url.searchParams.get('reset_token') ||
      url.searchParams.get('resetToken');

    if (verifyToken) {
      url.searchParams.delete('verifyEmailToken');
      url.searchParams.delete('verify_token');
      url.searchParams.delete('verifyToken');
      window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
      return { mode: 'verify-email', token: verifyToken.trim() };
    }
    if (resetToken) {
      url.searchParams.delete('resetPasswordToken');
      url.searchParams.delete('reset_token');
      url.searchParams.delete('resetToken');
      window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
      return { mode: 'reset', token: resetToken.trim() };
    }
  } catch {
    // ignore invalid URL environments
  }
  return { mode: null, token: null };
}

const INITIAL_DEEP_LINK = consumeDeepLinkAuthParams();

function isOnboardingSkippedInSession(userId: string): boolean {
  try {
    return window.sessionStorage.getItem(`cl_onboarding_skipped_${userId}`) === '1';
  } catch {
    return false;
  }
}

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [currency, setCurrencyState] = useState<string>('INR');
  const [activeTab, setActiveTab] = useState<NavigationTab>('landing');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isDemoMode, setIsDemoMode] = useState<boolean>(false);
  const [isMfaActive, setIsMfaActive] = useState<boolean>(false);
  const [isTampered, setIsTampered] = useState<boolean>(false);

  const [verifyTxModalData, setVerifyTxModalData] = useState<Transaction | null>(null);
  const [explainModalData, setExplainModalData] = useState<{
    title: string;
    explanation: string;
    signals: string[];
    action?: string;
  } | null>(null);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState<boolean>(false);
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState<boolean>(false);
  const [isAddTxModalOpen, setIsAddTxModalOpen] = useState<boolean>(false);
  const [isCommandMenuOpen, setIsCommandMenuOpen] = useState<boolean>(false);
  const [isCurrencyModalOpen, setIsCurrencyModalOpen] = useState<boolean>(false);
  const [isChatOpen, setIsChatOpen] = useState<boolean>(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(
    Boolean(INITIAL_DEEP_LINK.mode && INITIAL_DEEP_LINK.token)
  );
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>(
    INITIAL_DEEP_LINK.mode || 'login'
  );
  const [authActionToken, setAuthActionToken] = useState<string | null>(INITIAL_DEEP_LINK.token);
  const [isOnboardingOpen, setIsOnboardingOpen] = useState<boolean>(false);

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await api.getNotifications();
      if (res?.notifications) {
        setNotifications(res.notifications);
      }
    } catch {
      // ignore non-critical notification load failures
    }
  }, []);

  const loadUserData = useCallback(
    async (hasDeepLinkModal = false) => {
      try {
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.removeItem('fintech_session_token');
          } catch {
            // ignore storage restrictions
          }
        }
        setIsLoading(true);
        const data = await api.getSessionStatus();
        if (data.authenticated && data.user) {
          const demoFlag = data.user.id === 'usr-demo-fintech-01';
          setUser(data.user);
          setProfile(data.profile || null);
          setIsDemoMode(demoFlag);
          setIsMfaActive(Boolean(data.user.mfaEnabled));
          if (data.profile?.preferredCurrency) {
            setCurrencyState(data.profile.preferredCurrency);
          }
          setActiveTab((prev) => (prev === 'landing' ? 'dashboard' : prev));
          if (
            !hasDeepLinkModal &&
            !demoFlag &&
            data.profile &&
            !data.profile.onboardingCompleted &&
            !isOnboardingSkippedInSession(data.user.id)
          ) {
            setIsOnboardingOpen(true);
          }
          await loadNotifications();
        } else {
          setUser(null);
          setProfile(null);
          setIsDemoMode(false);
        }
      } catch (err: unknown) {
        const status = (err as { status?: number })?.status;
        if (status === 401) {
          setUser(null);
          setProfile(null);
          setIsDemoMode(false);
          setActiveTab('landing');
        } else {
          console.warn(
            '[AuthContext] Transient/database error during session load:',
            (err as { message?: string })?.message || err
          );
        }
      } finally {
        setIsLoading(false);
      }
    },
    [loadNotifications]
  );

  useEffect(() => {
    const hasDeepLink = Boolean(INITIAL_DEEP_LINK.mode && INITIAL_DEEP_LINK.token);
    loadUserData(hasDeepLink);

    const handleUnauthorized = () => {
      setUser(null);
      setProfile(null);
      setIsDemoMode(false);
      setNotifications([]);
      setIsOnboardingOpen(false);
      setActiveTab('landing');
    };

    window.addEventListener('fintech_unauthorized', handleUnauthorized);
    return () => window.removeEventListener('fintech_unauthorized', handleUnauthorized);
  }, [loadUserData]);

  const login = async (data: { email: string; password: string }) => {
    const res = await api.login(data);
    if (res.mfaRequired && res.mfaTicket) {
      return { mfaRequired: true, mfaTicket: res.mfaTicket };
    }

    if (res.user) {
      const demoFlag = res.user.id === 'usr-demo-fintech-01';
      setUser(res.user);
      setProfile(res.profile || null);
      setIsDemoMode(demoFlag);
      setIsMfaActive(Boolean(res.user?.mfaEnabled));
      if (res.profile?.preferredCurrency) setCurrencyState(res.profile.preferredCurrency);
      setIsAuthModalOpen(false);
      setActiveTab('dashboard');
      if (
        !demoFlag &&
        res.profile &&
        !res.profile.onboardingCompleted &&
        !isOnboardingSkippedInSession(res.user.id)
      ) {
        setIsOnboardingOpen(true);
      }
      await loadNotifications();
    }
  };

  const completeMfa = async (data: { mfaTicket: string; code: string }) => {
    const res = await api.mfaChallenge(data);
    if (res.user) {
      const demoFlag = res.user.id === 'usr-demo-fintech-01';
      setUser(res.user);
      setProfile(res.profile || null);
      setIsDemoMode(demoFlag);
      setIsMfaActive(Boolean(res.user?.mfaEnabled));
      if (res.profile?.preferredCurrency) setCurrencyState(res.profile.preferredCurrency);
      setIsAuthModalOpen(false);
      setActiveTab('dashboard');
      if (
        !demoFlag &&
        res.profile &&
        !res.profile.onboardingCompleted &&
        !isOnboardingSkippedInSession(res.user.id)
      ) {
        setIsOnboardingOpen(true);
      }
      await loadNotifications();
    }
  };

  const enterDemoMode = async () => {
    const res = await api.demoSession();
    setUser(res.user);
    setProfile(res.profile);
    setIsDemoMode(true);
    setIsMfaActive(Boolean(res.user?.mfaEnabled));
    if (res.profile?.preferredCurrency) setCurrencyState(res.profile.preferredCurrency);
    setIsAuthModalOpen(false);
    setIsOnboardingOpen(false);
    setActiveTab('dashboard');
    await loadNotifications();
  };

  const register = async (data: {
    name: string;
    email: string;
    password: string;
    currency?: string;
  }) => {
    const res = await api.register(data);
    setUser(res.user);
    setProfile(res.profile);
    setIsDemoMode(false);
    if (res.profile?.preferredCurrency) setCurrencyState(res.profile.preferredCurrency);
    try {
      window.sessionStorage.removeItem('cl_signup_draft');
      if (res.user?.id) {
        window.sessionStorage.removeItem(`cl_onboarding_skipped_${res.user.id}`);
      }
    } catch {
      // ignore storage errors
    }
    setIsAuthModalOpen(false);
    setIsOnboardingOpen(true);
    setActiveTab('dashboard');
    await loadNotifications();
    return {
      emailDelivery: (res as { emailDelivery?: { delivered: boolean; blocked: boolean; provider: string } })
        .emailDelivery,
      message: res.message,
    };
  };

  const logout = async () => {
    const currentUserId = user?.id;
    try {
      await api.logout();
    } catch {
      // ignore logout transport error; still clear local state
    }
    clearPwaCaches();
    try {
      if (currentUserId) {
        window.sessionStorage.removeItem(`cl_onboarding_draft_${currentUserId}`);
        window.sessionStorage.removeItem(`cl_onboarding_skipped_${currentUserId}`);
      }
    } catch {
      // ignore
    }
    setUser(null);
    setProfile(null);
    setIsDemoMode(false);
    setNotifications([]);
    setIsAuthModalOpen(false);
    setIsOnboardingOpen(false);
    setIsChatOpen(false);
    setIsReceiptModalOpen(false);
    setIsVoiceModalOpen(false);
    setIsAddTxModalOpen(false);
    setIsCommandMenuOpen(false);
    setActiveTab('landing');
  };

  const refreshProfile = async () => {
    try {
      const data = await api.getMe();
      if (data.user) {
        setUser(data.user);
        setProfile(data.profile);
        setIsMfaActive(Boolean(data.user.mfaEnabled));
        if (data.profile?.preferredCurrency) setCurrencyState(data.profile.preferredCurrency);
      }
    } catch {
      // ignore
    }
  };

  const resetDemoDataset = async () => {
    try {
      await api.resetDemoData();
      await loadUserData(false);
    } catch (e) {
      console.error(e);
    }
  };

  const setCurrency = (c: 'INR' | 'USD' | 'EUR' | 'GBP') => {
    setCurrencyState(c);
    if (profile) {
      setProfile({ ...profile, preferredCurrency: c });
      api.saveOnboarding({ preferredCurrency: c }).catch(() => {});
    }
  };

  const markNotifAsRead = async (id: string) => {
    setNotifications((prev) => (prev || []).map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    try {
      await api.markNotificationRead(id);
    } catch {
      // ignore
    }
  };

  const markAllNotifsAsRead = async () => {
    setNotifications((prev) => (prev || []).map((n) => ({ ...n, isRead: true })));
    try {
      await api.markAllNotificationsRead();
    } catch {
      // ignore
    }
  };

  const unreadNotifsCount = (notifications || []).filter((n) => !n.isRead).length;

  const openAuthModal = useCallback(
    (mode: AuthModalMode | 'LOGIN' | 'SIGNUP' = 'login', token?: string) => {
      const normalized = mode.toLowerCase() as AuthModalMode;
      setAuthModalMode(normalized);
      if (token !== undefined) {
        setAuthActionToken(token);
      } else if (normalized !== 'verify-email' && normalized !== 'reset') {
        setAuthActionToken(null);
      }
      setIsAuthModalOpen(true);
    },
    []
  );

  const refreshBlockchainStatus = async () => {
    try {
      await api.getBlockchainStatus();
    } catch {
      // ignore
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        currency,
        activeTab,
        setActiveTab,
        setCurrency,
        isLoading,
        isAuthenticated: !!user,
        isDemoMode,
        setIsDemoMode,
        login,
        completeMfa,
        enterDemoMode,
        register,
        logout,
        refreshProfile,
        resetDemoDataset,
        notifications: notifications || [],
        unreadNotifsCount,
        loadNotifications,
        markNotifAsRead,
        markAllNotifsAsRead,
        isMfaActive,
        setIsMfaActive,
        isMfaEnabled: isMfaActive,
        setIsMfaEnabled: setIsMfaActive,
        isTampered,
        setIsTampered,
        refreshBlockchainStatus,
        openAuthModal,
        verifyTxModalData,
        openVerifyModal: (tx: Transaction) => setVerifyTxModalData(tx),
        closeVerifyModal: () => setVerifyTxModalData(null),
        explainModalData,
        openExplainModal: (data) => setExplainModalData(data),
        closeExplainModal: () => setExplainModalData(null),
        isReceiptModalOpen,
        setIsReceiptModalOpen,
        isVoiceModalOpen,
        setIsVoiceModalOpen,
        isAddTxModalOpen,
        setIsAddTxModalOpen,
        isCommandMenuOpen,
        setIsCommandMenuOpen,
        isCurrencyModalOpen,
        setIsCurrencyModalOpen,
        isChatOpen,
        setIsChatOpen,
        isAuthModalOpen,
        setIsAuthModalOpen,
        authModalMode,
        setAuthModalMode,
        authActionToken,
        setAuthActionToken,
        isOnboardingOpen,
        setIsOnboardingOpen,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};
