// Prevent Vercel from publishing a static build pointing at its own nonexistent API.
const value = process.env.VITE_API_ORIGIN
if (!value || !URL.canParse(value) || !value.startsWith('https://') || new URL(value).origin !== value) {
  throw new Error('Set VITE_API_ORIGIN to the backend HTTPS origin without a trailing slash')
}
