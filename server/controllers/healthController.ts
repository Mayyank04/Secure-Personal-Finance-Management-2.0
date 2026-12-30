import { Router } from 'express';
import { healthService } from '../services/healthService.js';
import { currencyService } from '../currencyService.js';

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
  try {
    const base = (req.query.base as string) || 'USD';
    const ratesData = await currencyService.getRates(base);
    return res.json(ratesData);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return res.status(500).json({ error: 'Failed to retrieve exchange rates: ' + message });
  }
});

healthController.all(['/api/currency/convert', '/currency/convert'], async (req, res) => {
  try {
    const amount = req.method === 'POST' ? req.body?.amount : req.query.amount;
    const from = req.method === 'POST' ? req.body?.from : req.query.from;
    const to = req.method === 'POST' ? req.body?.to : req.query.to;

    if (amount === undefined || amount === null || amount === '') {
      return res.status(400).json({ error: 'Missing required parameter: "amount".' });
    }

    const result = await currencyService.convert(
      amount as number | string,
      String(from || 'INR'),
      String(to || 'USD')
    );
    return res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Currency conversion failed.';
    return res.status(400).json({ error: message });
  }
});
