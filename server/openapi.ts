import { Router, Request, Response } from 'express';

export const openapiRouter = Router();

export const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'CipherLedger AI — Secure Personal Finance Management API',
    version: '3.0.0-phase23',
    description: `
**Secure Personal Finance Management System**

Production-hardened, PostgreSQL-backed REST API featuring Argon2id password hashing,
HttpOnly SameSite=Lax session cookies with double-submit CSRF protection, RFC 6238 TOTP MFA
with AES-256-GCM encrypted secrets and replay protection, AES-256-GCM encrypted KYC fields and private
file vault with short-lived expiring download tokens, server-side AI PII redaction, purpose-specific
consent enforcement, configurable retention cleanup, PostgreSQL Row-Level Security (RLS),
exact NUMERIC(18,2) monetary storage, idempotent financial writes, and tenant-scoped SHA-256 ledger verification.

### Authentication
- **Browser Clients (Recommended):** Authenticate via \`HttpOnly\` cookie \`cl_session\` (set by \`/api/auth/login\` and \`/api/auth/register\`) paired with \`X-CSRF-Token\` matching the \`cl_csrf\` cookie on all mutating requests (\`POST\`, \`PUT\`, \`PATCH\`, \`DELETE\`).
- **Programmatic API Clients:** Pass \`Authorization: Bearer <session_token>\`.
`,
    contact: {
      name: 'CipherLedger AI Engineering Team',
      url: 'https://github.com/Mayyank04/Secure-Personal-Finance-Management-2.0',
    },
    license: {
      name: 'MIT',
      url: 'https://opensource.org/licenses/MIT',
    },
  },
  servers: [
    {
      url: '/',
      description: 'Current Environment (Local / Vercel Serverless)',
    },
  ],
  components: {
    securitySchemes: {
      CookieAuth: {
        type: 'apiKey',
        in: 'cookie',
        name: 'cl_session',
        description: 'HttpOnly, SameSite=Lax (Secure in production/HTTPS) opaque session cookie.',
      },
      CsrfTokenHeader: {
        type: 'apiKey',
        in: 'header',
        name: 'X-CSRF-Token',
        description: 'Double-submit CSRF token matching the cl_csrf cookie for cookie-authenticated mutations.',
      },
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'Opaque Session Token (SHA-256 hashed at rest)',
      },
      SessionTokenHeader: {
        type: 'apiKey',
        in: 'header',
        name: 'x-session-token',
      },
    },
    schemas: {
      StandardError: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string', example: 'Invalid or missing request fields.' },
              details: { type: 'object' },
            },
            required: ['code', 'message'],
          },
          message: { type: 'string', example: 'Invalid or missing request fields.' },
        },
        required: ['success', 'error', 'message'],
      },
      Transaction: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'tx-a1b2c3d4' },
          userId: { type: 'string', example: 'usr-e5f6g7h8' },
          accountId: { type: 'string', example: 'acc-123456' },
          accountName: { type: 'string', example: 'Primary Checking' },
          amount: { type: 'number', example: 4500.50 },
          type: { type: 'string', enum: ['INCOME', 'EXPENSE'], example: 'EXPENSE' },
          category: { type: 'string', example: 'Groceries' },
          date: { type: 'string', format: 'date', example: '2026-10-28' },
          description: { type: 'string', example: 'Whole Foods Market' },
          merchant: { type: 'string', example: 'Whole Foods' },
          paymentMethod: { type: 'string', example: 'Credit Card' },
          blockchainHash: { type: 'string', example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
          blockNumber: { type: 'integer', example: 42 },
          blockchainVerified: { type: 'boolean', example: true },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
        required: ['id', 'userId', 'amount', 'type', 'category', 'date', 'description'],
      },
      Account: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'acc-123456' },
          userId: { type: 'string', example: 'usr-e5f6g7h8' },
          name: { type: 'string', example: 'HDFC Salary Account' },
          institution: { type: 'string', example: 'HDFC Bank' },
          accountType: { type: 'string', enum: ['BANK', 'CREDIT_CARD', 'INVESTMENT', 'WALLET', 'LOAN'], example: 'BANK' },
          maskedIdentifier: { type: 'string', example: '•••• 4821' },
          currency: { type: 'string', example: 'INR' },
          openingBalance: { type: 'number', example: 50000 },
          currentBalance: { type: 'number', example: 64250.75 },
          availableBalance: { type: 'number', example: 64250.75 },
          creditLimit: { type: 'number', example: 100000 },
          status: { type: 'string', enum: ['ACTIVE', 'INACTIVE', 'CLOSED'], example: 'ACTIVE' },
        },
        required: ['id', 'userId', 'name', 'institution', 'accountType', 'currentBalance'],
      },
      Budget: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'bgt-123456' },
          userId: { type: 'string', example: 'usr-e5f6g7h8' },
          month: { type: 'string', example: '2026-10' },
          totalBudget: { type: 'number', example: 85000 },
          spentAmount: { type: 'number', example: 42000 },
          remainingAmount: { type: 'number', example: 43000 },
          progressPercent: { type: 'number', example: 49 },
          rolloverEnabled: { type: 'boolean', example: true },
          categoryBudgets: { type: 'object', example: { Rent: 25000, Food: 15000, Utilities: 8000 } },
        },
        required: ['id', 'userId', 'month', 'totalBudget'],
      },
      SavingsGoal: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'goal-123456' },
          userId: { type: 'string', example: 'usr-e5f6g7h8' },
          title: { type: 'string', example: 'Emergency Reserve Fund' },
          targetAmount: { type: 'number', example: 300000 },
          currentAmount: { type: 'number', example: 120000 },
          remainingAmount: { type: 'number', example: 180000 },
          progressPercent: { type: 'number', example: 40 },
          monthlyContribution: { type: 'number', example: 15000 },
          priority: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH'], example: 'HIGH' },
          targetDate: { type: 'string', format: 'date', example: '2027-06-30' },
        },
        required: ['id', 'userId', 'title', 'targetAmount'],
      },
      Bill: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'bill-123456' },
          userId: { type: 'string', example: 'usr-e5f6g7h8' },
          name: { type: 'string', example: 'Airtel Broadband Fiber' },
          merchant: { type: 'string', example: 'Airtel' },
          amount: { type: 'number', example: 1199 },
          category: { type: 'string', example: 'Utilities' },
          dueDate: { type: 'string', format: 'date', example: '2026-11-05' },
          frequency: { type: 'string', enum: ['WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUAL'], example: 'MONTHLY' },
          status: { type: 'string', enum: ['UPCOMING', 'DUE_SOON', 'OVERDUE', 'PAID', 'CANCELLED'], example: 'UPCOMING' },
          autoPaid: { type: 'boolean', example: false },
        },
        required: ['id', 'userId', 'name', 'amount', 'dueDate'],
      },
      Subscription: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'sub-123456' },
          userId: { type: 'string', example: 'usr-e5f6g7h8' },
          name: { type: 'string', example: 'GitHub Copilot Enterprise' },
          merchant: { type: 'string', example: 'GitHub' },
          amount: { type: 'number', example: 1600 },
          frequency: { type: 'string', enum: ['WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUAL'], example: 'MONTHLY' },
          monthlyCost: { type: 'number', example: 1600 },
          annualCost: { type: 'number', example: 19200 },
          status: { type: 'string', enum: ['ACTIVE', 'PAUSED', 'CANCELLED'], example: 'ACTIVE' },
          priceChangeDetected: { type: 'boolean', example: false },
        },
        required: ['id', 'userId', 'name', 'amount'],
      },
      Loan: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'loan-123456' },
          userId: { type: 'string', example: 'usr-e5f6g7h8' },
          loanName: { type: 'string', example: 'SBI Home Loan' },
          lender: { type: 'string', example: 'State Bank of India' },
          principal: { type: 'number', example: 4500000 },
          outstandingBalance: { type: 'number', example: 3850000 },
          interestRate: { type: 'number', example: 8.5 },
          emi: { type: 'number', example: 39050 },
          dueDate: { type: 'string', example: '10th of every month' },
          status: { type: 'string', enum: ['ACTIVE', 'PAID_OFF', 'CLOSED', 'DEFAULTED'], example: 'ACTIVE' },
        },
        required: ['id', 'userId', 'loanName', 'lender', 'principal', 'outstandingBalance'],
      },
      KycRecord: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'kyc-123456' },
          userId: { type: 'string', example: 'usr-e5f6g7h8' },
          fullName: { type: 'string', example: 'Mayank Gautam' },
          documentType: { type: 'string', enum: ['PASSPORT', 'DRIVING_LICENSE', 'NATIONAL_ID', 'VOTER_ID'], example: 'PASSPORT' },
          maskedDocumentNumber: { type: 'string', example: '•••• •••• 9182' },
          country: { type: 'string', example: 'India' },
          status: { type: 'string', enum: ['NOT_STARTED', 'UNDER_REVIEW', 'VERIFIED', 'REJECTED'], example: 'UNDER_REVIEW' },
          reviewerNotes: { type: 'string' },
          submittedAt: { type: 'string', format: 'date-time' },
          verifiedAt: { type: 'string', format: 'date-time' },
        },
        required: ['id', 'userId', 'fullName', 'documentType', 'status'],
      },
    },
  },
  paths: {
    '/api/live': {
      get: {
        summary: 'Process Liveness Probe',
        tags: ['Diagnostics'],
        responses: {
          200: { description: 'API process is live' },
        },
      },
    },
    '/api/health': {
      get: {
        summary: 'Application Health & Database/Email Delivery Status',
        tags: ['Diagnostics'],
        responses: {
          200: { description: 'Application operational' },
          503: { description: 'Database unreachable or misconfigured' },
        },
      },
    },
    '/api/ready': {
      get: {
        summary: 'Database Readiness & Migration Probe',
        tags: ['Diagnostics'],
        responses: {
          200: { description: 'Database connected and fully migrated' },
          503: { description: 'Database unreachable or uninitialized' },
        },
      },
    },
    '/api/exchange-rates': {
      get: {
        summary: 'Retrieve Verified Exchange Rates with Provider Timestamps & Staleness Metadata',
        tags: ['Currency'],
        parameters: [
          { name: 'base', in: 'query', schema: { type: 'string', pattern: '^[A-Z]{3}$', default: 'USD' } },
          { name: 'forceRefresh', in: 'query', schema: { type: 'boolean', default: false } },
        ],
        responses: {
          200: { description: 'Exchange rates returned with provider, fetchedAt, expiresAt, and isStale indicator' },
          400: { description: 'Unsupported or invalid ISO-4217 currency code' },
          503: { description: 'Live FX providers unavailable and no verified cached rates stored' },
        },
      },
    },
    '/api/currency/convert': {
      post: {
        summary: 'Convert Monetary Amount Between Supported ISO-4217 Currencies',
        tags: ['Currency'],
        responses: {
          200: { description: 'Converted monetary amount returned with currency-aware rounding and provenance' },
          400: { description: 'Invalid amount or unsupported currency code' },
          503: { description: 'FX providers unavailable and no verified cached rates stored' },
        },
      },
    },
    '/api/calendar/events': {
      get: {
        summary: 'Retrieve Authoritative Monthly Financial Calendar, Reminders & Recorded Inflows',
        tags: ['Calendar'],
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        parameters: [
          { name: 'month', in: 'query', schema: { type: 'string', pattern: '^\\d{4}-\\d{2}$' } },
          { name: 'tz', in: 'query', schema: { type: 'string', default: 'UTC' } },
        ],
        responses: {
          200: { description: 'Authoritative financial schedule for the requested month and IANA timezone' },
          400: { description: 'Invalid month or IANA timezone parameter' },
          401: { description: 'Authentication required' },
        },
      },
    },
    '/api/calendar/export-ics': {
      get: {
        summary: 'Export RFC 5545 iCalendar (.ics) with All-Day Financial Events & VALARM Reminders',
        tags: ['Calendar'],
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        parameters: [
          { name: 'month', in: 'query', schema: { type: 'string', pattern: '^\\d{4}-\\d{2}$' } },
          { name: 'tz', in: 'query', schema: { type: 'string', default: 'UTC' } },
        ],
        responses: {
          200: { description: 'Valid RFC 5545 text/calendar stream with DTSTART/DTEND VALUE=DATE and VALARM' },
          400: { description: 'Invalid month or IANA timezone parameter' },
          401: { description: 'Authentication required' },
        },
      },
    },
    '/api/auth/csrf': {
      get: {
        summary: 'Issue or Retrieve Double-Submit CSRF Token Cookie',
        tags: ['Authentication'],
        responses: {
          200: { description: 'CSRF token returned and cl_csrf cookie set' },
        },
      },
    },
    '/api/auth/session': {
      get: {
        summary: 'Non-Throwing Cookie Session Status Probe',
        tags: ['Authentication'],
        responses: {
          200: { description: 'Returns authenticated boolean, CSRF token, and user/profile if signed in' },
        },
      },
    },
    '/api/auth/register': {
      post: {
        summary: 'Register New User Account (Argon2id + HttpOnly Cookie)',
        tags: ['Authentication'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string', example: 'Sarah Connor' },
                  email: { type: 'string', format: 'email', example: 'sarah@example.com' },
                  password: { type: 'string', format: 'password', example: 'ComplexPass#2026' },
                  currency: { type: 'string', example: 'INR' },
                },
                required: ['name', 'email', 'password'],
              },
            },
          },
        },
        responses: {
          201: { description: 'User registered, HttpOnly session cookie issued, verification email dispatched (never returns raw verification tokens)' },
          400: { description: 'Validation failed or weak password' },
          409: { description: 'Email address already exists' },
          429: { description: 'Rate limit exceeded' },
        },
      },
    },
    '/api/auth/login': {
      post: {
        summary: 'Authenticate User Credentials',
        tags: ['Authentication'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  email: { type: 'string', format: 'email', example: 'sarah@example.com' },
                  password: { type: 'string', format: 'password', example: 'ComplexPass#2026' },
                },
                required: ['email', 'password'],
              },
            },
          },
        },
        responses: {
          200: { description: 'Authenticated successfully or MFA challenge ticket issued' },
          401: { description: 'Invalid email or password' },
          429: { description: 'Distributed rate limit exceeded' },
        },
      },
    },
    '/api/auth/mfa/challenge': {
      post: {
        summary: 'Complete Login MFA Challenge (RFC 6238 TOTP or Single-Use Recovery Code)',
        tags: ['Authentication'],
        responses: {
          200: { description: 'MFA verified, session rotated, HttpOnly cookie issued' },
          401: { description: 'Invalid ticket, TOTP replay detected, or invalid code' },
          429: { description: 'MFA challenge rate limit exceeded' },
        },
      },
    },
    '/api/auth/logout': {
      post: {
        summary: 'Revoke Active Session & Clear Auth Cookies',
        tags: ['Authentication'],
        responses: {
          200: { description: 'Session revoked in database and cookies cleared' },
        },
      },
    },
    '/api/auth/forgot-password': {
      post: {
        summary: 'Request Generic Non-Enumerating Password Reset Email',
        tags: ['Authentication'],
        responses: {
          200: { description: 'Generic confirmation returned (never returns reset tokens)' },
          400: { description: 'Invalid email format' },
          429: { description: 'Rate limit exceeded' },
        },
      },
    },
    '/api/auth/reset-password': {
      post: {
        summary: 'Complete Atomic Single-Use Password Reset (Revokes All Existing Sessions)',
        tags: ['Authentication'],
        responses: {
          200: { description: 'Password reset with Argon2id and all sessions revoked' },
          400: { description: 'Invalid/expired/used token or weak password' },
        },
      },
    },
    '/api/auth/verify-email': {
      post: {
        summary: 'Verify Email Address via Atomic Single-Use Token',
        tags: ['Authentication'],
        responses: {
          200: { description: 'Email verified' },
          400: { description: 'Invalid, expired, or already used token' },
        },
      },
    },
    '/api/auth/resend-verification': {
      post: {
        summary: 'Dispatch Fresh Email Verification Link',
        tags: ['Authentication'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: {
          200: { description: 'Verification email dispatched (never returns raw token)' },
          401: { description: 'Unauthorized' },
          429: { description: 'Rate limit exceeded' },
        },
      },
    },
    '/api/auth/password/change': {
      post: {
        summary: 'Change Password with Reauthentication (Rotates Session & Revokes Other Devices)',
        tags: ['Authentication'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: {
          200: { description: 'Password updated, current session rotated, other sessions revoked' },
          401: { description: 'Reauthentication (password or MFA) failed' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        summary: 'Get Authenticated User Profile & Identity',
        tags: ['Authentication'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: {
          200: { description: 'Authenticated user and profile returned' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/profile/onboarding': {
      patch: {
        summary: 'Update Authenticated User Onboarding Preferences',
        tags: ['Profile & Privacy'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: {
          200: { description: 'Onboarding preferences saved' },
          400: { description: 'Validation failed or unrecognized keys rejected' },
        },
      },
    },
    '/api/dashboard': {
      get: {
        summary: 'Retrieve Authenticated User Financial Dashboard Overview',
        tags: ['Dashboard & Analytics'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Dashboard financial summary' }, 401: { description: 'Unauthorized' } },
      },
    },
    '/api/transactions/categorize-preview': {
      post: {
        summary: 'Preview AI Category Prediction for a Transaction Description',
        tags: ['AI Intelligence'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Category prediction returned' }, 401: { description: 'Unauthorized' } },
      },
    },
    '/api/transactions': {
      get: {
        summary: 'List User Transactions with Filters & Pagination',
        tags: ['Transactions'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [
          { name: 'search', in: 'query', schema: { type: 'string' }, description: 'Search term' },
          { name: 'category', in: 'query', schema: { type: 'string' }, description: 'Filter by category' },
          { name: 'type', in: 'query', schema: { type: 'string', enum: ['INCOME', 'EXPENSE'] } },
          { name: 'accountId', in: 'query', schema: { type: 'string' } },
          { name: 'startDate', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'endDate', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 15 } },
        ],
        responses: {
          200: { description: 'Paginated transactions list' },
          401: { description: 'Unauthorized' },
        },
      },
      post: {
        summary: 'Create Transaction with Atomic Balance Cascade & Blockchain Anchor',
        tags: ['Transactions'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  description: { type: 'string', example: 'Supermarket Grocery Run' },
                  amount: { type: 'number', example: 3250 },
                  type: { type: 'string', enum: ['INCOME', 'EXPENSE'], default: 'EXPENSE' },
                  category: { type: 'string', example: 'Groceries' },
                  paymentMethod: { type: 'string', example: 'Credit Card' },
                  merchant: { type: 'string', example: 'Nature Basket' },
                  date: { type: 'string', format: 'date', example: '2026-10-28' },
                  accountId: { type: 'string' },
                },
                required: ['description', 'amount'],
              },
            },
          },
        },
        responses: {
          201: { description: 'Transaction created and anchored' },
          400: { description: 'Validation error' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/transactions/{id}': {
      get: {
        summary: 'Get Transaction by ID',
        tags: ['Transactions'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Transaction details' },
          404: { description: 'Transaction not found or inaccessible' },
        },
      },
      patch: {
        summary: 'Update Transaction with Balance Reversion & Ledger Re-anchor',
        tags: ['Transactions'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Transaction updated' },
          404: { description: 'Not found' },
        },
      },
      delete: {
        summary: 'Delete Transaction with Atomic Balance Reversion',
        tags: ['Transactions'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Transaction removed and balance reverted' },
          404: { description: 'Not found' },
        },
      },
    },
    '/api/accounts': {
      get: {
        summary: 'List Financial Accounts with Total Assets & Liabilities',
        tags: ['Accounts'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 200: { description: 'Accounts summary' } },
      },
      post: {
        summary: 'Create Financial Account',
        tags: ['Accounts'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 201: { description: 'Account created' } },
      },
    },
    '/api/accounts/{id}': {
      get: {
        summary: 'Get Account Details',
        tags: ['Accounts'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Account details' } },
      },
      patch: {
        summary: 'Update Account Information',
        tags: ['Accounts'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Account updated' } },
      },
      delete: {
        summary: 'Delete Account with Dependent Record Safeguards',
        tags: ['Accounts'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'force', in: 'query', schema: { type: 'boolean', default: false } },
        ],
        responses: {
          200: { description: 'Account deleted' },
          409: { description: 'Account has dependent records (pass ?force=true to override)' },
        },
      },
    },
    '/api/budgets': {
      get: {
        summary: 'List Budgets with Dynamic Derived Spending Progress',
        tags: ['Budgets'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 200: { description: 'Budgets with progress metrics' } },
      },
      post: {
        summary: 'Configure New Monthly Budget',
        tags: ['Budgets'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 201: { description: 'Budget configured' } },
      },
    },
    '/api/budgets/{id}': {
      get: {
        summary: 'Get Budget Details with Progress',
        tags: ['Budgets'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Budget details' } },
      },
      patch: {
        summary: 'Update Budget Targets',
        tags: ['Budgets'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Budget updated' } },
      },
      delete: {
        summary: 'Delete Budget',
        tags: ['Budgets'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Budget removed' } },
      },
    },
    '/api/goals': {
      get: {
        summary: 'List Savings Goals with Progress Tracking',
        tags: ['Savings Goals'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 200: { description: 'Goals with progress metrics' } },
      },
      post: {
        summary: 'Create New Savings Goal',
        tags: ['Savings Goals'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 201: { description: 'Savings goal created' } },
      },
    },
    '/api/goals/{id}': {
      get: {
        summary: 'Get Savings Goal Details',
        tags: ['Savings Goals'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Goal details' } },
      },
      patch: {
        summary: 'Update Savings Goal',
        tags: ['Savings Goals'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Goal updated' } },
      },
      delete: {
        summary: 'Delete Savings Goal',
        tags: ['Savings Goals'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Goal deleted' } },
      },
    },
    '/api/goals/{id}/contribute': {
      post: {
        summary: 'Contribute Funds to Savings Goal',
        tags: ['Savings Goals'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Contribution recorded' } },
      },
    },
    '/api/bills': {
      get: {
        summary: 'List Upcoming and Paid Bills',
        tags: ['Bills'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 200: { description: 'Bills list' } },
      },
      post: {
        summary: 'Schedule New Bill',
        tags: ['Bills'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 201: { description: 'Bill created' } },
      },
    },
    '/api/bills/{id}': {
      get: {
        summary: 'Get Bill Details',
        tags: ['Bills'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Bill details' } },
      },
      patch: {
        summary: 'Update Bill Details',
        tags: ['Bills'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Bill updated' } },
      },
      delete: {
        summary: 'Delete Scheduled Bill',
        tags: ['Bills'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Bill deleted' } },
      },
    },
    '/api/bills/{id}/pay': {
      post: {
        summary: 'Settle Bill & Cascade Transaction',
        tags: ['Bills'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Bill marked paid and ledger transaction created' } },
      },
    },
    '/api/subscriptions': {
      get: {
        summary: 'List Subscriptions with Monthly/Annual Burn Rates',
        tags: ['Subscriptions'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 200: { description: 'Subscriptions list' } },
      },
      post: {
        summary: 'Register Recurring Subscription',
        tags: ['Subscriptions'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 201: { description: 'Subscription created' } },
      },
    },
    '/api/subscriptions/{id}': {
      get: {
        summary: 'Get Subscription Details',
        tags: ['Subscriptions'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Subscription details' } },
      },
      patch: {
        summary: 'Update Subscription',
        tags: ['Subscriptions'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Subscription updated' } },
      },
      delete: {
        summary: 'Remove Subscription',
        tags: ['Subscriptions'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Subscription deleted' } },
      },
    },
    '/api/loans': {
      get: {
        summary: 'List Loan Portfolio with Debt Analytics',
        tags: ['Loans & Debt'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 200: { description: 'Loans portfolio and DTI metrics' } },
      },
      post: {
        summary: 'Register Loan Record',
        tags: ['Loans & Debt'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 201: { description: 'Loan registered' } },
      },
    },
    '/api/loans/{id}': {
      get: {
        summary: 'Get Loan Details & Amortization Data',
        tags: ['Loans & Debt'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Loan details' } },
      },
      patch: {
        summary: 'Update Loan Record',
        tags: ['Loans & Debt'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Loan updated' } },
      },
      delete: {
        summary: 'Delete Loan Record',
        tags: ['Loans & Debt'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Loan deleted' } },
      },
    },
    '/api/loans/{id}/payment': {
      post: {
        summary: 'Record Loan EMI Payment & Deduct Balance',
        tags: ['Loans & Debt'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Payment recorded' } },
      },
    },
    '/api/kyc/status': {
      get: {
        summary: 'Get User KYC Verification Status',
        tags: ['KYC Verification'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 200: { description: 'KYC status overview' } },
      },
    },
    '/api/kyc': {
      get: {
        summary: 'Get Sanitized User KYC Record',
        tags: ['KYC Verification'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 200: { description: 'Sanitized KYC record' } },
      },
      patch: {
        summary: 'Update Permitted KYC Profile Fields (No Self-Approval)',
        tags: ['KYC Verification'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: {
          200: { description: 'Profile updated' },
          403: { description: 'Forbidden: status fields cannot be altered by users' },
        },
      },
    },
    '/api/kyc/submit': {
      post: {
        summary: 'Submit Documents for Identity Verification',
        tags: ['KYC Verification'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: { 201: { description: 'KYC submitted and anchored to blockchain' } },
      },
    },
    '/api/kyc/review': {
      post: {
        summary: 'Administrator Verification Action (Approve or Reject)',
        tags: ['KYC Verification'],
        security: [{ BearerAuth: [] }, { SessionTokenHeader: [] }],
        responses: {
          200: { description: 'Verification decision recorded' },
          403: { description: 'Forbidden: Requires administrator role' },
        },
      },
    },
    '/api/blockchain/audit': {
      get: {
        summary: 'Tenant-Scoped Cryptographic Ledger Status & User Records',
        tags: ['Cryptographic Audit Ledger'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Tenant-scoped ledger blocks and anchoring records' }, 401: { description: 'Unauthorized' } },
      },
    },
    '/api/blockchain/blocks': {
      get: {
        summary: 'Paginated Block Headers with Tenant-Scoped Records',
        tags: ['Cryptographic Audit Ledger'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Paginated blocks filtered to caller records' }, 401: { description: 'Unauthorized' } },
      },
    },
    '/api/blockchain/verify': {
      post: {
        summary: 'Verify Integrity of an Owned Transaction Against the Hash Ledger',
        tags: ['Cryptographic Audit Ledger'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: {
          200: { description: 'Cryptographic hash verification result for caller transaction' },
          404: { description: 'Transaction not found in caller ledger' },
        },
      },
    },
    '/api/blockchain/verify-tx/{id}': {
      get: {
        summary: 'Verify Owned Transaction Integrity by ID',
        tags: ['Cryptographic Audit Ledger'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: {
          200: { description: 'Cryptographic hash verification result' },
          404: { description: 'Transaction not found in caller ledger' },
        },
      },
    },
    '/api/blockchain/verify-block/{blockNumber}': {
      get: {
        summary: 'Verify Cryptographic Block Header & Merkle Root Integrity (No Financial PII)',
        tags: ['Cryptographic Audit Ledger'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: {
          200: { description: 'Block Merkle & hash linkage verification metadata' },
          400: { description: 'Invalid block number' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/blockchain/verify-chain': {
      post: {
        summary: 'Verify Merkle Root & Block Integrity of Entire Audit Ledger',
        tags: ['Cryptographic Audit Ledger'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Ledger cryptographic integrity verified' } },
      },
    },
    '/api/security/overview': {
      get: {
        summary: 'Account Security Posture & Session Summary',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Security overview returned' } },
      },
    },
    '/api/security/sessions': {
      get: {
        summary: 'List Active Sessions for Authenticated User (Tokens Redacted)',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Active sessions list' } },
      },
    },
    '/api/security/sessions/{id}': {
      delete: {
        summary: 'Revoke a Remote Device Session',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Session revoked' }, 404: { description: 'Session not found' } },
      },
    },
    '/api/security/sessions/revoke-all': {
      post: {
        summary: 'Revoke All Other Active Device Sessions',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Other device sessions revoked' } },
      },
    },
    '/api/security/session-timeout': {
      patch: {
        summary: 'Update Sliding Inactivity Session Timeout (5–1440 min)',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Session timeout updated' } },
      },
    },
    '/api/security/mfa/setup': {
      post: {
        summary: 'Initiate RFC 6238 TOTP MFA Enrollment (Encrypted Pending Secret + Real QR + 80-bit Recovery Codes)',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Enrollment QR URI and single-use recovery codes returned once' } },
      },
    },
    '/api/security/mfa/verify': {
      post: {
        summary: 'Confirm & Activate MFA Using Server-Stored Pending Secret',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'MFA activated and session rotated' }, 400: { description: 'Invalid TOTP or expired setup' } },
      },
    },
    '/api/security/mfa/disable': {
      post: {
        summary: 'Disable MFA (Requires Password + TOTP/Recovery Code Reauthentication)',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'MFA disabled and session rotated' }, 401: { description: 'Reauthentication failed' } },
      },
    },
    '/api/security/mfa/recovery-codes/regenerate': {
      post: {
        summary: 'Regenerate Single-Use Recovery Codes (Requires Password + TOTP Reauthentication)',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Fresh recovery codes returned once' }, 401: { description: 'Reauthentication failed' } },
      },
    },
    '/api/security/backup/export': {
      post: {
        summary: 'Export AES-256-GCM Encrypted & Ed25519 Signed User Backup',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Encrypted backup container returned' } },
      },
    },
    '/api/security/backup/validate': {
      post: {
        summary: 'Validate Caller Encrypted Backup Integrity & Signature',
        tags: ['Security & Sessions'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Validation result returned' }, 403: { description: 'Backup belongs to another user' } },
      },
    },
    '/api/security/logs': {
      get: {
        summary: 'Read-Only Tenant-Scoped User Security & Audit Events',
        tags: ['Audit Records'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Audit events log' } },
      },
    },
    '/api/privacy': {
      get: {
        summary: 'Get User Privacy, AI Consent Preferences & Retention Policy',
        tags: ['Profile & Privacy'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Privacy settings and retention policy returned' } },
      },
      patch: {
        summary: 'Update Strict Allowlisted Purpose-Specific Privacy Preferences',
        tags: ['Profile & Privacy'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Privacy settings updated' }, 400: { description: 'Unknown or invalid fields rejected' } },
      },
    },
    '/api/privacy/consent/withdraw': {
      post: {
        summary: 'Immediately Withdraw Specific or All Optional Processing Consents',
        tags: ['Profile & Privacy'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Consents withdrawn and anchored to audit trail' } },
      },
    },
    '/api/privacy/retention': {
      get: {
        summary: 'Get Data Retention Policy Window (30–3650 days)',
        tags: ['Profile & Privacy'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Retention policy returned' } },
      },
      patch: {
        summary: 'Update Data Retention Policy Window',
        tags: ['Profile & Privacy'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Retention window updated' }, 400: { description: 'Out-of-range retention days' } },
      },
    },
    '/api/privacy/retention/purge': {
      post: {
        summary: 'Run Retention Cleanup for Expired Tokens, Sessions & Aged Notifications',
        tags: ['Profile & Privacy'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Retention cleanup report returned' } },
      },
    },
    '/api/privacy/export-ticket': {
      post: {
        summary: 'Issue Short-Lived (5 min) Expiring Personal Data Export Download Ticket',
        tags: ['Profile & Privacy'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Expiring export download ticket returned' } },
      },
    },
    '/api/export/data': {
      get: {
        summary: 'Download Tenant Personal Data Export (Authenticated Session or Expiring Ticket)',
        tags: ['Profile & Privacy'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'JSON personal data dossier returned' }, 401: { description: 'Missing/expired credentials or ticket' } },
      },
    },
    '/api/files/{fileId}/download-token': {
      post: {
        summary: 'Issue 60-Second HMAC-Signed Download Token for an Owned Private Encrypted File',
        tags: ['Receipts & Calendar'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Expiring download URL returned' }, 404: { description: 'File not found or not owned' } },
      },
    },
    '/api/files/{fileId}/download': {
      get: {
        summary: 'Stream Decrypted Private File via Expiring Signed Token',
        tags: ['Receipts & Calendar'],
        parameters: [{ name: 'token', in: 'query', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Decrypted file bytes streamed with no-store headers' }, 401: { description: 'Missing or expired token' }, 403: { description: 'Cross-user access blocked' } },
      },
    },
    '/api/receipts': {
      get: {
        summary: 'List User Receipts Vault',
        tags: ['Receipts & Calendar'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Receipts list returned' } },
      },
      post: {
        summary: 'Store & Parse Receipt Record',
        tags: ['Receipts & Calendar'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 201: { description: 'Receipt stored' } },
      },
    },
    '/api/account/delete': {
      delete: {
        summary: 'Permanently Delete User Account & Financial Data (Requires Password + MFA Reauth)',
        tags: ['Profile & Privacy'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Account purged and sessions revoked' }, 401: { description: 'Reauthentication failed' } },
      },
    },
    '/api/ai/status': {
      get: {
        summary: 'Retrieve Non-Secret AI Provider Configuration, Consent Status & Learned Rules Count',
        tags: ['AI Assistant'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'AI assistant privacy and provider status returned' } },
      },
    },
    '/api/chat': {
      post: {
        summary: 'Query Grounded Privacy-Aware Financial Assistant (Deterministic + Optional Minimized Gemini)',
        tags: ['AI Assistant'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: {
          200: { description: 'Structured grounded response with metrics, references, uncertainty, and optional unexecuted action proposal' },
          403: { description: 'AI personalization consent withdrawn' },
          429: { description: 'Rate limit exceeded' },
        },
      },
    },
    '/api/chat/confirm-action': {
      post: {
        summary: 'Explicitly Confirm or Cancel an Assistant-Proposed Financial Mutation',
        tags: ['AI Assistant'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: {
          200: { description: 'Proposal cancelled or category updated' },
          201: { description: 'Confirmed transaction created atomically' },
          404: { description: 'Proposal not found for authenticated user' },
          409: { description: 'Proposal already processed' },
          410: { description: 'Proposal expired' },
        },
      },
    },
    '/api/ai/feedback/category': {
      get: {
        summary: 'List Authenticated User Learned Categorization Feedback Rules',
        tags: ['AI Assistant'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Per-user categorization rules returned' } },
      },
      post: {
        summary: 'Save a Per-User Transaction Categorization Correction Rule',
        tags: ['AI Assistant'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 201: { description: 'Personal categorization rule persisted' } },
      },
    },
    '/api/ai/feedback/category/{id}': {
      delete: {
        summary: 'Delete a Per-User Categorization Feedback Rule',
        tags: ['AI Assistant'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Rule deleted' }, 404: { description: 'Rule not found' } },
      },
    },
    '/api/forecast': {
      get: {
        summary: 'Chronologically Backtested Multi-Horizon Spending Forecast (7D / 30D / 90D)',
        tags: ['Financial Intelligence'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        parameters: [
          { name: 'horizon', in: 'query', schema: { type: 'string', enum: ['7D', '30D', '90D'], default: '30D' } },
        ],
        responses: { 200: { description: 'Validated forecast with train/test MAE/RMSE/sMAPE or honest insufficient-data disclosure' } },
      },
    },
    '/api/anomalies': {
      get: {
        summary: 'Leave-One-Out Robust Anomaly Detection with Refund Netting & Persisted Review States',
        tags: ['Financial Intelligence'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Explainable anomalies reconciled with user review feedback' } },
      },
    },
    '/api/anomalies/{id}/action': {
      post: {
        summary: 'Dismiss, Confirm Normal, Report Suspicious, or Correct Category on Flagged Anomaly',
        tags: ['Financial Intelligence'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Feedback persisted and optional category correction applied' }, 404: { description: 'Transaction not found' } },
      },
    },
    '/api/cashflow/forecast': {
      get: {
        summary: 'Authoritative 30-Day Cash-Flow Projection & Cash Shortage Diagnosis',
        tags: ['Financial Intelligence'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Cash-flow timeline with explicit shortage explanation if projected balance dips below zero' } },
      },
    },
    '/api/analytics/summary': {
      get: {
        summary: 'Authoritative Multi-Month Fixed vs Discretionary Spending, Savings Rate & Emergency Runway',
        tags: ['Financial Intelligence'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Ledger-derived analytics summary with zero hardcoded fallback figures' } },
      },
    },
    '/api/ai/model-metrics': {
      get: {
        summary: 'Measured-Only Forecast Backtest & User-Reviewed Anomaly Precision Metrics',
        tags: ['Financial Intelligence'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Honest measured evaluation metrics (returns null where unlabelled)' } },
      },
    },
    '/api/blockchain/record-history/{recordId}': {
      get: {
        summary: 'Retrieve Append-Only Revision Lineage for an Authenticated User Ledger Record',
        tags: ['Audit Ledger'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Ordered append-only revision history' }, 404: { description: 'Record not found' } },
      },
    },
    '/api/blockchain/checkpoint': {
      post: {
        summary: 'Generate Signed HMAC-SHA256 Checkpoint of Current Local Hash Chain Tip',
        tags: ['Audit Ledger'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 201: { description: 'Signed checkpoint created and persisted' } },
      },
    },
    '/api/blockchain/checkpoints': {
      get: {
        summary: 'List Persisted Signed Ledger Checkpoints with Live Signature Verification',
        tags: ['Audit Ledger'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Signed checkpoints list' } },
      },
    },
    '/api/blockchain/tamper-sandbox': {
      post: {
        summary: 'Execute Isolated In-Memory Cryptographic Tamper Verification Scenario (Zero Real Data Mutation)',
        tags: ['Audit Ledger'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Isolated tamper sandbox verification result' } },
      },
    },
    '/api/reports/monthly': {
      get: {
        summary: 'Authoritative Monthly Financial Report with Multi-Currency Disclosure & Local SHA-256 Seal',
        tags: ['Reports & Exports'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Monthly financial statement reconciled from PostgreSQL' } },
      },
    },
    '/api/reports/annual': {
      get: {
        summary: 'Authoritative 12-Month Annual Financial Report',
        tags: ['Reports & Exports'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Annual financial statement' } },
      },
    },
    '/api/reports/spending': {
      get: {
        summary: 'Filtered Date-Range Spending Summary Report',
        tags: ['Reports & Exports'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Spending summary report' } },
      },
    },
    '/api/reports/net-worth': {
      get: {
        summary: 'Authoritative Assets, Liabilities & Net Worth Balance Sheet',
        tags: ['Reports & Exports'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Net worth report reconciled with accounts and loans' } },
      },
    },
    '/api/reports/budget': {
      get: {
        summary: 'Monthly Budget Performance & Rollover Variance Report',
        tags: ['Reports & Exports'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Budget adherence report' } },
      },
    },
    '/api/reports/export-ticket': {
      post: {
        summary: 'Issue Short-Lived Signed Download Ticket for Report CSV Export',
        tags: ['Reports & Exports'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 201: { description: 'Signed 120s download ticket issued' } },
      },
    },
    '/api/reports/export/csv': {
      get: {
        summary: 'Secure Formula-Safe CSV Export (Authenticated Session or Signed Ticket, Cache-Control: no-store)',
        tags: ['Reports & Exports'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'CSV attachment stream' }, 401: { description: 'Unauthorized' }, 403: { description: 'Forbidden' } },
      },
    },
    '/api/notifications/preferences': {
      get: {
        summary: 'Get Persisted Notification Preferences & Honest Delivery Capabilities',
        tags: ['Notifications'],
        security: [{ CookieAuth: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Notification preferences and provider capabilities' } },
      },
      patch: {
        summary: 'Update Persisted Notification Preferences',
        tags: ['Notifications'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Preferences saved' } },
      },
    },
    '/api/notifications/sync-alerts': {
      post: {
        summary: 'Idempotently Synchronize Deduplicated In-App Ledger Alerts (Overdue Bills, Exceeded Budgets, Anomalies)',
        tags: ['Notifications'],
        security: [{ CookieAuth: [], CsrfTokenHeader: [] }, { BearerAuth: [] }],
        responses: { 200: { description: 'Sync counts (created, deduplicated, suppressed)' } },
      },
    },
  },
};

function isApiDocsEnabled(): boolean {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) return true;
  return process.env.ENABLE_API_DOCS === 'true';
}

openapiRouter.get('/openapi.json', (_req: Request, res: Response) => {
  if (!isApiDocsEnabled()) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'API documentation is disabled in production.' },
    });
  }
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  return res.json(openApiSpec);
});

openapiRouter.get('/', (_req: Request, res: Response) => {
  if (!isApiDocsEnabled()) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'API documentation is disabled in production.' },
    });
  }
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Cache-Control', 'no-store');
  return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>CipherLedger AI 3.0 API Documentation — Swagger UI</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.18.2/swagger-ui.css" crossorigin="anonymous" referrerpolicy="no-referrer" />
  <link rel="icon" type="image/png" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%2338d9a9'><path d='M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z'/></svg>" />
  <style>
    body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #fafafa; }
    .topbar { display: none; }
    .swagger-ui .info .title { font-size: 26px; color: #1e293b; }
    .swagger-ui .info { margin: 24px 0; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5.18.2/swagger-ui-bundle.js" crossorigin="anonymous" referrerpolicy="no-referrer"></script>
  <script src="https://unpkg.com/swagger-ui-dist@5.18.2/swagger-ui-standalone-preset.js" crossorigin="anonymous" referrerpolicy="no-referrer"></script>
  <script>
    window.onload = function() {
      SwaggerUIBundle({
        url: "/api/docs/openapi.json",
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [
          SwaggerUIBundle.presets.apis,
          SwaggerUIStandalonePreset
        ],
        plugins: [
          SwaggerUIBundle.plugins.DownloadUrl
        ],
        layout: "StandaloneLayout"
      });
    };
  </script>
</body>
</html>`);
});
