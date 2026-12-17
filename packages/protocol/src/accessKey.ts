import * as z from 'zod';

/** 256 random bits written as base64url. Its length is fixed, so a key that was cut short is noticed. */
export const AccessKeySchema = z.string().regex(/^[\w-]{43}$/);
