import bcrypt from 'bcrypt'
import mongoose from 'mongoose'
import { z } from 'zod'

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 60 },
  email: { type: String, required: true, trim: true, lowercase: true, unique: true },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['fan', 'admin'], default: 'fan', required: true }
}, { timestamps: true })

export const User = mongoose.model('User', userSchema)

export const loginInput = z.object({
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(8).refine(value => value.trim().length > 0 && Buffer.byteLength(value) <= 72)
})
export const signupInput = loginInput.extend({ name: z.string().trim().min(1).max(60) })

export async function createUser({ email, name, password }, role = 'fan') {
  const passwordHash = await bcrypt.hash(password, 12)
  return User.create({ email, name, passwordHash, role })
}

export function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role }
}
