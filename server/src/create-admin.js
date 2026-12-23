import mongoose from 'mongoose'
import { createUser, signupInput, User } from './user.js'
import { readConfig } from './config.js'

const { MONGODB_URI } = readConfig(process.env)
if (!MONGODB_URI || process.stdin.isTTY) {
  throw new Error('Configure MongoDB and pipe a password via standard input.')
}
let password = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) password += chunk
const input = signupInput.safeParse({
  name: process.argv[2], email: process.argv[3], password: password.replace(/\r?\n$/, '')
})
if (!input.success) throw new Error('Invalid name, email or password.')
try {
  await mongoose.connect(MONGODB_URI)
  await User.init()
  await createUser(input.data, 'admin')
  console.log('Administrator created.')
} catch (error) {
  console.error(error.code === 11000 ? 'Account exists. No changes made.' : 'Provisioning failed.')
  process.exitCode = 1
} finally {
  await mongoose.disconnect()
}
