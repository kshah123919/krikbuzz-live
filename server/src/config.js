import { z } from 'zod'

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  JWT_SECRET: z.string().trim().min(32).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  CLIENT_ORIGIN: z.url({ protocol: /^https?$/ })
    .refine(value => URL.canParse(value) && new URL(value).origin === value)
    .default('http://localhost:5173'),
  MONGODB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\/[^/\s]+\S*$/).optional()
}).refine(env => env.NODE_ENV !== 'production' || !!env.MONGODB_URI,
  { path: ['MONGODB_URI'] })
  .refine(env => env.NODE_ENV !== 'production' || !!env.JWT_SECRET, { path: ['JWT_SECRET'] })

export function readConfig(env) {
  const result = schema.safeParse({ ...env, JWT_SECRET: env.JWT_SECRET || undefined, MONGODB_URI: env.MONGODB_URI || undefined })
  if (!result.success) {
    throw new Error('Invalid configuration for ' + result.error.issues.map(i => i.path.join('.')).join(', '))
  }
  return result.data
}
