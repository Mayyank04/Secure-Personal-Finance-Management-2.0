import { z } from 'zod';

export const registerSchema = z.object({
  email: z.string(),
  password: z.string(),
  name: z.string(),
  currency: z.string().trim().min(3).max(5).optional().default('INR'),
});

export const loginSchema = z.object({
  email: z.string(),
  password: z.string(),
});

export const mfaChallengeSchema = z.object({
  mfaTicket: z.string().min(1, 'MFA challenge ticket and verification code are required.'),
  code: z.union([z.string(), z.number()]).transform((v) => String(v).trim()),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password and new password are required.'),
  newPassword: z.string().min(1, 'Current password and new password are required.'),
  mfaCode: z.union([z.string(), z.number()]).optional(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().min(1, 'Email address is required.'),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Reset token and new password are required.'),
  newPassword: z.string().min(1, 'Reset token and new password are required.'),
});

export const verifyEmailSchema = z.object({
  token: z.string().min(1, 'Verification token is required.'),
});

export const mfaDisableSchema = z.object({
  password: z.string().min(1, 'Password is required to disable Multi-Factor Authentication.'),
  mfaCode: z.union([z.string(), z.number()]).optional(),
});

export const sessionTimeoutSchema = z.object({
  timeoutMinutes: z.coerce.number().int().min(5).max(1440).default(30),
});
