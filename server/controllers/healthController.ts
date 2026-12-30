import { Router } from 'express';
import { healthService } from '../services/healthService.js';
import { currencyService, CurrencyServiceError } from '../currencyService.js';
import { createRequestLogger } from '../core/logger.js';

export const healthController = Router();

healthController.get(['/api/live', '/api/health/live', '/live'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.json(healthService.getLiveness());
});

healthController.get(['/api/ready', '/api/health/ready', '/ready'], async (_req, res) => {
  const result = await healthService.checkReadiness();
  res.setHeader('Cache-Control', 'no-store');
  return res.status(result.httpStatus).json(result.body);
});

healthController.get(['/api/health', '/health'], async (_req, res) => {
  const result = await healthService.checkHealth();
  res.setHeader('Cache-Control', 'no-store');
  return res.status(result.httpStatus).json(result.body);
});

healthController.get(['/api/exchange-rates', '/exchange-rates'], async (req, res) => {
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'fx'), 'health');
  try {
    const base = String(req.query.base || 'USD')
      .trim()
      .toUpperCase();
    const forceRefresh = String(req.query.forceRefresh || '').toLowerCase() === 'true';

    const ratesData = await currencyService.getRates(base, { forceRefresh });
    res.setHeader('Cache-Control', 'no-store');
    return res.json(ratesData);
  } catch (err: unknown) {
    if (err instanceof CurrencyServiceError) {
      return res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
      });
    }
    reqLogger.error('Failed to retrieve exchange rates', { err });
    return res.status(500).json({
      error: 'Failed to retrieve exchange rates.',
      code: 'FX_INTERNAL_ERROR',
    });
  }
});

healthController.all(['/api/currency/convert', '/currency/convert'], async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use GET or POST.' });
  }
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'fx-conv'), 'health');
  try {
    const amount = req.method === 'POST' ? req.body?.amount : req.query.amount;
    const from = String(req.method === 'POST' ? req.body?.from || 'INR' : req.query.from || 'INR')
      .trim()
      .toUpperCase();
    const to = String(req.method === 'POST' ? req.body?.to || 'USD' : req.query.to || 'USD')
      .trim()
      .toUpperCase();
    const forceRefresh =
      req.method === 'POST'
        ? Boolean(req.body?.forceRefresh)
        : String(req.query.forceRefresh || '').toLowerCase() === 'true';

    if (amount === undefined || amount === null || amount === '') {
      return res.status(400).json({
        error: 'Missing required parameter: "amount".',
        code: 'MISSING_AMOUNT',
      });
    }

    const result = await currencyService.convert(amount as number | string, from, to, {
      forceRefresh,
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.json(result);
  } catch (err: unknown) {
    if (err instanceof CurrencyServiceError) {
      return res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
      });
    }
    reqLogger.error('Currency conversion failed', { err });
    return res.status(500).json({
      error: 'Currency conversion failed due to an internal error.',
      code: 'FX_CONVERSION_ERROR',
    });
  }
});
