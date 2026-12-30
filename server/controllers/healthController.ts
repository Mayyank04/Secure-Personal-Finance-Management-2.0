import { Router } from 'express';
import { healthService } from '../services/healthService.js';
import { currencyService } from '../currencyService.js';
import { createRequestLogger } from '../core/logger.js';

export const healthController = Router();

healthController.get(['/api/live', '/api/health/live', '/live'], (_req, res) => {
  return res.json(healthService.getLiveness());
});

healthController.get(['/api/ready', '/api/health/ready', '/ready'], async (_req, res) => {
  const result = await healthService.checkReadiness();
  return res.status(result.httpStatus).json(result.body);
});

healthController.get(['/api/health', '/health'], async (_req, res) => {
  const result = await healthService.checkHealth();
  return res.status(result.httpStatus).json(result.body);
});

healthController.get(['/api/exchange-rates', '/exchange-rates'], async (req, res) => {
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'fx'), 'health');
  try {
    const base = String(req.query.base || 'USD')
      .trim()
      .toUpperCase();
    if (!/^[A-Z]{3}$/.test(base)) {
      return res
        .status(400)
        .json({ error: 'Invalid base currency code. Must be 3-letter ISO-4217.' });
    }
    const ratesData = await currencyService.getRates(base);
    return res.json(ratesData);
  } catch (err: unknown) {
    reqLogger.error('Failed to retrieve exchange rates', { err });
    return res.status(500).json({ error: 'Failed to retrieve exchange rates.' });
  }
});

healthController.all(['/api/currency/convert', '/currency/convert'], async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use GET or POST.' });
  }
  try {
    const amount = req.method === 'POST' ? req.body?.amount : req.query.amount;
    const from = String(req.method === 'POST' ? req.body?.from || 'INR' : req.query.from || 'INR')
      .trim()
      .toUpperCase();
    const to = String(req.method === 'POST' ? req.body?.to || 'USD' : req.query.to || 'USD')
      .trim()
      .toUpperCase();

    if (amount === undefined || amount === null || amount === '') {
      return res.status(400).json({ error: 'Missing required parameter: "amount".' });
    }
    if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) {
      return res
        .status(400)
        .json({ error: 'Currency codes must be valid 3-letter ISO-4217 codes.' });
    }

    const result = await currencyService.convert(amount as number | string, from, to);
    return res.json(result);
  } catch {
    return res
      .status(400)
      .json({ error: 'Currency conversion failed. Verify amount and currency codes.' });
  }
});
