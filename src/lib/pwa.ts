export interface PwaState {
  supported: boolean;
  isStandalone: boolean;
  isIos: boolean;
  canPromptInstall: boolean;
  updateAvailable: boolean;
  swRegistered: boolean;
  swScope: string | null;
}

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

const FORBIDDEN_PREFIXES = [
  '/api',
  '/register',
  '/login',
  '/logout',
  '/me',
  '/health',
  '/ready',
  '/live',
  '/exchange-rates',
];

const ALLOWED_STATIC_PREFIXES = ['/assets/', '/icons/'];
const ALLOWED_STATIC_EXACT = new Set(['/manifest.webmanifest', '/favicon.ico']);

/**
 * Pure cache eligibility predicate mirroring `public/sw.js` security invariants.
 * Strictly forbids caching ANY private financial API request, auth endpoint,
 * receipt/KYC/report download, non-GET request, or `no-store`/`private` response.
 */
export function isCacheablePwaRequest(params: {
  method: string;
  url: string;
  origin: string;
  hasAuthHeader?: boolean;
  cacheControl?: string;
}): boolean {
  if (params.method.toUpperCase() !== 'GET') return false;
  if (params.hasAuthHeader) return false;

  const cc = (params.cacheControl || '').toLowerCase();
  if (cc.includes('no-store') || cc.includes('private')) return false;

  let parsed: URL;
  try {
    parsed = new URL(params.url, params.origin);
  } catch {
    return false;
  }

  if (parsed.origin !== params.origin) return false;
  const p = parsed.pathname;
  if (p === '/sw.js') return false;

  for (const forbidden of FORBIDDEN_PREFIXES) {
    if (p === forbidden || p.startsWith(`${forbidden}/`)) {
      return false;
    }
  }

  if (ALLOWED_STATIC_EXACT.has(p)) return true;
  return ALLOWED_STATIC_PREFIXES.some((prefix) => p.startsWith(prefix));
}

type Listener = (state: PwaState) => void;

const listeners = new Set<Listener>();
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let waitingWorker: ServiceWorker | null = null;
let userRequestedUpdateReload = false;
let initialized = false;

let currentState: PwaState = {
  supported: false,
  isStandalone: false,
  isIos: false,
  canPromptInstall: false,
  updateAvailable: false,
  swRegistered: false,
  swScope: null,
};

function emit() {
  const snapshot = { ...currentState };
  for (const fn of listeners) {
    fn(snapshot);
  }
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const mq = window.matchMedia?.('(display-mode: standalone)').matches;
  const navStandalone = Boolean((navigator as { standalone?: boolean }).standalone);
  return Boolean(mq || navStandalone);
}

function detectIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function getPwaState(): PwaState {
  return { ...currentState };
}

export function subscribePwaState(listener: Listener): () => void {
  listeners.add(listener);
  listener(getPwaState());
  return () => {
    listeners.delete(listener);
  };
}

export function initPwa(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  currentState = {
    ...currentState,
    supported: 'serviceWorker' in navigator,
    isStandalone: detectStandalone(),
    isIos: detectIos(),
  };
  emit();

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    currentState = { ...currentState, canPromptInstall: true };
    emit();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    currentState = { ...currentState, canPromptInstall: false, isStandalone: true };
    emit();
  });

  if (!('serviceWorker' in navigator)) return;

  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Only reload when the user explicitly confirmed an update via applyPwaUpdate().
    // Never interrupt first-time visitors when the initial service worker claims the client!
    if (!userRequestedUpdateReload || refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  const register = () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((reg) => {
        currentState = { ...currentState, swRegistered: true, swScope: reg.scope };

        if (reg.waiting) {
          waitingWorker = reg.waiting;
          currentState = { ...currentState, updateAvailable: true };
        }

        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              waitingWorker = installing;
              currentState = { ...currentState, updateAvailable: true };
              emit();
            }
          });
        });

        emit();
      })
      .catch(() => {
        // Non-fatal in restricted or insecure preview contexts
      });
  };

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }
}

export async function triggerPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredInstallPrompt) return 'unavailable';
  await deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice;
  if (choice.outcome === 'accepted') {
    deferredInstallPrompt = null;
    currentState = { ...currentState, canPromptInstall: false };
    emit();
  }
  return choice.outcome;
}

export function applyPwaUpdate(): void {
  userRequestedUpdateReload = true;
  if (waitingWorker) {
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    waitingWorker = null;
    currentState = { ...currentState, updateAvailable: false };
    emit();
  } else if (typeof window !== 'undefined') {
    window.location.reload();
  }
}

export function clearPwaCaches(): void {
  if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
    navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_ALL_CACHES' });
  }
  if (typeof window !== 'undefined' && 'caches' in window) {
    window.caches
      .keys()
      .then((keys) => Promise.all(keys.map((k) => window.caches.delete(k))))
      .catch(() => {});
  }
}
