from pathlib import Path

content = r"""'use strict';

/**
 * SCT HelpChain internal wallet routes.
 *
 * Scope:
 * - Authenticated, internal BDT wallet-to-wallet transfers only.
 * - This does NOT connect to bKash, Nagad, banks, cards, crypto exchanges,
 *   or move funds outside this platform.
 *
 * Requirements:
 * - Express
 * - Mongoose connected to a MongoDB replica set (transactions are required)
 * - The caller must provide a trusted authenticate middleware.
 * - User.walletBalancePoisha must be maintained only by trusted server code.
 *
 * Mount example:
 *   const { createWalletRouter } = require('./walletRoutes');
 *   app.use('/api/wallet', createWalletRouter({ authenticate }));
 */

const express = require('express');
const mongoose = require('mongoose');
const { User, Transaction } = require('./models');

const MAX_TRANSFER_POISHA = 100_000_000; // BDT 1,000,000 ceiling; adjust by policy.
const REFERENCE_PREFIX = 'SCTW';

function makeReference() {
  return `${REFERENCE_PREFIX}-${new mongoose.Types.ObjectId().toString()}`;
}

function parsePositiveInteger(value) {
  // Reject strings, decimals, NaN, Infinity, zero, and unsafe integers.
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return null;
  }
  return value;
}

function getAuthenticatedUserId(req) {
  const id = req.user && (req.user.id || req.user._id);
  return id && mongoose.isValidObjectId(id) ? new mongoose.Types.ObjectId(id) : null;
}

function isDuplicateKeyError(error) {
  return Boolean(error && error.code === 11000);
}

function createWalletRouter({ authenticate }) {
  if (typeof authenticate !== 'function') {
    throw new TypeError('createWalletRouter requires an authenticate middleware.');
  }

  const router = express.Router();

  router.use(authenticate);

  /**
   * GET /api/wallet/me
   * Returns the signed-in user's internal BDT wallet balance.
   */
  router.get('/me', async (req, res) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) {
        return res.status(401).json({ error: 'Authentication required.' });
      }

      const user = await User.findOne({
        _id: userId,
        accountStatus: 'active'
      }).select('name email walletBalancePoisha');

      if (!user) {
        return res.status(404).json({ error: 'Active user account not found.' });
      }

      return res.json({
        currency: 'BDT',
        balancePoisha: user.walletBalancePoisha,
        balanceBDT: user.walletBalancePoisha / 100
      });
    } catch (error) {
      req.log?.error?.({ err: error }, 'wallet balance lookup failed');
      return res.status(500).json({ error: 'Unable to retrieve wallet balance.' });
    }
  });

  /**
   * POST /api/wallet/transfer
   * Body: { "receiverId": "<user ObjectId>", "amountPoisha": 2500,
   *         "idempotencyKey": "<client-generated unique value>" }
   *
   * amountPoisha is integer poisha (2500 = BDT 25.00).
   * Never accept senderId from the request body; sender is taken from auth.
   */
  router.post('/transfer', async (req, res) => {
    const senderId = getAuthenticatedUserId(req);
    if (!senderId) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const { receiverId, amountPoisha, idempotencyKey } = req.body || {};
    const amount = parsePositiveInteger(amountPoisha);

    if (!mongoose.isValidObjectId(receiverId)) {
      return res.status(400).json({ error: 'A valid receiverId is required.' });
    }
    if (!amount || amount > MAX_TRANSFER_POISHA) {
      return res.status(400).json({
        error: 'amountPoisha must be a positive integer within the transfer limit.'
      });
    }
    if (String(receiverId) === String(senderId)) {
      return res.status(400).json({ error: 'You cannot transfer to your own wallet.' });
    }
    if (
      typeof idempotencyKey !== 'string' ||
      idempotencyKey.trim().length < 12 ||
      idempotencyKey.trim().length > 128
    ) {
      return res.status(400).json({
        error: 'A client-generated idempotencyKey (12-128 characters) is required.'
      });
    }

    const key = idempotencyKey.trim();

    // A replay returns the original result; it never performs a second debit.
    try {
      const previous = await Transaction.findOne({ idempotencyKey: key });
      if (previous) {
        if (String(previous.sender) !== String(senderId)) {
          return res.status(409).json({ error: 'Idempotency key already used.' });
        }
        return res.status(200).json({
          message: 'This transfer was already processed.',
          transaction: {
            reference: previous.reference,
            status: previous.status,
            amountPoisha: previous.amountPoisha,
            currency: previous.currency
          }
        });
      }
    } catch (error) {
      req.log?.error?.({ err: error }, 'idempotency lookup failed');
      return res.status(500).json({ error: 'Unable to process transfer.' });
    }

    const session = await mongoose.startSession();

    try {
      let result;

      await session.withTransaction(async () => {
        const sender = await User.findOne({
          _id: senderId,
          accountStatus: 'active'
        }).session(session);

        const receiver = await User.findOne({
          _id: receiverId,
          accountStatus: 'active'
        }).session(session);

        if (!sender || !receiver) {
          const error = new Error('SENDER_OR_RECEIVER_NOT_ACTIVE');
          error.statusCode = 404;
          throw error;
        }

        // Conditional debit prevents the balance from becoming negative.
        const debit = await User.updateOne(
          {
            _id: senderId,
            accountStatus: 'active',
            walletBalancePoisha: { $gte: amount }
          },
          { $inc: { walletBalancePoisha: -amount } },
          { session, runValidators: true }
        );

        if (debit.modifiedCount !== 1) {
          const error = new Error('INSUFFICIENT_BALANCE');
          error.statusCode = 409;
          throw error;
        }

        const credit = await User.updateOne(
          { _id: receiverId, accountStatus: 'active' },
          { $inc: { walletBalancePoisha: amount } },
          { session, runValidators: true }
        );

        if (credit.modifiedCount !== 1) {
          const error = new Error('RECEIVER_NOT_ACTIVE');
          error.statusCode = 404;
          throw error;
        }

        const [transaction] = await Transaction.create([{
          sender: senderId,
          receiver: receiverId,
          amountPoisha: amount,
          currency: 'BDT',
          status: 'success',
          reference: makeReference(),
          idempotencyKey: key,
          description: 'Internal SCT HelpChain wallet transfer',
          completedAt: new Date()
        }], { session });

        result = transaction;
      });

      return res.status(201).json({
        message: 'Internal wallet transfer completed.',
        transaction: {
          reference: result.reference,
          status: result.status,
          amountPoisha: result.amountPoisha,
          currency: result.currency,
          completedAt: result.completedAt
        }
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        // A concurrent retry may have won the unique idempotency-key race.
        const existing = await Transaction.findOne({ idempotencyKey: key });
        if (existing && String(existing.sender) === String(senderId)) {
          return res.status(200).json({
            message: 'This transfer was already processed.',
            transaction: {
              reference: existing.reference,
              status: existing.status,
              amountPoisha: existing.amountPoisha,
              currency: existing.currency
            }
          });
        }
        return res.status(409).json({ error: 'Idempotency key already used.' });
      }

      if (error.statusCode === 404) {
        return res.status(404).json({ error: 'Sender or receiver account is not active.' });
      }
      if (error.message === 'INSUFFICIENT_BALANCE') {
        return res.status(409).json({ error: 'Insufficient wallet balance.' });
      }

      req.log?.error?.({ err: error }, 'wallet transfer failed');
      return res.status(500).json({
        error: 'Transfer failed. No successful transfer should be assumed.'
      });
    } finally {
      await session.endSession();
    }
  });

  /**
   * GET /api/wallet/transactions?limit=20
   * Shows only transactions belonging to the authenticated user.
   */
  router.get('/transactions', async (req, res) => {
    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) {
        return res.status(401).json({ error: 'Authentication required.' });
      }

      const requestedLimit = Number.parseInt(req.query.limit, 10);
      const limit = Number.isInteger(requestedLimit)
        ? Math.min(Math.max(requestedLimit, 1), 100)
        : 20;

      const transactions = await Transaction.find({
        $or: [{ sender: userId }, { receiver: userId }]
      })
        .sort({ createdAt: -1 })
        .limit(limit)
        .select('sender receiver amountPoisha currency status reference description createdAt completedAt')
        .lean();

      return res.json({ transactions });
    } catch (error) {
      req.log?.error?.({ err: error }, 'wallet transaction history failed');
      return res.status(500).json({ error: 'Unable to retrieve transactions.' });
    }
  });

  return router;
}

module.exports = { createWalletRouter };
"""
path = Path("/mnt/data/walletRoutes.js")
path.write_text(content, encoding="utf-8")
print(f"Created {path} ({path.stat().st_size} bytes)")
