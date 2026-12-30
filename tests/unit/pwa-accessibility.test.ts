import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { isCacheablePwaRequest } from '../../src/lib/pwa.js';

const ORIGIN = 'https://cipherledger.example.com';

describe('Phase 21 — PWA Privacy Cache Boundaries & Manifest Verification', () => {
  it('strictly refuses to cache ANY private financial API endpoint, document download, auth route, or no-store response', () => {
    const forbiddenPaths = [
      '/api/me',
      '/api/dashboard',
      '/api/accounts',
      '/api/transactions',
      '/api/reports/monthly?month=2026-08',
      '/api/reports/export/csv?type=monthly&ticket=abc',
      '/api/receipts/rec-1/download?ticket=xyz',
      '/api/kyc/documents/doc-1',
      '/api/export/data',
      '/api/notifications',
      '/api/blockchain/status',
      '/register',
      '/login',
      '/logout',
      '/me',
      '/health',
      '/sw.js',
    ];

    for (const p of forbiddenPaths) {
      expect(
        isCacheablePwaRequest({
          method: 'GET',
          url: `${ORIGIN}${p}`,
          origin: ORIGIN,
        })
      ).toBe(false);
    }

    // Non-GET methods, Authorization headers, private/no-store cache controls, and cross-origin URLs are NEVER cached
    expect(
      isCacheablePwaRequest({
        method: 'POST',
        url: `${ORIGIN}/assets/index.js`,
        origin: ORIGIN,
      })
    ).toBe(false);

    expect(
      isCacheablePwaRequest({
        method: 'GET',
        url: `${ORIGIN}/assets/index.js`,
        origin: ORIGIN,
        hasAuthHeader: true,
      })
    ).toBe(false);

    expect(
      isCacheablePwaRequest({
        method: 'GET',
        url: `${ORIGIN}/assets/index.js`,
        origin: ORIGIN,
        cacheControl: 'no-store, private',
      })
    ).toBe(false);

    expect(
      isCacheablePwaRequest({
        method: 'GET',
        url: 'https://evil.example.org/assets/index.js',
        origin: ORIGIN,
      })
    ).toBe(false);
  });

  it('allows caching only public static UI shell assets', () => {
    const allowedPaths = [
      '/manifest.webmanifest',
      '/icons/icon.svg',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
      '/assets/index-abc123.js',
      '/assets/index-abc123.css',
    ];

    for (const p of allowedPaths) {
      expect(
        isCacheablePwaRequest({
          method: 'GET',
          url: `${ORIGIN}${p}`,
          origin: ORIGIN,
          cacheControl: 'public, max-age=31536000, immutable',
        })
      ).toBe(true);
    }
  });

  it('ships a valid Web App Manifest, valid PNG icons, and privacy-hardened service worker source', () => {
    const publicDir = path.resolve(process.cwd(), 'public');
    const manifestPath = path.join(publicDir, 'manifest.webmanifest');
    const swPath = path.join(publicDir, 'sw.js');

    expect(fs.existsSync(manifestPath)).toBe(true);
    expect(fs.existsSync(swPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.name).toContain('CipherLedger');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons.some((i: { sizes: string }) => i.sizes === '192x192')).toBe(true);
    expect(manifest.icons.some((i: { sizes: string }) => i.sizes === '512x512')).toBe(true);
    expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);

    // Confirm real PNG magic header on generated icon files
    for (const pngFile of ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png']) {
      const buf = fs.readFileSync(path.join(publicDir, 'icons', pngFile));
      expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    }

    const swSrc = fs.readFileSync(swPath, 'utf8');
    expect(swSrc).toContain("startsWith('/api/')");
    expect(swSrc).toContain('SKIP_WAITING');
    expect(swSrc).toContain('CLEAR_ALL_CACHES');
  });
});
