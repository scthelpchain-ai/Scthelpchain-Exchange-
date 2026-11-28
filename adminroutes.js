 from pathlib import Path

content = r"""'use strict';

/**
 * SCT HelpChain administration routes.
 *
 * These routes match the models.js schemas currently supplied:
 * User, Payment, Transaction, SupportTicket.
 *
 * Security:
 * - authenticate must verify the session/JWT and populate req.user.
 * - Admin routes are read-only for financial records.
 * - No route changes wallet balances, marks payments paid, or transfers funds.
 * - Only a superadmin can change ordinary user roles/account status.
 * - A superadmin cannot promote another account to superadmin through this API.
 *
 * Mount:
 *   const { createAdminRouter } = require('./adminRoutes');
 *   app.use('/api/admin', createAdminRouter({ authenticate }));
 */

const express = require('express');
const mongoose = require('mongoose');
const { User, Payment, Transaction, SupportTicket } = require('./models');

const USER_ROLES = new Set(['user', 'support', 'admin']);
const ACCOUNT_STATUSES = new Set(['active', 'suspended', 'pending']);
const TICKET_STATUSES = new Set(['Open', 'In Progress', 'Resolved', 'Closed']);

function currentAdmin(req) {
  const id = req.user && (req.user.id || req.user._id);
  if (!id || !mongoose.isValidObjectId(id)) return null;
  return {
    id: new mongoose.Types.ObjectId(id),
    role: req.user.role
  };
}

function requireAdmin(req, res, next) {
  const actor = currentAdmin(req);
  if (!actor || !['admin', 'superadmin'].includes(actor.role)) {
    return res.status(403).json({ error: 'Administrator access required.' });
  }
  req.adminActor = actor;
  return next();
}

function requireSuperAdmin(req, res, next) {
  const actor = currentAdmin(req);
  if (!actor || actor.role !== 'superadmin') {
    return res.status(403).json({ error: 'Superadmin access required.' });
  }
  req.adminActor = actor;
  return next();
}

function pagination(query) {
  const rawPage = Number.parseInt(query.page, 10);
  const rawLimit = Number.parseInt(query.limit, 10);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? Math.min(rawPage, 1_000_000) : 1;
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 20;
  return { page, limit, skip: (page - 1) * limit };
}

function audit(req, action, targetType, targetId, details = {}) {
  // Configure req.log as a structured, access-controlled, durable logger in
  // production. This is not a substitute for a separately persisted audit log.
  req.log?.info?.({
    audit: true,
    actorId: String(req.adminActor.id),
    actorRole: req.adminActor.role,
    action,
    targetType,
    targetId: String(targetId),
    details,
    occurredAt: new Date().toISOString()
  }, 'admin action');
}

function createAdminRouter({ authenticate }) {
  if (typeof authenticate !== 'function') {
    throw new TypeError('createAdminRouter requires authenticate middleware.');
  }

  const router = express.Router();
  router.use(authenticate, requireAdmin);

  // Dashboard totals. Financial totals are reported as recorded values only;
  // they are not proof of reconciled or withdrawable funds.
  router.get('/overview', async (req, res) => {
    try {
      const [
        totalUsers,
        activeUsers,
        pendingPayments,
        paidPayments,
        openTickets,
        successfulInternalTransfers
      ] = await Promise.all([
        User.countDocuments(),
        User.countDocuments({ accountStatus: 'active' }),
        Payment.countDocuments({ status: 'pending' }),
        Payment.countDocuments({ status: 'paid' }),
        SupportTicket.countDocuments({ status: { $in: ['Open', 'In Progress'] } }),
        Transaction.countDocuments({ status: 'success' })
      ]);

      return res.json({
        users: { total: totalUsers, active: activeUsers },
        payments: { pending: pendingPayments, paid: paidPayments },
        support: { open: openTickets },
        internalTransfers: { successfulCount: successfulInternalTransfers },
        financialNotice: 'Counts reflect database records; reconcile with provider statements and the financial ledger.'
      });
    } catch (error) {
      req.log?.error?.({ err: error }, 'admin overview failed');
      return res.status(500).json({ error: 'Unable to load administration overview.' });
    }
  });

  // User directory: no password hashes, tokens, or wallet mutation controls.
  router.get('/users', async (req, res) => {
    try {
      const { page, limit, skip } = pagination(req.query);
      const filter = {};

      if (typeof req.query.status === 'string' && ACCOUNT_STATUSES.has(req.query.status)) {
        filter.accountStatus = req.query.status;
      }
      if (typeof req.query.role === 'string' && USER_ROLES.has(req.query.role)) {
        filter.role = req.query.role;
      }
      if (typeof req.query.q === 'string' && req.query.q.trim()) {
        const escaped = req.query.q.trim().slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        filter.$or = [
          { name: { $regex: escaped, $options: 'i' } },
          { email: { $regex: escaped, $options: 'i' } }
        ];
      }

      const [users, total] = await Promise.all([
        User.find(filter)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .select('name email role accountStatus createdAt updatedAt')
          .lean(),
        User.countDocuments(filter)
      ]);

      return res.json({ users, pagination: { page, limit, total } });
    } catch (error) {
      req.log?.error?.({ err: error }, 'admin user list failed');
      return res.status(500).json({ error: 'Unable to retrieve users.' });
    }
  });

  // Change ordinary account role/status. Superadmin only.
  router.patch('/users/:userId/access', requireSuperAdmin, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.userId)) {
      return res.status(400).json({ error: 'Invalid userId.' });
    }

    const { role, accountStatus } = req.body || {};
    const update = {};

    if (role !== undefined) {
      if (!USER_ROLES.has(role)) {
        return res.status(400).json({
          error: 'Role must be user, support, or admin. Superadmin promotion is disabled here.'
        });
      }
      update.role = role;
    }
    if (accountStatus !== undefined) {
      if (!ACCOUNT_STATUSES.has(accountStatus)) {
        return res.status(400).json({ error: 'Invalid accountStatus.' });
      }
      update.accountStatus = accountStatus;
    }
    if (Object.keys(update).length === 0) {
      return res.status(400).json({ error: 'Provide role and/or accountStatus.' });
    }

    try {
      const target = await User.findById(req.params.userId)
        .select('_id role accountStatus');

      if (!target) return res.status(404).json({ error: 'User not found.' });
      if (String(target._id) === String(req.adminActor.id)) {
        return res.status(409).json({ error: 'You cannot change your own access.' });
      }
      if (target.role === 'superadmin') {
        return res.status(409).json({ error: 'Superadmin accounts cannot be changed here.' });
      }

      const updated = await User.findByIdAndUpdate(
        target._id,
        { $set: update },
        { new: true, runValidators: true }
      ).select('name email role accountStatus');

      audit(req, 'user_access_updated', 'User', target._id, update);
      return res.json({ user: updated });
    } catch (error) {
      req.log?.error?.({ err: error }, 'admin user access update failed');
      return res.status(500).json({ error: 'Unable to update user access.' });
    }
  });

  // Payment monitoring only. Provider-verified webhook is the source of truth.
  router.get('/payments', async (req, res) => {
    try {
      const { page, limit, skip } = pagination(req.query);
      const filter = {};
      const validProviders = ['bkash', 'nagad', 'bank', 'card'];
      const validStatuses = ['pending', 'paid', 'failed', 'refunded', 'cancelled'];

      if (validProviders.includes(req.query.provider)) filter.provider = req.query.provider;
      if (validStatuses.includes(req.query.status)) filter.status = req.query.status;

      const [payments, total] = await Promise.all([
        Payment.find(filter)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .select('orderId customer customerName amountPoisha currency provider status purpose providerTransactionId verifiedAt createdAt')
          .lean(),
        Payment.countDocuments(filter)
      ]);

      return res.json({ payments, pagination: { page, limit, total } });
    } catch (error) {
      req.log?.error?.({ err: error }, 'admin payment list failed');
      return res.status(500).json({ error: 'Unable to retrieve payment records.' });
    }
  });

  // Internal wallet ledger history is read-only to administrators.
  router.get('/transactions', async (req, res) => {
    try {
      const { page, limit, skip } = pagination(req.query);
      const filter = {};
      const statuses = ['pending', 'success', 'failed', 'reversed'];

      if (statuses.includes(req.query.status)) filter.status = req.query.status;
      if (typeof req.query.userId === 'string' && mongoose.isValidObjectId(req.query.userId)) {
        const userId = new mongoose.Types.ObjectId(req.query.userId);
        filter.$or = [{ sender: userId }, { receiver: userId }];
      }

      const [transactions, total] = await Promise.all([
        Transaction.find(filter)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .select('sender receiver amountPoisha currency status reference description createdAt completedAt')
          .populate('sender', 'name email')
          .populate('receiver', 'name email')
          .lean(),
        Transaction.countDocuments(filter)
      ]);

      return res.json({ transactions, pagination: { page, limit, total } });
    } catch (error) {
      req.log?.error?.({ err: error }, 'admin transaction list failed');
      return res.status(500).json({ error: 'Unable to retrieve transaction records.' });
    }
  });

  // Support ticket queue and controlled ticket updates.
  router.get('/support-tickets', async (req, res) => {
    try {
      const { page, limit, skip } = pagination(req.query);
      const filter = {};
      if (TICKET_STATUSES.has(req.query.status)) filter.status = req.query.status;

      const [tickets, total] = await Promise.all([
        SupportTicket.find(filter)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .populate('user', 'name email')
          .populate('assignedTo', 'name email')
          .lean(),
        SupportTicket.countDocuments(filter)
      ]);

      return res.json({ tickets, pagination: { page, limit, total } });
    } catch (error) {
      req.log?.error?.({ err: error }, 'admin support ticket list failed');
      return res.status(500).json({ error: 'Unable to retrieve support tickets.' });
    }
  });

  router.patch('/support-tickets/:ticketId', async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.ticketId)) {
      return res.status(400).json({ error: 'Invalid ticketId.' });
    }

    const { status, assignedTo, resolutionNote } = req.body || {};
    const update = {};

    if (status !== undefined) {
      if (!TICKET_STATUSES.has(status)) {
        return res.status(400).json({ error: 'Invalid support ticket status.' });
      }
      update.status = status;
      if (status === 'Resolved' || status === 'Closed') update.resolvedAt = new Date();
      else update.resolvedAt = null;
    }
    if (assignedTo !== undefined) {
      if (assignedTo !== null && !mongoose.isValidObjectId(assignedTo)) {
        return res.status(400).json({ error: 'assignedTo must be a valid user ID or null.' });
      }
      if (assignedTo === null) {
        update.$unset = { assignedTo: 1 };
      } else {
        const assignee = await User.findOne({
          _id: assignedTo,
          role: { $in: ['support', 'admin', 'superadmin'] },
          accountStatus: 'active'
        }).select('_id');
        if (!assignee) return res.status(400).json({ error: 'Active support/admin assignee not found.' });
        update.assignedTo = assignee._id;
      }
    }
    if (resolutionNote !== undefined) {
      if (typeof resolutionNote !== 'string' || resolutionNote.length > 2000) {
        return res.status(400).json({ error: 'resolutionNote must be a string up to 2000 characters.' });
      }
      update.resolutionNote = resolutionNote.trim();
    }
    if (Object.keys(update).length === 0) {
      return res.status(400).json({ error: 'No valid ticket updates supplied.' });
    }

    try {
      const mongoUpdate = update.$unset
        ? { $set: { ...update, $unset: undefined }, $unset: update.$unset }
        : { $set: update };
      delete mongoUpdate.$set.$unset;

      const ticket = await SupportTicket.findByIdAndUpdate(
        req.params.ticketId,
        mongoUpdate,
        { new: true, runValidators: true }
      ).populate('user', 'name email').populate('assignedTo', 'name email');

      if (!ticket) return res.status(404).json({ error: 'Support ticket not found.' });

      audit(req, 'support_ticket_updated', 'SupportTicket', ticket._id, {
        status,
        assignedTo: assignedTo === undefined ? undefined : String(assignedTo),
        resolutionNoteChanged: resolutionNote !== undefined
      });
      return res.json({ ticket });
    } catch (error) {
      req.log?.error?.({ err: error }, 'admin support ticket update failed');
      return res.status(500).json({ error: 'Unable to update support ticket.' });
    }
  });

  // Explicitly deny any attempt to use an admin endpoint to alter balances.
  router.patch('/users/:userId/wallet', (req, res) => {
    return res.status(403).json({
      error: 'Direct wallet balance edits are disabled. Use reconciled, approved ledger workflows.'
    });
  });

  return router;
}

module.exports = { createAdminRouter };
"""
path = Path("/mnt/data/adminRoutes.js")
path.write_text(content, encoding="utf-8")
print(f"Created {path} ({path.stat().st_size} bytes)")
  <!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="description" content="SCT HelpChain Master Admin Dashboard">
  <title>SCT HelpChain | Master Admin</title>
  <style>
    :root{color-scheme:dark;--bg:#0b1220;--panel:#121d30;--panel2:#17243a;--line:#2a3b55;--text:#e8eef8;--muted:#9fb0c8;--blue:#38bdf8;--green:#34d399;--amber:#fbbf24;--red:#fb7185}
    *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,Segoe UI,Arial,sans-serif}
    header{padding:20px clamp(16px,4vw,40px);background:#0e192b;border-bottom:1px solid var(--line)}
    h1{font-size:clamp(22px,3vw,30px);margin:0}header p{margin:5px 0 0;color:var(--muted)}
    main{max-width:1350px;margin:auto;padding:22px clamp(12px,3vw,28px) 44px}
    .notice{padding:13px 15px;border:1px solid #7c5b1b;background:#302710;color:#ffdfa0;border-radius:10px;margin-bottom:18px}
    .layout{display:grid;grid-template-columns:230px minmax(0,1fr);gap:16px}
    .panel,.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:17px;min-width:0}
    .nav{display:grid;gap:7px;align-content:start}
    button{border:0;border-radius:8px;padding:10px 13px;background:#087eae;color:white;font:inherit;font-weight:650;cursor:pointer}
    button:focus,input:focus,select:focus,textarea:focus{outline:2px solid var(--blue);outline-offset:2px}
    button:disabled{opacity:.55;cursor:not-allowed}.nav button{text-align:left;background:#1b2a41;color:var(--text)}
    .nav button.active{background:#075985}.secondary{background:#33445e}.danger-btn{background:#9f1239}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:14px}
    .metric small,.muted,.small{color:var(--muted)}.metric strong{display:block;font-size:25px;margin-top:5px}
    h2{font-size:19px;margin:0 0 12px}h3{font-size:16px;margin:15px 0 8px}
    label{display:block;color:var(--muted);font-size:13px;margin:10px 0 5px}
    input,select,textarea{width:100%;background:#0c1728;border:1px solid var(--line);border-radius:8px;color:var(--text);padding:10px;font:inherit}
    .row{display:flex;gap:9px;flex-wrap:wrap;align-items:center}.row>*{flex:1}
    .status{min-height:20px;margin-top:9px;color:var(--muted);font-size:13px;white-space:pre-wrap}
    .error{color:#fecdd3}.success{color:#a7f3d0}
    .table-wrap{overflow:auto}table{width:100%;border-collapse:collapse;min-width:620px}
    th,td{text-align:left;padding:10px;border-bottom:1px solid var(--line);font-size:13px}
    th{color:#9edfff;background:var(--panel2)}.page{display:none}.page.active{display:block}
    .tag{display:inline-block;border-radius:20px;padding:3px 8px;background:#1e3a5f;color:#bae6fd;font-size:12px}
    footer{text-align:center;color:var(--muted);padding:22px;border-top:1px solid var(--line)}
    #loginPanel{max-width:480px;margin:28px auto}
    @media(max-width:760px){.layout{grid-template-columns:1fr}.nav{grid-template-columns:repeat(2,minmax(0,1fr))}.nav button{font-size:13px}.row>*{flex:1 1 100%}}
  </style>
</head>
<body>
<header>
  <h1>SCT HelpChain — Master Admin Dashboard</h1>
  <p>International Digital Exchange • Charity • AI Madrasa • Member Services</p>
</header>
<main>
  <div class="notice"><strong>Security / deployment notice:</strong> This page is an administration interface only. It does not move funds, issue cards, approve payments, create tokens, or update wallet balances by itself. Live access requires a properly secured HTTPS backend, verified provider integrations, and server-side authorization.</div>

  <section id="loginPanel" class="panel">
    <h2>Administrator sign-in</h2>
    <p class="muted">Sign-in is checked by the backend. No master password, protocol key, API secret, or payment credential is stored in this HTML file.</p>
    <form id="loginForm">
      <label for="adminEmail">Administrator email</label>
      <input id="adminEmail" type="email" autocomplete="username" required>
      <label for="adminPassword">Password</label>
      <input id="adminPassword" type="password" autocomplete="current-password" required>
      <div class="row" style="margin-top:12px"><button type="submit">Sign in</button></div>
      <div id="loginStatus" class="status" role="status">Not authenticated.</div>
    </form>
  </section>

  <section id="dashboard" hidden>
    <div class="row" style="justify-content:space-between;margin-bottom:12px">
      <span id="sessionStatus" class="tag">Checking session…</span>
      <button id="logoutBtn" class="secondary" style="flex:0 0 auto">Sign out</button>
    </div>
    <div class="layout">
      <nav class="panel nav" aria-label="Admin navigation">
        <button class="active" data-page="overview">Dashboard</button>
        <button data-page="members">Members & Students</button>
        <button data-page="madrasa">AI Madrasa</button>
        <button data-page="charity">Charity Projects</button>
        <button data-page="donations">Donations</button>
        <button data-page="payments">Payment Review</button>
        <button data-page="support">Customer Support</button>
        <button data-page="exchange">Exchange & Wallet</button>
        <button data-page="tokens">Token Information</button>
        <button data-page="settings">Website Settings</button>
        <button data-page="audit">Security & Audit</button>
      </nav>

      <div class="panel">from pathlib import Path

content = r"""'use strict';

/**
 * SCT HelpChain payment orchestration routes.
 *
 * This file is an integration boundary, NOT a live bKash/Nagad/bank/card
 * connector. Supply real provider adapters only after merchant onboarding.
 *
 * Adapter contract for each provider:
 * {
 *   createCheckout: async ({ orderId, amountPoisha, currency, customer, purpose }) =>
 *     ({ checkoutUrl, providerReference }),
 *   verifyWebhook: async (req) =>
 *     ({ orderId, providerTransactionId, amountPoisha, currency,
 *        status: 'paid'|'failed', eventId })
 * }
 *
 * verifyWebhook MUST validate the provider's signature/authentication using
 * the exact raw request body and provider documentation. Never trust browser
 * redirects or client-submitted "paid" statuses.
 *
 * Mount webhook routes before express.json(), or configure express.raw()
 * for the provider webhook paths so signature verification receives raw bytes.
 *
 * This code records verified external payments. It does not automatically
 * credit a wallet, release charity funds, or make bank/card transfers.
 */

const express = require('express');
const mongoose = require('mongoose');
const crypto = require('node:crypto');
const { Payment, User } = require('./models');

const ALLOWED_PROVIDERS = new Set(['bkash', 'nagad', 'bank', 'card']);
const ALLOWED_PURPOSES = new Set(['donation', 'education', 'general']);
const MAX_PAYMENT_POISHA = 100_000_000; // BDT 1,000,000; set policy appropriately.

function newOrderId() {
  return `SCTPAY-${crypto.randomUUID()}`;
}

function validAmount(value) {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_PAYMENT_POISHA;
}

function authenticatedId(req) {
  const id = req.user && (req.user.id || req.user._id);
  return id && mongoose.isValidObjectId(id)
    ? new mongoose.Types.ObjectId(id)
    : null;
}

function createPaymentRouter({ authenticate, providers = {} }) {
  if (typeof authenticate !== 'function') {
    throw new TypeError('createPaymentRouter requires authenticate middleware.');
  }

  const router = express.Router();

  // Create a pending order and ask the configured provider adapter for checkout.
  router.post('/orders', authenticate, async (req, res) => {
    const customerId = authenticatedId(req);
    if (!customerId) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const { provider, amountPoisha, purpose = 'general', idempotencyKey } = req.body || {};

    if (!ALLOWED_PROVIDERS.has(provider)) {
      return res.status(400).json({ error: 'Unsupported payment provider.' });
    }
    if (!validAmount(amountPoisha)) {
      return res.status(400).json({ error: 'Invalid amountPoisha.' });
    }
    if (!ALLOWED_PURPOSES.has(purpose)) {
      return res.status(400).json({ error: 'Invalid payment purpose.' });
    }
    if (
      typeof idempotencyKey !== 'string' ||
      idempotencyKey.trim().length < 12 ||
      idempotencyKey.trim().length > 128
    ) {
      return res.status(400).json({ error: 'A unique idempotencyKey is required.' });
    }

    const adapter = providers[provider];
    if (!adapter || typeof adapter.createCheckout !== 'function') {
      return res.status(503).json({
        `${provider} is not configured. No payment has been initiated.`
      });
    }

    try {
      const existing = await Payment.findOne({ idempotencyKey: idempotencyKey.trim() });
      if (existing) {
        if (String(existing.customer) !== String(customerId)) {
          return res.status(409).json({ error: 'Idempotency key already used.' });
        }
        return res.status(200).json({
          message: 'Existing payment order returned.',
          order: {
            orderId: existing.orderId,
            provider: existing.provider,
            amountPoisha: existing.amountPoisha,
            currency: existing.currency,
            status: existing.status
          }
        });
      }

      const customer = await User.findOne({
        _id: customerId,
        accountStatus: 'active'
      }).select('name email');

      if (!customer) {
        return res.status(403).json({ error: 'Active customer account required.' });
      }

      // Phone number must be supplied by a trusted, verified customer profile
      // or collected through a separately validated checkout flow.
      const customerPhone = req.user.verifiedPhone;
      if (typeof customerPhone !== 'string' || customerPhone.length < 7) {
        return res.status(400).json({
          error: 'A verified phone number is required before creating a payment order.'
        });
      }

      const orderId = newOrderId();
      const payment = await Payment.create({
        orderId,
        idempotencyKey: idempotencyKey.trim(),
        customer: customer._id,
        customerName: customer.name,
        customerPhone,
        amountPoisha,
        currency: 'BDT',
        provider,
        status: 'pending',
        purpose
      });

      try {
        const checkout = await adapter.createCheckout({
          orderId,
          amountPoisha,
          currency: 'BDT',
          customer: {
            id: String(customer._id),
            name: customer.name,
            phone: customerPhone
          },
          purpose
        });

        if (
          !checkout ||
          typeof checkout.checkoutUrl !== 'string' ||
          !/^https:\/\//i.test(checkout.checkoutUrl)
        ) {
          throw new Error('Provider adapter returned an invalid checkout URL.');
        }

        if (checkout.providerReference) {
          payment.providerReference = String(checkout.providerReference);
          await payment.save();
        }

        return res.status(201).json({
          message: 'Payment order created. Complete checkout with the provider.',
          order: {
            orderId: payment.orderId,
            provider: payment.provider,
            amountPoisha: payment.amountPoisha,
            currency: payment.currency,
            status: payment.status,
            checkoutUrl: checkout.checkoutUrl
          }
        });
      } catch (providerError) {
        payment.status = 'failed';
        await payment.save();
        req.log?.error?.({ err: providerError, orderId }, 'provider checkout creation failed');
        return res.status(502).json({
          error: 'Payment provider could not create checkout. No payment is confirmed.',
          orderId
        });
      }
    } catch (error) {
      if (error && error.code === 11000) {
        return res.status(409).json({ error: 'Duplicate payment request.' });
      }
      req.log?.error?.({ err: error }, 'payment order creation failed');
      return res.status(500).json({ error: 'Unable to create payment order.' });
    }
  });

  // Provider webhook endpoint. Authentication is performed by the adapter's
  // signature verification, not by a browser session.
  router.post('/webhooks/:provider', async (req, res) => {
    const provider = String(req.params.provider || '').toLowerCase();

    if (!ALLOWED_PROVIDERS.has(provider)) {
      return res.status(404).json({ error: 'Unknown provider.' });
    }

    const adapter = providers[provider];
    if (!adapter || typeof adapter.verifyWebhook !== 'function') {
      return res.status(503).json({ error: 'Verified webhook adapter is not configured.' });
    }

    let event;
    try {
      event = await adapter.verifyWebhook(req);
    } catch (error) {
      req.log?.warn?.({ err: error, provider }, 'payment webhook verification failed');
      return res.status(401).json({ error: 'Webhook signature verification failed.' });
    }

    if (
      !event ||
      typeof event.orderId !== 'string' ||
      typeof event.providerTransactionId !== 'string' ||
      !validAmount(event.amountPoisha) ||
      event.currency !== 'BDT' ||
      !['paid', 'failed'].includes(event.status) ||
      (event.eventId !== undefined && typeof event.eventId !== 'string')
    ) {
      return res.status(400).json({ error: 'Invalid verified webhook event.' });
    }

    const session = await mongoose.startSession();
    try {
      let outcome = 'processed';

      await session.withTransaction(async () => {
        const payment = await Payment.findOne({
          orderId: event.orderId,
          provider
        }).session(session);

        if (!payment) {
          const error = new Error('PAYMENT_ORDER_NOT_FOUND');
          error.statusCode = 404;
          throw error;
        }

        // The provider's verified amount/currency must match the stored order.
        if (
          payment.amountPoisha !== event.amountPoisha ||
          payment.currency !== event.currency
        ) {
          const error = new Error('PAYMENT_AMOUNT_MISMATCH');
          error.statusCode = 409;
          throw error;
        }

        if (payment.status === 'paid') {
          outcome = 'already_processed';
          return;
        }

        if (payment.status !== 'pending') {
          const error = new Error('PAYMENT_NOT_PENDING');
          error.statusCode = 409;
          throw error;
        }

        payment.status = event.status;
        payment.providerTransactionId = event.providerTransactionId;
        if (event.eventId) payment.webhookEventId = event.eventId;
        payment.verifiedAt = new Date();
        await payment.save({ session });
      });

      return res.status(200).json({ received: true, outcome });
    } catch (error) {
      if (error && error.code === 11000) {
        return res.status(200).json({ received: true, outcome: 'duplicate_event' });
      }
      if (error.statusCode === 404) {
        return res.status(404).json({ error: 'Payment order not found.' });
      }
      if (error.message === 'PAYMENT_AMOUNT_MISMATCH') {
        return res.status(409).json({ error: 'Verified payment amount does not match order.' });
      }
      if (error.message === 'PAYMENT_NOT_PENDING') {
        return res.status(409).json({ error: 'Payment order is not pending.' });
      }
      req.log?.error?.({ err: error, provider }, 'payment webhook processing failed');
      return res.status(500).json({ error: 'Webhook processing failed; provider may retry.' });
    } finally {
      await session.endSession();
    }
  });

  // Customers can view only their own payment orders.
  router.get('/orders/:orderId', authenticate, async (req, res) => {
    const customerId = authenticatedId(req);
    if (!customerId) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    try {
      const payment = await Payment.findOne({
        orderId: req.params.orderId,
        customer: customerId
      }).select('orderId provider amountPoisha currency status purpose createdAt verifiedAt');

      if (!payment) {
        return res.status(404).json({ error: 'Payment order not found.' });
      }
      return res.json({ order: payment });
    } catch (error) {
      req.log?.error?.({ err: error }, 'payment order lookup failed');
      return res.status(500).json({ error: 'Unable to retrieve payment order.' });
    }
  });

  return router;
}

module.exports = { createPaymentRouter };
"""
path = Path("/mnt/data/paymentRoutes.js")
path.write_text(content, encoding="utf-8")
print(f"Created {path} ({path.stat().st_size} bytes)")

        <section id="page-overview" class="page active">
          <h2>System Overview</h2>
          <div class="grid">
            <article class="card metric"><small>Registered members</small><strong id="memberCount">—</strong></article>
            <article class="card metric"><small>Students</small><strong id="studentCount">—</strong></article>
            <article class="card metric"><small>Donation records</small><strong id="donationCount">—</strong></article>
            <article class="card metric"><small>Payment reviews</small><strong id="paymentCount">—</strong></article>
          </div>
          <p id="healthText" class="muted">Backend status has not yet been verified.</p>
          <button id="refreshOverview">Refresh overview</button>
          <div id="overviewStatus" class="status" role="status"></div>
        </section>

        <section id="page-members" class="page">
          <h2>Member & Student Management</h2>
          <label for="memberSearch">Search member ID, name, or email</label>
          <input id="memberSearch" placeholder="Search records">
          <button id="loadMembers" style="margin-top:10px">Load members</button>
          <div id="memberStatus" class="status" role="status"></div>
          <div class="table-wrap"><table><thead><tr><th>Member ID</th><th>Name</th><th>Email</th><th>Role</th><th>Status</th></tr></thead><tbody id="memberRows"><tr><td colspan="5">No records loaded.</td></tr></tbody></table></div>
        </section>

        <section id="page-madrasa" class="page">
          <h2>AI Madrasa Management</h2>
          <p class="muted">Course areas retained from the project: Arabic from Alif-Ba, Qur’an, Hadith, Tajweed & Makhraj, Hifz-ul-Qur’an, translation and meaning.</p>
          <p><span class="tag">বাংলা</span> <span class="tag">العربية</span> <span class="tag">English</span> <span class="tag">Other languages</span></p>
          <label for="lessonTitle">Lesson title</label><input id="lessonTitle">
          <label for="lessonSubject">Subject</label>
          <select id="lessonSubject"><option>Arabic</option><option>Qur’an</option><option>Hadith</option><option>Tajweed & Makhraj</option><option>Hifz-ul-Qur’an</option><option>Translation</option></select>
          <label for="lessonDescription">Lesson description / learning announcement</label><textarea id="lessonDescription" rows="4"></textarea>
          <button id="saveLesson" style="margin-top:10px">Submit lesson for backend publishing</button>
          <div id="madrasaStatus" class="status" role="status"></div>
        </section>

        <section id="page-charity" class="page">
          <h2>Charity Project Management</h2>
          <label for="charityTitle">Project name</label><input id="charityTitle">
          <label for="charityDescription">Project description</label><textarea id="charityDescription" rows="4"></textarea>
          <button id="saveCharity" style="margin-top:10px">Submit charity project</button>
          <div id="charityStatus" class="status" role="status"></div>
        </section>

        <section id="page-donations" class="page">
          <h2>Charity & Donation Records</h2>
          <p class="muted">Recorded donation metadata only. Reconcile each transaction with the relevant payment provider before marking it paid.</p>
          <button id="loadDonations">Load donation records</button>
          <div id="donationStatus" class="status" role="status"></div>
          <div class="table-wrap"><table><thead><tr><th>Reference</th><th>Donor</th><th>Method</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead><tbody id="donationRows"><tr><td colspan="6">No records loaded.</td></tr></tbody></table></div>
        </section>

        <section id="page-payments" class="page">
          <h2>Payment Review Queue</h2>
          <p class="muted">Supported provider categories may include bKash, Nagad, bank transfer, card and approved crypto rails. A provider is not live merely because it appears here.</p>
          <button id="loadPayments">Load payment records</button>
          <div id="paymentStatus" class="status" role="status"></div>
          <div class="table-wrap"><table><thead><tr><th>Reference</th><th>Member</th><th>Provider</th><th>Amount</th><th>Status</th><th>Received</th></tr></thead><tbody id="paymentRows"><tr><td colspan="6">No records loaded.</td></tr></tbody></table></div>
        </section>

        <section id="page-support" class="page">
          <h2>Customer Support Center</h2>
          <button id="loadSupport">Load support tickets</button>
          <div id="supportStatus" class="status" role="status"></div>
          <div class="table-wrap"><table><thead><tr><th>Ticket</th><th>Member</th><th>Subject</th><th>Status</th><th>Created</th></tr></thead><tbody id="supportRows"><tr><td colspan="5">No tickets loaded.</td></tr></tbody></table></div>
        </section>

        <section id="page-exchange" class="page">
          <h2>Digital Exchange & Wallet Overview</h2>
          <div class="notice">Read-only integration status. No deposit, withdrawal, transfer, trade, or balance-credit action is available in this frontend.</div>
          <div class="grid">
            <article class="card"><strong>Payment gateway</strong><p class="muted">Backend/provider verification required</p></article>
            <article class="card"><strong>Wallet service</strong><p class="muted">Secure ledger/API required</p></article>
            <article class="card"><strong>Blockchain explorer</strong><p class="muted">Verified network and contract required</p></article>
          </div>
          <p class="muted">Never display sample balances as customer funds. Load balances only from an authenticated ledger API and label pending, available and settled amounts separately.</p>
        </section>

        <section id="page-tokens" class="page">
          <h2>Project Token Information</h2>
          <div class="table-wrap"><table><thead><tr><th>Label</th><th>Project description</th><th>Verification</th></tr></thead><tbody>
            <tr><td>ANT</td><td>Governance / network concept</td><td>Not verified by this page</td></tr>
            <tr><td>SCT</td><td>Humanitarian utility concept</td><td>Not verified by this page</td></tr>
            <tr><td>LYT</td><td>Community / media concept</td><td>Not verified by this page</td></tr>
            <tr><td>CID</td><td>Journalism ledger concept</td><td>Not verified by this page</td></tr>
            <tr><td>SRM</td><td>Team / operations concept</td><td>Not verified by this page</td></tr>
          </tbody></table></div>
          <p class="muted">These labels do not prove token issuance, asset backing, exchange listing, or market value.</p>
        </section>

        <section id="page-settings" class="page">
          <h2>Website Settings</h2>
          <label for="siteName">Website name</label><input id="siteName" value="SCT HelpChain">
          <label for="siteTagline">Tagline</label><input id="siteTagline" value="Empowering Faith with Web3 Technology">
          <label for="siteEmail">Public contact email</label><input id="siteEmail" type="email" placeholder="Verified public email">
          <button id="saveSettings" style="margin-top:10px">Save settings</button>
          <div id="settingsStatus" class="status" role="status"></div>
        </section>

        <section id="page-audit" class="page">
          <h2>Security & Administrator Audit Log</h2>
          <p class="muted">Audit events must be written and protected on the server. Browser-only logs are not an audit trail.</p>
          <button id="loadAudit">Load audit log</button>
          <div id="auditStatus" class="status" role="status"></div>
          <div class="table-wrap"><table><thead><tr><th>Date</th><th>Administrator</th><th>Action</th><th>Result</th></tr></thead><tbody id="auditRows"><tr><td colspan="4">No audit records loaded.</td></tr></tbody></table></div>
        </section>
      </div>
    </div>
  </section>
</main>
<footer>SCT HelpChain • Master Admin Interface • Backend security and provider verification required before production</footer>

<script>
"use strict";

/*
  Backend contract expected by this frontend.
  Set API_BASE to the HTTPS API origin/path used by your deployed server.
  Do not put API secrets, passwords, private keys or master codes here.
*/
const API_BASE = "/api";
const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const response = await fetch(API_BASE + path, {
    ...options,
    credentials: "same-origin",
    headers: {
      "Accept": "application/json",
      ...(options.body ? {"Content-Type":"application/json"} : {}),
      ...(options.headers || {})
    }
  });
  if (response.status === 401) throw new Error("Session expired or administrator sign-in required.");
  if (response.status === 403) throw new Error("Your administrator role is not permitted to perform this action.");
  if (!response.ok) throw new Error(`Backend request failed (${response.status}).`);
  if (response.status === 204) return null;
  const type = response.headers.get("content-type") || "";
  if (!type.includes("application/json")) throw new Error("Backend returned an unexpected response format.");
  return response.json();
}

function status(id, message, kind = "") {
  const node = $(id);
  node.textContent = message;
  node.className = "status " + kind;
}
function rows(id, data, fields, emptyText = "No records found.") {
  const body = $(id);
  body.replaceChildren();
  const list = Array.isArray(data) ? data : [];
  if (!list.length) {
    const tr = document.createElement("tr"), td = document.createElement("td");
    td.colSpan = fields.length; td.textContent = emptyText; tr.append(td); body.append(tr); return;
  }
  for (const item of list) {
    const tr = document.createElement("tr");
    for (const field of fields) {
      const td = document.createElement("td");
      const value = item && item[field];
      td.textContent = value == null ? "—" : String(value);
      tr.append(td);
    }
    body.append(tr);
  }
}
function listFrom(data, key) {
  if (Array.isArray(data)) return data;
  return data && Array.isArray(data[key]) ? data[key] : [];
}
async function runStatus(statusId, task, successText) {
  try { await task(); status(statusId, successText, "success"); }
  catch (error) { status(statusId, error.message, "error"); }
}

async function checkSession() {
  try {
    const me = await api("/admin/me");
    $("loginPanel").hidden = true;
    $("dashboard").hidden = false;
    $("sessionStatus").textContent = me && me.email ? `Signed in: ${me.email}` : "Administrator session verified";
    $("healthText").textContent = "Authenticated backend connection verified.";
    await loadOverview();
  } catch (_) {
    $("loginPanel").hidden = false;
    $("dashboard").hidden = true;
    $("sessionStatus").textContent = "Not authenticated";
  }
}
$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  status("loginStatus", "Signing in…");
  try {
    await api("/admin/login", {method:"POST", body:JSON.stringify({
      email:$("adminEmail").value.trim(), password:$("adminPassword").value
    })});
    $("adminPassword").value = "";
    await checkSession();
    status("loginStatus", "Sign-in request accepted.", "success");
  } catch (error) { status("loginStatus", error.message, "error"); }
});
$("logoutBtn").addEventListener("click", async () => {
  try { await api("/admin/logout", {method:"POST"}); }
  catch (_) {}
  $("dashboard").hidden = true;
  $("loginPanel").hidden = false;
  status("loginStatus", "Signed out.");
});

document.querySelectorAll(".nav button").forEach(button => button.addEventListener("click", () => {
  document.querySelectorAll(".nav button").forEach(b => b.classList.toggle("active", b === button));
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("active", p.id === "page-" + button.dataset.page));
}));

async function loadOverview() {
  const data = await api("/admin/dashboard");
  $("memberCount").textContent = data.members ?? "—";
  $("studentCount").textContent = data.students ?? "—";
  $("donationCount").textContent = data.donations ?? "—";
  $("paymentCount").textContent = data.payments ?? "—";
  $("healthText").textContent = data.summary || "Dashboard data loaded from backend.";
}
$("refreshOverview").addEventListener("click", () => runStatus("overviewStatus", loadOverview, "Overview refreshed."));

$("loadMembers").addEventListener("click", () => runStatus("memberStatus", async () => {
  const q = encodeURIComponent($("memberSearch").value.trim());
  const data = await api("/admin/members" + (q ? "?q=" + q : ""));
  rows("memberRows", listFrom(data,"items"), ["memberId","name","email","role","status"]);
}, "Member records loaded."));

$("saveLesson").addEventListener("click", () => runStatus("madrasaStatus", async () => {
  const title = $("lessonTitle").value.trim(), description = $("lessonDescription").value.trim();
  if (!title || !description) throw new Error("Enter a lesson title and description.");
  await api("/admin/lessons", {method:"POST",body:JSON.stringify({title,subject:$("lessonSubject").value,description})});
  $("lessonTitle").value = ""; $("lessonDescription").value = "";
}, "Lesson submitted to backend."));

$("saveCharity").addEventListener("click", () => runStatus("charityStatus", async () => {
  const title = $("charityTitle").value.trim(), description = $("charityDescription").value.trim();
  if (!title || !description) throw new Error("Enter a project name and description.");
  await api("/admin/charity", {method:"POST",body:JSON.stringify({title,description})});
  $("charityTitle").value = ""; $("charityDescription").value = "";
}, "Charity project submitted."));

$("loadDonations").addEventListener("click", () => runStatus("donationStatus", async () => {
  const data = await api("/admin/donations");
  const items = listFrom(data,"items"); rows("donationRows",items,["reference","donor","method","amount","status","createdAt"]);
  $("donationCount").textContent = items.length;
}, "Donation records loaded."));

$("loadPayments").addEventListener("click", () => runStatus("paymentStatus", async () => {
  const data = await api("/admin/payments");
  const items = listFrom(data,"items"); rows("paymentRows",items,["reference","member","provider","amount","status","receivedAt"]);
  $("paymentCount").textContent = items.length;
}, "Payment records loaded."));

$("loadSupport").addEventListener("click", () => runStatus("supportStatus", async () => {
  const data = await api("/admin/support");
  rows("supportRows",listFrom(data,"tickets"),["id","member","subject","status","createdAt"]);
}, "Support tickets loaded."));

$("saveSettings").addEventListener("click", () => runStatus("settingsStatus", async () => {
  await api("/admin/settings",{method:"POST",body:JSON.stringify({
    siteName:$("siteName").value.trim(),tagline:$("siteTagline").value.trim(),contactEmail:$("siteEmail").value.trim()
  })});
}, "Settings saved on backend."));

$("loadAudit").addEventListener("click", () => runStatus("auditStatus", async () => {
  const data = await api("/admin/audit");
  rows("auditRows",listFrom(data,"events"),["createdAt","administrator","action","result"]);
}, "Audit log loaded."));

checkSession();
</script>
</body>
</html>
       SCTHELPCHAIN
                |
          MASTER ADMIN
                |
      ┌─────────┼──────────┐
      |         |          |
   PAYMENT    CHARITY    AI MADRASA
      |         |          |
  ┌───┼───┐     |       STUDENTS
 BKASH NAGAD BANK       TEACHERS
      |                AI TEACHER
    CARD
      |
   PAYMENT API
      |
  TRANSACTION LEDGER
      |
   BLOCKCHAIN
      |
  ASSET MONITORING
