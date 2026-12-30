import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { ZodTypeAny } from 'zod';
import { ValidationError } from '../core/errors.js';

function formatZodIssues(issues: { path: PropertyKey[]; message: string }[]) {
  return issues.map((issue) => ({
    field: issue.path.map(String).join('.') || 'root',
    message: issue.message,
  }));
}

export function validateBody<T extends ZodTypeAny>(schema: T): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
      const fields = formatZodIssues(result.error.issues);
      next(new ValidationError(fields[0]?.message || 'Invalid request payload.', { fields }));
      return;
    }
    req.body = result.data;
    next();
  };
}

export function validateQuery<T extends ZodTypeAny>(schema: T): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.query ?? {});
    if (!result.success) {
      const fields = formatZodIssues(result.error.issues);
      next(new ValidationError(fields[0]?.message || 'Invalid query parameters.', { fields }));
      return;
    }
    (req as Request & { validatedQuery?: unknown }).validatedQuery = result.data;
    next();
  };
}

export function validateParams<T extends ZodTypeAny>(schema: T): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.params ?? {});
    if (!result.success) {
      const fields = formatZodIssues(result.error.issues);
      next(new ValidationError(fields[0]?.message || 'Invalid route parameters.', { fields }));
      return;
    }
    (req as Request & { validatedParams?: unknown }).validatedParams = result.data;
    next();
  };
}
