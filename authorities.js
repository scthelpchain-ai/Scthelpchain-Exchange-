from pathlib import Path

content = r"""'use strict';

/**
 * SCT HelpChain API server bootstrap.
 *
 * This server exposes internal wallet, payment-order, and admin APIs.
 * It is NOT a licensed payment institution and does not itself connect to
 * bKash, Nagad, banks, card networks, or crypto exchanges.
 *
 * Required environment:
 *   NODE_ENV=production
 *   PORT=3000
 *   MONGODB_URI=mongodb+srv://...
 *   JWT_SECRET=<long random secret, at least 32 characters>
 *   CORS_ORIGINS=https://your-approved-frontend.example
 *
 * Install dependencies:
 *   npm install express mongoose dotenv helmet cors express-rate-limit jsonwebtoken
 *
 * IMPORTANT:
 * - Run MongoDB as a replica set: wallet transfers/payment webhook processing
 *   use MongoDB transactions.
 * - JWTs must be issued by a separately secured login/authentication service.
 * - JWT payload must include sub (user ObjectId), role, and, when required,
 *   verifiedPhone (a phone number already verified by your auth workflow).
 * - Provider adapters must implement signature-verified webhook handling.
 */

require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');

const { User } = require('./models');
const { createWalletRouter } = require('./walletRoutes');
const { createPaymentRouter } = require('./paymentRoutes');
const { createAdminRouter } = require('./adminRoutes');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const MONGODB_URI = process.env.MONGODB_URI;
const JWT_SECRET = process.env.JWT_SECRET;

function validateConfiguration() {
  if (!MONGODB_URI) throw new Error('MONGODB_URI is required.');
  if (!JWT_SECRET || JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be set and contain at least 32 characters.');
  }
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error('PORT must be a valid TCP port.');
  }
  if (process.env.NODE_ENV === 'production' && !process.env.CORS_ORIGINS) {
    throw new Error('CORS_ORIGINS must be explicitly configured in production.');
  }
}

function parseAllowedOrigins() {
  return (process.env.CORS_ORIGINS || 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

const allowedOrigins = parseAllowedOrigins();

app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    // Requests without Origin are typically server-to-server or command-line.
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Origin is not allowed by CORS.'));
  },
  methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
  credentials: false,
  maxAge: 600
}));

// Apply a modest global limit and a stricter limit to money-related endpoints.
app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false
}));

const financialLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false
});

// Webhooks need the exact raw body for provider signature validation.
// Keep this BEFORE express.json(). The provider adapter must parse rawBody.
app.use(
  '/api/payments/webhooks',
  express.raw({ type: 'application/json', limit: '256kb' }),
  (req, res, next) => {
    req.rawBody = req.body;
    next();
  }
);

app.use(express.json({ limit: '100kb', strict: true }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));

function authenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return res.status(401).json({ error: 'Bearer access token required.' });
  }

  try {
    const payload = jwt.verify(match[1], JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: process.env.JWT_ISSUER || 'scthelpchain',
      audience: process.env.JWT_AUDIENCE || 'scthelpchain-api'
    });

    if (!payload.sub || !mongoose.isValidObjectId(payload.sub)) {
      return res.status(401).json({ error: 'Invalid access token subject.' });
    }

    // Load current role and account status from the database. Never trust a
    // stale role claim for privileged authorization.
    User.findOne({
      _id: payload.sub,
      accountStatus: 'active'
    })
      .select('_id name email role accountStatus')
      .then((user) => {
        if (!user) return res.status(401).json({ error: 'Active account required.' });

        req.user = {
          id: String(user._id),
          name: user.name,
          email: user.email,
          role: user.role,
          // This claim must only be included by a trusted auth service after
          // verifying the phone number. The database schema shown here does
          // not store verifiedPhone.
          verifiedPhone: payload.verifiedPhone
        };
        return next();
      })
      .catch((error) => {
        req.log?.error?.({ err: error }, 'authentication database lookup failed');
        return res.status(500).json({ error: 'Authentication service unavailable.' });
      });
  } catch (_error) {
    return res.status(401).json({ error: 'Invalid or expired access token.' });
  }
}

// Provider adapters must be implemented and injected here after official
// merchant onboarding. Empty adapters intentionally leave checkout disabled.
const paymentProviders = Object.freeze({
  bkash: undefined,
  nagad: undefined,
  bank: undefined,
  card: undefined
});

app.get('/health', (_req, res) => {
  const databaseReady = mongoose.connection.readyState === 1;
  return res.status(databaseReady ? 200 : 503).json({
    status: databaseReady ? 'ok' : 'database_unavailable',
    service: 'SCT HelpChain API'
  });
});

app.use('/api/wallet', financialLimiter, createWalletRouter({ authenticate }));
app.use(
  '/api/payments',
  financialLimiter,
  createPaymentRouter({ authenticate, providers: paymentProviders })
);
app.use('/api/admin', createAdminRouter({ authenticate }));

app.use((req, res) => {
  return res.status(404).json({ error: 'API route not found.' });
});

// Central error handler. Avoid returning stack traces or secrets to clients.
app.use((error, req, res, _next) => {
  req.log?.error?.({ err: error }, 'unhandled request error');
  if (res.headersSent) return;
  return res.status(500).json({ error: 'Internal server error.' });
});

let httpServer;

async function start() {
  validateConfiguration();

  await mongoose.connect(MONGODB_URI, {
    autoIndex: process.env.NODE_ENV !== 'production'
  });

  httpServer = app.listen(PORT, () => {
    process.stdout.write(`SCT HelpChain API listening on port ${PORT}\n`);
  });
}

async function shutdown(signal) {
  process.stdout.write(`${signal} received; shutting down.\n`);
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await mongoose.disconnect();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

if (require.main === module) {
  start().catch((error) => {
    process.stderr.write(`Startup failed: ${error.message}\n`);
    process.exit(1);
  });
}

module.exports = { app, authenticate, start };
"""
path = Path("/mnt/data/server.js")
path.write_text(content, encoding="utf-8")
print(f"Created {path} ({path.stat().st_size} bytes)")
