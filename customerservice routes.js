from pathlib import Path

content = r"""'use strict';

/**
 * SCT HelpChain authentication routes.
 *
 * Compatible with the User schema in models.js:
 * name, email, password (select:false), role, accountStatus.
 *
 * New public registrations are pending and cannot log in until an authorized
 * admin activates them. Public registration can NEVER choose a role.
 *
 * Required environment:
 *   JWT_SECRET (32+ random characters)
 *   JWT_ISSUER=scthelpchain
 *   JWT_AUDIENCE=scthelpchain-api
 *   JWT_EXPIRES_IN=15m
 *
 * Install:
 *   npm install bcryptjs jsonwebtoken
 *
 * Mount:
 *   const { createAuthRouter } = require('./authRoutes');
 *   app.use('/api/auth', createAuthRouter());
 *
 * Password reset, email verification delivery, MFA, and trusted phone
 * verification require separate verified delivery/provider workflows.
 */

const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { User } = require('./models');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BCRYPT_ROUNDS = 12;
const MAX_LOGIN_ATTEMPTS_PER_REQUEST = 1;

function tokenConfiguration() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET must be configured with at least 32 characters.');
  }

  return {
    secret,
    issuer: process.env.JWT_ISSUER || 'scthelpchain',
    audience: process.env.JWT_AUDIENCE || 'scthelpchain-api',
    expiresIn: process.env.JWT_EXPIRES_IN || '15m'
  };
}

function createAccessToken(user) {
  const config = tokenConfiguration();
  return jwt.sign(
    { role: user.role },
    config.secret,
    {
      algorithm: 'HS256',
      subject: String(user._id),
      issuer: config.issuer,
      audience: config.audience,
      expiresIn: config.expiresIn
    }
  );
}

function validPassword(password) {
  return typeof password === 'string' &&
    password.length >= 12 &&
    password.length <= 72;
}

function createAuthRouter() {
  const router = express.Router();

  // Public registration. Account remains pending until approved by an admin.
  router.post('/register', async (req, res) => {
    const { name, email, password } = req.body || {};

    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100) {
      return res.status(400).json({ error: 'Name must be between 2 and 100 characters.' });
    }
    if (typeof email !== 'string' || email.length > 254 || !EMAIL_PATTERN.test(email.trim())) {
      return res.status(400).json({ error: 'A valid email address is required.' });
    }
    if (!validPassword(password)) {
      return res.status(400).json({
        error: 'Password must be 12-72 characters. Use a unique passphrase.'
      });
    }

    try {
      const normalizedEmail = email.trim().toLowerCase();
      const existing = await User.findOne({ email: normalizedEmail }).select('_id');
      if (existing) {
        return res.status(409).json({ error: 'Unable to create account with these details.' });
      }

      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const user = await User.create({
        name: name.trim(),
        email: normalizedEmail,
        password: passwordHash,
        role: 'user',
        accountStatus: 'pending',
        walletBalancePoisha: 0
      });

      return res.status(201).json({
        message: 'Registration received. Account access is pending administrator approval.',
        user: {
          id: String(user._id),
          name: user.name,
          email: user.email,
          role: user.role,
          accountStatus: user.accountStatus
        }
      });
    } catch (error) {
      if (error && error.code === 11000) {
        return res.status(409).json({ error: 'Unable to create account with these details.' });
      }
      req.log?.error?.({ err: error }, 'registration failed');
      return res.status(500).json({ error: 'Registration could not be completed.' });
    }
  });

  // Login is permitted only for active accounts.
  router.post('/login', async (req, res) => {
    const { email, password } = req.body || {};

    if (
      typeof email !== 'string' ||
      email.length > 254 ||
      typeof password !== 'string' ||
      password.length > 72
    ) {
      return res.status(400).json({ error: 'Valid email and password are required.' });
    }

    try {
      const user = await User.findOne({
        email: email.trim().toLowerCase()
      }).select('+password name email role accountStatus');

      // Keep the response generic to avoid disclosing whether an email exists.
      if (!user) {
        return res.status(401).json({ error: 'Invalid credentials or inactive account.' });
      }

      const passwordMatches = await bcrypt.compare(password, user.password);
      if (!passwordMatches || user.accountStatus !== 'active') {
        return res.status(401).json({ error: 'Invalid credentials or inactive account.' });
      }

      const accessToken = createAccessToken(user);

      return res.json({
        message: 'Login successful.',
        tokenType: 'Bearer',
        accessToken,
        expiresIn: process.env.JWT_EXPIRES_IN || '15m',
        user: {
          id: String(user._id),
          name: user.name,
          email: user.email,
          role: user.role,
          accountStatus: user.accountStatus
        }
      });
    } catch (error) {
      req.log?.error?.({ err: error }, 'login failed');
      return res.status(500).json({ error: 'Login service is unavailable.' });
    }
  });

  // Current account details. The auth middleware is intentionally local here
  // to avoid circular imports from server.js.
  router.get('/me', async (req, res) => {
    const header = req.headers.authorization || '';
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return res.status(401).json({ error: 'Bearer access token required.' });

    try {
      const config = tokenConfiguration();
      const payload = jwt.verify(match[1], config.secret, {
        algorithms: ['HS256'],
        issuer: config.issuer,
        audience: config.audience
      });

      if (!payload.sub || !mongoose.isValidObjectId(payload.sub)) {
        return res.status(401).json({ error: 'Invalid access token.' });
      }

      const user = await User.findOne({
        _id: payload.sub,
        accountStatus: 'active'
      }).select('name email role accountStatus createdAt');

      if (!user) return res.status(401).json({ error: 'Active account required.' });

      return res.json({
        user: {
          id: String(user._id),
          name: user.name,
          email: user.email,
          role: user.role,
          accountStatus: user.accountStatus,
          createdAt: user.createdAt
        }
      });
    } catch (_error) {
      return res.status(401).json({ error: 'Invalid or expired access token.' });
    }
  });

  return router;
}

module.exports = { createAuthRouter, createAccessToken };
"""
path = Path("/mnt/data/authRoutes.js")
path.write_text(content, encoding="utf-8")
print(f"Created {path} ({path.stat().st_size} bytes)")
