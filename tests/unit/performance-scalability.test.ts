import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { detectExplainableAnomalies } from '../../server/services/financialIntelligenceService.js';
import type { Transaction, TransactionCategory } from '../../server/types.js';

describe('Phase 22 — Performance, Lazy Heavy Dependencies & O(N log N) Scalability', () => {
  it('runs explainable LOO anomaly detection over 3,000 transactions in under 150ms while catching genuine spikes', () => {
    const categories: TransactionCategory[] = [
      'Groceries',
      'Food',
      'Utilities',
      'Transport',
      'Shopping',
      'Entertainment',
    ];
    const txs: Transaction[] = [];
    for (let i = 0; i < 2999; i++) {
      const cat = categories[i % categories.length];
      const month = String((i % 12) + 1).padStart(2, '0');
      const day = String((i % 28) + 1).padStart(2, '0');
      txs.push({
        id: `tx-scale-${i}`,
        userId: 'u-scale',
        accountId: 'acc-1',
        date: `2026-${month}-${day}`,
        description: `Normal Expense #${i}`,
        merchant: `Merchant ${i % 25}`,
        category: cat,
        type: 'EXPENSE',
        amount: 45 + (i % 20),
        paymentMethod: 'Debit Card',
        aiConfidence: 0.9,
        blockchainHash: 'a'.repeat(64),
        blockNumber: 1,
        blockchainVerified: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
    }

    // Inject one genuine 15x outlier
    txs.push({
      id: 'tx-scale-outlier',
      userId: 'u-scale',
      accountId: 'acc-1',
      date: '2026-08-15',
      description: 'Unexpected Emergency Appliance Replacement',
      merchant: 'Appliance Superstore',
      category: 'Groceries',
      type: 'EXPENSE',
      amount: 950,
      paymentMethod: 'Debit Card',
      aiConfidence: 0.9,
      blockchainHash: 'b'.repeat(64),
      blockNumber: 2,
      blockchainVerified: true,
      createdAt: '2026-08-15T00:00:00.000Z',
      updatedAt: '2026-08-15T00:00:00.000Z',
    });

    const t0 = performance.now();
    const res = detectExplainableAnomalies({
      userId: 'u-scale',
      currency: 'USD',
      transactions: txs,
      feedback: [],
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(150);
    expect(res.evaluatedExpenseCount).toBe(3000);
    expect(res.anomalies.some((a) => a.transactionId === 'tx-scale-outlier')).toBe(true);
  });

  it('loads heavy OCR, PDF, and Gemini AI SDK dependencies lazily instead of static top-level imports', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

    const pdfSrc = read('src/lib/pdfReportGenerator.ts');
    expect(pdfSrc).not.toMatch(/^import\s+jsPDF\s+from\s+['"]jspdf['"]/m);
    expect(pdfSrc).toContain("import('jspdf')");

    const ocrSrc = read('src/lib/ocr/tesseractService.ts');
    expect(ocrSrc).not.toMatch(/^import\s+\{\s*createWorker\s*\}\s+from\s+['"]tesseract\.js['"]/m);
    expect(ocrSrc).toContain("import('tesseract.js')");

    const aiMlSrc = read('server/ai_ml.ts');
    expect(aiMlSrc).not.toMatch(/^import\s+\{\s*GoogleGenAI\s*\}\s+from\s+['"]@google\/genai['"]/m);
    expect(aiMlSrc).toContain("import('@google/genai')");

    const aiAssistSrc = read('server/services/aiAssistantService.ts');
    expect(aiAssistSrc).not.toMatch(
      /^import\s+\{\s*GoogleGenAI\s*\}\s+from\s+['"]@google\/genai['"]/m
    );
    expect(aiAssistSrc).toContain("import('@google/genai')");
  });
});
