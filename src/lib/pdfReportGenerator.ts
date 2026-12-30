import type jsPDFType from 'jspdf';

/**
 * Formats currency with clean ISO code prefix so Helvetica standard PDF fonts
 * never render tofu/missing glyphs for symbols like ₹.
 */
function formatPdfMoney(amount: number, currency: string): string {
  const code = (currency || 'USD').toUpperCase();
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(Number.isFinite(amount) ? amount : 0);
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: code === 'JPY' ? 0 : 2,
    maximumFractionDigits: code === 'JPY' ? 0 : 2,
  }).format(abs);
  return `${sign}${code} ${formatted}`;
}

/**
 * Draws a crisp vector horizontal bar chart directly inside the PDF canvas.
 */
function drawPdfHorizontalBarChart(
  doc: jsPDFType,
  title: string,
  items: Array<{ label: string; value: number; color: [number, number, number] }>,
  currency: string,
  startY: number
): number {
  if (items.length === 0) return startY;
  const topItems = items.slice(0, 6);
  const maxVal = Math.max(...topItems.map((i) => Math.abs(i.value)), 1);

  let y = startY;
  if (y + topItems.length * 10 + 18 > 272) {
    doc.addPage();
    y = 20;
  }

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.text(title, 14, y);
  y += 5;

  const chartX = 62;
  const maxBarWidth = 96;

  for (const item of topItems) {
    const barW = Math.max(2, (Math.abs(item.value) / maxVal) * maxBarWidth);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    doc.text(item.label.slice(0, 22), 14, y + 4.5);

    // Track
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(chartX, y, maxBarWidth, 6, 1.5, 1.5, 'F');

    // Fill
    doc.setFillColor(item.color[0], item.color[1], item.color[2]);
    doc.roundedRect(chartX, y, barW, 6, 1.5, 1.5, 'F');

    // Value label
    doc.setFont('courier', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(15, 23, 42);
    doc.text(formatPdfMoney(item.value, currency), chartX + maxBarWidth + 4, y + 4.5);
    y += 9;
  }

  return y + 4;
}

function addPageFooters(doc: jsPDFType, generatedAt: string): void {
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.line(14, 283, 196, 283);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`CipherLedger AI 3.0 — Authoritative Financial Statement`, 14, 288);
    doc.text(`Generated ${generatedAt.slice(0, 19).replace('T', ' ')} UTC`, 95, 288);
    doc.setFont('courier', 'bold');
    doc.text(`Page ${p} of ${totalPages}`, 196, 288, { align: 'right' });
  }
}

function drawHeaderBanner(
  doc: jsPDFType,
  title: string,
  subtitle: string,
  periodLabel: string,
  userName: string,
  currency: string
): number {
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, 210, 36, 'F');

  doc.setFillColor(5, 150, 105);
  doc.rect(0, 36, 210, 1.5, 'F');

  doc.setTextColor(248, 250, 252);
  doc.setFontSize(15);
  doc.setFont('helvetica', 'bold');
  doc.text('CIPHERLEDGER AI', 14, 14);

  doc.setFontSize(11);
  doc.setTextColor(56, 217, 169);
  doc.text(title, 14, 22);

  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(148, 163, 184);
  doc.text(
    `${subtitle}  |  Period: ${periodLabel}  |  Account Holder: ${userName}  |  Currency: ${currency}`,
    14,
    30
  );

  return 45;
}

function drawAttestationFooterBlock(doc: jsPDFType, seal: any, startY: number): void {
  let y = startY;
  if (y > 240) {
    doc.addPage();
    y = 20;
  }

  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, y, 182, 32, 2.5, 2.5, 'F');
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, y, 182, 32, 2.5, 2.5, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text('LOCAL CRYPTOGRAPHIC STATEMENT ATTESTATION (SHA-256)', 18, y + 7);

  doc.setFont('courier', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(51, 65, 85);
  doc.text(`SHA-256 Digest: ${seal?.sha256Attestation || 'N/A'}`, 18, y + 14);
  doc.text(
    `Local Audit Chain Height: Block #${seal?.blockHeight ?? 0}  |  Channel: ${seal?.ledgerChannel || 'local-audit-chain'}`,
    18,
    y + 20
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text(
    'Note: Local append-only SHA-256 attestation computed from authoritative ledger records. Not an external bank audit.',
    18,
    y + 27
  );
}

export async function generateProfessionalReportPdf(report: any): Promise<string> {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const generatedAt = new Date().toISOString();
  const currency = (report?.currency || 'USD').toUpperCase();
  const userName = report?.user?.name || 'Account Holder';

  let fileName: string;

  if (report.reportType === 'monthly') {
    fileName = `cipherledger-monthly-statement-${report.month}.pdf`;
    let y = drawHeaderBanner(
      doc,
      'Monthly Financial Statement',
      'Reconciled Income, Outflows & Category Ledger',
      report.month,
      userName,
      currency
    );

    autoTable(doc, {
      startY: y,
      head: [['Summary Metric', `Amount (${currency})`]],
      body: [
        ['Total Income', formatPdfMoney(report.summary.totalIncome, currency)],
        ['Net Expenses (After Refunds)', formatPdfMoney(report.summary.totalExpense, currency)],
        ['Net Savings', formatPdfMoney(report.summary.netSavings, currency)],
        [
          'Measured Savings Rate',
          report.summary.savingsRate !== null ? `${report.summary.savingsRate}%` : 'N/A (no income)',
        ],
        ['Reconciled Transactions', String(report.summary.transactionCount)],
        ['Flagged Anomalies', String(report.summary.anomalyCount)],
      ],
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42], fontSize: 8.5 },
      bodyStyles: { fontSize: 8.5 },
    });
    y = (doc as any).lastAutoTable.finalY + 8;

    y = drawPdfHorizontalBarChart(
      doc,
      'Category Spending Distribution',
      (report.categoryBreakdown || []).map((c: any) => ({
        label: c.category,
        value: c.amount,
        color: [5, 150, 105] as [number, number, number],
      })),
      currency,
      y
    );

    if (report.hasMultipleCurrencies && report.currencyBreakdown?.length > 1) {
      autoTable(doc, {
        startY: y,
        head: [['Multi-Currency Disclosure', 'Income', 'Expenses', 'Net', 'Tx Count']],
        body: report.currencyBreakdown.map((c: any) => [
          c.currency,
          formatPdfMoney(c.income, c.currency),
          formatPdfMoney(c.expense, c.currency),
          formatPdfMoney(c.net, c.currency),
          String(c.transactionCount),
        ]),
        theme: 'striped',
        headStyles: { fillColor: [79, 70, 229], fontSize: 8 },
        bodyStyles: { fontSize: 8 },
      });
      y = (doc as any).lastAutoTable.finalY + 8;
    }

    autoTable(doc, {
      startY: y,
      head: [['Expense Category', 'Amount', 'Share', 'Tx Count']],
      body:
        report.categoryBreakdown?.length > 0
          ? report.categoryBreakdown.map((c: any) => [
              c.category,
              formatPdfMoney(c.amount, currency),
              `${c.percentage}%`,
              String(c.transactionCount),
            ])
          : [['No expenses recorded for this month', formatPdfMoney(0, currency), '0%', '0']],
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], fontSize: 8 },
      bodyStyles: { fontSize: 8 },
    });

    drawAttestationFooterBlock(doc, report.cryptographicSeal, (doc as any).lastAutoTable.finalY + 8);
  } else if (report.reportType === 'annual') {
    fileName = `cipherledger-annual-report-${report.year}.pdf`;
    let y = drawHeaderBanner(
      doc,
      `Annual Financial Report (${report.year})`,
      '12-Month Cash Flow & Savings Velocity',
      report.year,
      userName,
      currency
    );

    autoTable(doc, {
      startY: y,
      head: [['Annual Metric', `Value (${currency})`]],
      body: [
        ['Total Annual Income', formatPdfMoney(report.summary.totalIncome, currency)],
        ['Total Annual Expenses', formatPdfMoney(report.summary.totalExpense, currency)],
        ['Net Annual Savings', formatPdfMoney(report.summary.netSavings, currency)],
        [
          'Measured Savings Rate',
          report.summary.savingsRate !== null ? `${report.summary.savingsRate}%` : 'N/A',
        ],
        ['Active Ledger Months', `${report.summary.activeMonths} / 12`],
        ['Total Transactions', String(report.summary.transactionCount)],
      ],
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42], fontSize: 8.5 },
      bodyStyles: { fontSize: 8.5 },
    });
    y = (doc as any).lastAutoTable.finalY + 8;

    y = drawPdfHorizontalBarChart(
      doc,
      'Top Expense Categories (Year-to-Date)',
      (report.categoryBreakdown || []).map((c: any) => ({
        label: c.category,
        value: c.amount,
        color: [79, 70, 229] as [number, number, number],
      })),
      currency,
      y
    );

    autoTable(doc, {
      startY: y,
      head: [['Month', 'Income', 'Expenses', 'Net Savings', 'Savings Rate', 'Tx']],
      body: (report.monthlySeries || []).map((m: any) => [
        m.month,
        formatPdfMoney(m.income, currency),
        formatPdfMoney(m.expense, currency),
        formatPdfMoney(m.netSavings, currency),
        m.savingsRate !== null ? `${m.savingsRate}%` : '—',
        String(m.transactionCount),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], fontSize: 8 },
      bodyStyles: { fontSize: 7.5 },
    });

    drawAttestationFooterBlock(doc, report.cryptographicSeal, (doc as any).lastAutoTable.finalY + 8);
  } else if (report.reportType === 'spending') {
    fileName = `cipherledger-spending-summary-${report.filters.startDate}-to-${report.filters.endDate}.pdf`;
    let y = drawHeaderBanner(
      doc,
      'Spending Summary Report',
      'Filtered Category, Merchant & Payment Method Breakdown',
      `${report.filters.startDate} to ${report.filters.endDate}`,
      userName,
      currency
    );

    autoTable(doc, {
      startY: y,
      head: [['Spending Metric', `Value (${currency})`]],
      body: [
        ['Gross Outflows', formatPdfMoney(report.summary.totalOutflow, currency)],
        ['Refund Credits', formatPdfMoney(report.summary.totalRefunds, currency)],
        ['Net Spending', formatPdfMoney(report.summary.netSpending, currency)],
        ['Average Expense', formatPdfMoney(report.summary.averageTransaction, currency)],
        ['Fixed Commitments', formatPdfMoney(report.summary.fixedAmount, currency)],
        ['Discretionary Outflow', formatPdfMoney(report.summary.discretionaryAmount, currency)],
      ],
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42], fontSize: 8.5 },
      bodyStyles: { fontSize: 8.5 },
    });
    y = (doc as any).lastAutoTable.finalY + 8;

    y = drawPdfHorizontalBarChart(
      doc,
      'Top Merchants by Spend',
      (report.topMerchants || []).map((m: any) => ({
        label: m.merchant,
        value: m.amount,
        color: [225, 29, 72] as [number, number, number],
      })),
      currency,
      y
    );

    autoTable(doc, {
      startY: y,
      head: [['Merchant', 'Total Spend', 'Share', 'Transactions']],
      body:
        report.topMerchants?.length > 0
          ? report.topMerchants.map((m: any) => [
              m.merchant,
              formatPdfMoney(m.amount, currency),
              `${m.sharePct}%`,
              String(m.count),
            ])
          : [['No spending recorded in selected date range', formatPdfMoney(0, currency), '0%', '0']],
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], fontSize: 8 },
      bodyStyles: { fontSize: 8 },
    });

    drawAttestationFooterBlock(doc, report.cryptographicSeal, (doc as any).lastAutoTable.finalY + 8);
  } else if (report.reportType === 'net-worth') {
    fileName = `cipherledger-net-worth-${report.asOfDate}.pdf`;
    let y = drawHeaderBanner(
      doc,
      'Net Worth Balance Sheet',
      'Reconciled Assets, Account Liabilities & Active Loan Obligations',
      `As of ${report.asOfDate}`,
      userName,
      currency
    );

    autoTable(doc, {
      startY: y,
      head: [['Balance Sheet Line', `Amount (${currency})`]],
      body: [
        ['Total Assets', formatPdfMoney(report.summary.totalAssets, currency)],
        ['Liquid Assets (Bank / Cash / Wallet)', formatPdfMoney(report.summary.liquidAssets, currency)],
        ['Investment Assets', formatPdfMoney(report.summary.investmentAssets, currency)],
        ['Account Liabilities (Credit Cards)', formatPdfMoney(report.summary.totalAccountLiabilities, currency)],
        ['Loan Liabilities (Active Principal)', formatPdfMoney(report.summary.totalLoanLiabilities, currency)],
        ['Net Worth (Assets - Liabilities)', formatPdfMoney(report.summary.netWorth, currency)],
      ],
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42], fontSize: 8.5 },
      bodyStyles: { fontSize: 8.5 },
    });
    y = (doc as any).lastAutoTable.finalY + 8;

    y = drawPdfHorizontalBarChart(
      doc,
      'Assets vs. Liabilities Overview',
      [
        { label: 'Total Assets', value: report.summary.totalAssets, color: [5, 150, 105] },
        { label: 'Total Liabilities', value: report.summary.totalLiabilities, color: [225, 29, 72] },
        { label: 'Net Worth', value: Math.max(0, report.summary.netWorth), color: [79, 70, 229] },
      ],
      currency,
      y
    );

    autoTable(doc, {
      startY: y,
      head: [['Account', 'Institution', 'Type', 'Currency', 'Current Balance']],
      body:
        report.accounts?.length > 0
          ? report.accounts.map((a: any) => [
              a.name,
              a.institution,
              a.accountType,
              a.currency,
              formatPdfMoney(a.currentBalance, a.currency),
            ])
          : [['No active accounts', '—', '—', currency, formatPdfMoney(0, currency)]],
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], fontSize: 8 },
      bodyStyles: { fontSize: 8 },
    });

    drawAttestationFooterBlock(doc, report.cryptographicSeal, (doc as any).lastAutoTable.finalY + 8);
  } else {
    fileName = `cipherledger-budget-report-${report.month}.pdf`;
    let y = drawHeaderBanner(
      doc,
      `Budget Adherence Report (${report.month})`,
      'Effective Cap, Rollover Carry-In & Category Variance',
      report.month,
      userName,
      currency
    );

    autoTable(doc, {
      startY: y,
      head: [['Budget Line', `Amount (${currency})`]],
      body: [
        ['Configured Monthly Cap', formatPdfMoney(report.summary.configuredBudget, currency)],
        ['Rollover Carry-In', formatPdfMoney(report.summary.rolloverCarryIn, currency)],
        ['Effective Monthly Budget', formatPdfMoney(report.summary.effectiveBudget, currency)],
        ['Recorded Spend', formatPdfMoney(report.summary.spentAmount, currency)],
        ['Remaining Headroom', formatPdfMoney(report.summary.remainingAmount, currency)],
        ['Overspend', formatPdfMoney(report.summary.overspendAmount, currency)],
        ['Utilization', `${report.summary.utilizationPct}% (${report.summary.status})`],
      ],
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42], fontSize: 8.5 },
      bodyStyles: { fontSize: 8.5 },
    });
    y = (doc as any).lastAutoTable.finalY + 8;

    autoTable(doc, {
      startY: y,
      head: [['Category', 'Allocated', 'Spent', 'Remaining', 'Utilization', 'Status']],
      body:
        report.categories?.length > 0
          ? report.categories.map((c: any) => [
              c.category,
              formatPdfMoney(c.allocated, currency),
              formatPdfMoney(c.spent, currency),
              formatPdfMoney(c.remaining, currency),
              `${c.utilizationPct}%`,
              c.status,
            ])
          : [['No budget categories configured for this month', '—', '—', '—', '0%', 'NO_BUDGET']],
      theme: 'striped',
      headStyles: { fillColor: [30, 41, 59], fontSize: 8 },
      bodyStyles: { fontSize: 8 },
    });

    drawAttestationFooterBlock(doc, report.cryptographicSeal, (doc as any).lastAutoTable.finalY + 8);
  }

  addPageFooters(doc, generatedAt);
  doc.save(fileName);
  return fileName;
}
