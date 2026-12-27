import { z } from 'zod'

export const gemmaModels = ['gemma-4-26b-a4b-it', 'gemma-4-31b-it']
const schema = z.object({
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
  INSTANCE_ROLE: z.enum(['writer', 'gateway']).default('writer'),
  WRITER_ORIGIN: z.url({ protocol: /^https?$/ }).refine(value => {
    const url = new URL(value)
    return url.origin === value && (url.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname))
  }).optional(),
  AI_BACKGROUND_PROVIDER: z.enum(['', 'gemma']).default(''),
  GEMMA_MODEL: z.enum(gemmaModels).default(gemmaModels[0]),
  GEMMA_FALLBACK_MODEL: z.enum(['', ...gemmaModels]).default(''),
  GEMMA_OUTPUT_MODE: z.enum(['schema', 'prompt']).default('schema'),
  GEMMA_THINKING_LEVEL: z.enum(['', 'minimal']).default(''),
  AI_PROVIDER: z.enum(["", "gemini", "groq", "ollama"]).default(""),
  OLLAMA_MODEL: z.enum(['qwen2.5:1.5b', 'llama3.2:1b', 'llama3.2:3b']).default('qwen2.5:1.5b'),
  COMMENTARY_BATCH_SIZE: z.coerce.number().int().min(3).max(5).default(5),
  COMMENTARY_MAX_WAIT_MS: z.coerce.number().int().min(10).max(60000).default(11000),
  AI_TPM: z.coerce.number().int().positive().default(30000),
  AI_DAILY_TOKENS: z.coerce.number().int().positive().default(30000000),
  AI_FALLBACK_TPM: z.coerce.number().int().positive().default(30000),
  AI_FALLBACK_DAILY_TOKENS: z.coerce.number().int().positive().default(30000000),
  GEMINI_FALLBACK_VERIFIED: z.enum(['true', 'false']).default('false'),
  AI_FALLBACK_PROVIDER: z.enum(["", "gemini", "groq"]).default(""),
  AI_FALLBACK_RPM: z.coerce.number().int().positive().default(30),
  AI_FALLBACK_DAILY_LIMIT: z.coerce.number().int().positive().default(40000),
  GEMINI_API_KEY: z.string().trim().optional(),
  GROQ_API_KEY: z.string().trim().optional(),
  GEMINI_MODEL: z.string().regex(/^[a-zA-Z0-9._-]+$/).default("gemini-3.1-flash-lite"),
  GROQ_MODEL: z.string().regex(/^[a-zA-Z0-9._/-]+$/).default("openai/gpt-oss-20b"),
  AI_RPM: z.coerce.number().int().positive().default(30),
  AI_DAILY_LIMIT: z.coerce.number().int().positive().default(40000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  JWT_SECRET: z.string().trim().min(32).optional(),
  VAPID_PUBLIC_KEY: z.string().regex(/^[A-Za-z0-9_-]{87}$/).optional(),
  VAPID_PRIVATE_KEY: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  VAPID_SUBJECT: z.string().regex(/^mailto:[^@\s]+@[^@\s]+$/).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  TRUST_PROXY_HOPS: z.enum(['0', '1']).default('0'),
  CLIENT_ORIGIN: z.url({ protocol: /^https?$/ })
    .refine(value => URL.canParse(value) && new URL(value).origin === value)
    .default('http://localhost:5173'),
  MONGODB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\/[^/\s]+\S*$/).optional()
}).refine(env => !env.AI_FALLBACK_PROVIDER || (env.AI_PROVIDER && env.AI_PROVIDER !== env.AI_FALLBACK_PROVIDER &&
  env[env.AI_FALLBACK_PROVIDER.toUpperCase() + "_API_KEY"]), { path: ["AI_FALLBACK_PROVIDER"] })
  .refine(env => env.NODE_ENV !== 'production' || !!env.MONGODB_URI,
  { path: ['MONGODB_URI'] })
  .refine(env => env.NODE_ENV !== 'production' || !!env.JWT_SECRET, { path: ['JWT_SECRET'] })

export function readConfig(env) {
  let origin = env.CLIENT_ORIGIN
  // Codespaces terminates TLS before Vite. Trust workspace metadata, never request headers.
  if (env.CODESPACES === 'true' && (!env.NODE_ENV || env.NODE_ENV === 'development') &&
      (!origin || origin === 'http://localhost:5173') && env.CODESPACE_NAME &&
      env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN) {
    origin = 'https://' + env.CODESPACE_NAME + '-5173.' + env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
  }
  const result = schema.safeParse({
    ...env, CLIENT_ORIGIN: origin, JWT_SECRET: env.JWT_SECRET || undefined,
    MONGODB_URI: env.MONGODB_URI || undefined
  })
  if (!result.success) {
    throw new Error('Invalid configuration for ' + result.error.issues.map(i => i.path.join('.')).join(', '))
  }
  const config = result.data
  if (config.AI_BACKGROUND_PROVIDER === 'gemma' &&
      (config.AI_PROVIDER !== 'groq' || config.AI_FALLBACK_PROVIDER || !config.GROQ_API_KEY || !config.GEMINI_API_KEY)) {
    throw new Error('Gemma background mode requires Groq primary, both server keys and no fallback')
  }
  if (config.GEMMA_FALLBACK_MODEL && config.GEMMA_FALLBACK_MODEL === config.GEMMA_MODEL) {
    throw new Error('GEMMA_FALLBACK_MODEL must differ from GEMMA_MODEL')
  }
  if (config.INSTANCE_ROLE === 'gateway' && (!config.REDIS_URL || !config.WRITER_ORIGIN || !config.MONGODB_URI)) {
    throw new Error('Gateway requires REDIS_URL, WRITER_ORIGIN and MONGODB_URI')
  }
  if (config.NODE_ENV === 'production' && !config.CLIENT_ORIGIN.startsWith('https://')) {
    throw new Error('Production requires an explicit HTTPS CLIENT_ORIGIN')
  }
  if (config.AI_FALLBACK_PROVIDER === 'gemini' && config.GEMINI_FALLBACK_VERIFIED !== 'true') {
    config.AI_FALLBACK_PROVIDER = ''
  }
  // Local inference must never silently send fan content to another service.
  if (config.AI_PROVIDER === 'ollama') config.AI_FALLBACK_PROVIDER = ''
  // Existing environment files may predate the verified free account limits.
  for (const prefix of ['AI_', 'AI_FALLBACK_']) {
    if (config[prefix + 'PROVIDER'] !== 'groq') continue
    const limits = { RPM: 10, DAILY_LIMIT: 100, TPM: 8000, DAILY_TOKENS: 200000 }
    for (const [key, value] of Object.entries(limits)) {
      config[prefix + key] = Math.min(config[prefix + key], value)
    }
  }
  return config
}

// A Codespace can be opened via the private HTTPS URL or a local port
// forward. Never derive trust from Host or X-Forwarded-* request headers.
export function socketOrigins(config, env = process.env) {
  const origins = [config.CLIENT_ORIGIN]
  if (config.NODE_ENV === 'development' && env.CODESPACES === 'true' &&
      env.CODESPACE_NAME && env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN &&
      config.CLIENT_ORIGIN === 'https://' + env.CODESPACE_NAME + '-5173.' + env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN) {
    origins.push('http://localhost:5173', 'http://127.0.0.1:5173', 'http://[::1]:5173')
  }
  return origins
}
