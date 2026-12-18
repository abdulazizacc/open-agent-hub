import { hashPasswordPbkdf2 } from './password-hash.mjs'

const password = process.argv[2]
if (!password) {
  console.error('Usage: npm run hash-password -- "your strong password"')
  process.exit(1)
}

try {
  const encoded = await hashPasswordPbkdf2(password)
  console.log(encoded)
  console.error(
    'Set HUB_PASSWORD_HASH to this value in .env for local use, or with `wrangler secret put HUB_PASSWORD_HASH` for Cloudflare Workers.',
  )
  console.error(
    'Paste only the single pbkdf2-sha256$... line. If you pipe this command into wrangler, use `npm run --silent hash-password -- "password"` so npm\'s script banner is not included.',
  )
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not hash the password.')
  process.exit(1)
}
