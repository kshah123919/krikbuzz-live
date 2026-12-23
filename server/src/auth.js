import { randomBytes } from 'node:crypto'
import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'
import { rateLimit } from 'express-rate-limit'
import { User, createUser, loginInput, signupInput, publicUser } from './user.js'

// Unknown accounts also incur a password comparison.
const dummyHash = bcrypt.hash(randomBytes(32).toString('hex'), 12)

export function authenticate(secret) {
  return async (req, res, next) => {
    const token = /^Bearer ([^\s]+)$/i.exec(req.get('Authorization') ?? '')?.[1]
    let claims
    try {
      claims = jwt.verify(token, secret, { algorithms: ['HS256'], issuer: 'krikbuzz' })
      if (!Number.isInteger(claims.exp) || !/^[a-f0-9]{24}$/.test(claims.sub)) throw new Error()
    } catch {
      return res.status(401).json({ error: 'Please sign in again.' })
    }
    const user = await User.findById(claims.sub)
    if (!user) return res.status(401).json({ error: 'Please sign in again.' })
    req.user = publicUser(user)
    next()
  }
}

export function requireRole(role) {
  return (req, res, next) => {
    if (req.user.role !== role) return res.status(403).json({ error: 'Access denied.' })
    next()
  }
}

export function registerAuth(app, secret, simulator) {
  const available = (_req, res, next) => {
    if (!secret) return res.status(503).json({ error: 'Authentication unavailable.' })
    res.set('Cache-Control', 'no-store')
    next()
  }
  const limit = rateLimit({
    windowMs: 60000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Too many attempts. Try again in a minute.' }
  })
  function session(user) {
    const token = jwt.sign({}, secret, {
      algorithm: 'HS256', subject: user.id, issuer: 'krikbuzz', expiresIn: '1h'
    })
    return { token, user: publicUser(user) }
  }

  app.post('/api/auth/signup', available, limit, async (req, res) => {
    const input = signupInput.safeParse(req.body)
    if (!input.success) return res.status(400).json({ error: 'Check your name, email and password.' })
    try {
      const user = await createUser(input.data)
      res.status(201).json(session(user))
    } catch (error) {
      if (error.code !== 11000) throw error
      res.status(409).json({ error: 'Email already registered. Try logging in.' })
    }
  })

  app.post('/api/auth/login', available, limit, async (req, res) => {
    const input = loginInput.safeParse(req.body)
    if (!input.success) return res.status(400).json({ error: 'Check your email and password.' })
    const user = await User.findOne({ email: input.data.email }).select('+passwordHash')
    const valid = await bcrypt.compare(input.data.password, user?.passwordHash ?? await dummyHash)
    if (!user || !valid) return res.status(401).json({ error: 'Incorrect email or password.' })
    res.json(session(user))
  })

  const signedIn = authenticate(secret)
  app.get('/api/auth/me', available, signedIn, (req, res) => res.json({ user: req.user }))
  app.post('/api/matches/:id/simulate', available, signedIn, requireRole('admin'), async (req, res) => {
    if (req.params.id !== 'demo') return res.status(404).json({ error: 'Match not found' })
    if (!simulator) return res.status(503).json({ error: 'Simulator unavailable' })
    const event = await simulator.tick()
    if (!event) return res.status(409).json({ error: 'Delivery already in progress' })
    res.json({ seq: event.seq })
  })
}
