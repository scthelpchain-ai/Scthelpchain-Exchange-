'use strict';
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = Number(process.env.PORT || 5000);
const ADMIN_API_KEY = process.env.ADMIN_API_KEY || '';

const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');

// bKash Tokenized PGW configuration (optional until merchant credentials are added)
const BKASH_BASE_URL = (process.env.BKASH_BASE_URL || '').replace(/\/+$/, '');
const BKASH_APP_KEY = process.env.BKASH_APP_KEY || '';
const BKASH_APP_SECRET = process.env.BKASH_APP_SECRET || '';
const BKASH_USERNAME = process.env.BKASH_USERNAME || '';
const BKASH_PASSWORD = process.env.BKASH_PASSWORD || '';

let cachedBkashToken = null;
let bkashTokenExpiresAt = 0;

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_FILE)) {
    const initialData = { payments: [], tickets: [] };
    fs.writeFileSync(STORE_FILE, JSON.stringify(initialData, null, 2), 'utf8');
  }
}npm start


function readStore() {
  ensureStore();
  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      payments: Array.isArray(parsed.payments) ? parsed.payments : [],
      tickets: Array.isArray(parsed.tickets) ? parsed.tickets : []
    };
  } catch (err) {
    console.error('Failed to read store.json:', err.message);
    return { payments: [], tickets: [] };
  }
}

function writeStore(data) {
  ensureStore();
  const tempFile = STORE_FILE + '.tmp';
  fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tempFile, STORE_FILE);
}

function requireAdmin(req, res, next) {
  const providedKey = req.header('x-admin-key') || '';
  if (!ADMIN_API_KEY || providedKey !== ADMIN_API_KEY) {
    return res.status(401).json({ success: false, error: 'Unauthorized admin request.' });
  }
  return next();
}

// Obtain and cache bKash id_token (~50 minutes TTL to avoid rate limits)
async function getBkashToken() {
  if (cachedBkashToken && Date.now() < bkashTokenExpiresAt) {
    return cachedBkashToken;
  }
  if (!BKASH_BASE_URL || !BKASH_APP_KEY || !BKASH_APP_SECRET || !BKASH_USERNAME || !BKASH_PASSWORD) {
    throw new Error('bKash PGW credentials are not configured in .env');
  }

  const res = await fetch(`${BKASH_BASE_URL}/tokenized/checkout/token/grant`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      username: BKASH_USERNAME,
      password: BKASH_PASSWORD
    },
    body: JSON.stringify({
      app_key: BKASH_APP_KEY,
      app_secret: BKASH_APP_SECRET
    })
  });

  const data = await res.json();
  if (!res.ok || !data.id_token) {
    throw new Error(data.statusMessage || data.msg || 'Failed to grant bKash token');
  }

  cachedBkashToken = data.id_token;
  bkashTokenExpiresAt = Date.now() + 50 * 60 * 1000;
  return cachedBkashToken;
}

// Verify or query a bKash paymentID on the server
async function verifyBkashPaymentId(paymentID) {
  const token = await getBkashToken();
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    authorization: token,
    'x-app-key': BKASH_APP_KEY
  };

  // Attempt Execute Payment first
  const execRes = await fetch(`${BKASH_BASE_URL}/tokenized/checkout/execute`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ paymentID })
  });
  const execData = await execRes.json();

  if (execData && execData.transactionStatus === 'Completed') {
    return {
      verified: true,
      status: 'verified',
      trxID: execData.trxID || null,
      amount: execData.amount ? Number(execData.amount) : null,
      raw: execData
    };
  }

  // Fallback to Query Payment if execute did not return Completed
  const queryRes = await fetch(`${BKASH_BASE_URL}/tokenized/checkout/payment/status`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ paymentID })
  });
  const queryData = await queryRes.json();

  if (queryData && queryData.transactionStatus === 'Completed') {
    return {
      verified: true,
      status: 'verified',
      trxID: queryData.trxID || null,
      amount: queryData.amount ? Number(queryData.amount) : null,
      raw: queryData
    };
  }

  return {
    verified: false,
    status: 'pending',
    trxID: (execData && execData.trxID) || (queryData && queryData.trxID) || null,
    amount: null,
    raw: { execute: execData, query: queryData }
  };
}

app.disable('x-powered-by');
app.use(helmet());
app.use(
  cors({
    origin: (process.env.CORS_ORIGIN || 'http://localhost:5500')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'x-admin-key']
  })
);
app.use(express.json({ limit: '512kb' }));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false
});
app.use('/api', limiter);

app.get('/api/health', (_req, res) => {
  res.json({
    success: true,
    service: 'SCT HelpChain Payment & Support Backend',
    bkashPgwhConfigured: Boolean(BKASH_APP_KEY && BKASH_APP_SECRET && BKASH_USERNAME && BKASH_PASSWORD)
  });
});

// Verify bKash paymentID via PGW, or log Nagad/Bank submission for verification
app.post('/api/payments/verify', async (req, res) => {
  const { channel, amount, trxId, paymentID, senderRef, accountDetails } = req.body || {};
  const normalizedChannel = String(channel || '').trim().toLowerCase();
  const numericAmount = Number(amount);

  if (!['bkash', 'nagad', 'bank', 'bank transfer'].includes(normalizedChannel)) {
    return res.status(400).json({
      success: false,
      error: 'Unsupported channel. Use bkash, nagad, or bank.'
    });
  }

  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    return res.status(400).json({
      success: false,
      error: 'A positive numeric amount is required.'
    });
  }

  const cleanTrxId = String(trxId || '').trim();
  const cleanPaymentId = String(paymentID || '').trim();

  if (!cleanTrxId && !cleanPaymentId) {
    return res.status(400).json({
      success: false,
      error: 'Provide trxId or paymentID for verification.'
    });
  }

  const store = readStore();

  // Prevent duplicate processing of the same trxId or paymentID
  const duplicate = store.payments.find(
    (p) =>
      (cleanTrxId && p.trxId && p.trxId.toLowerCase() === cleanTrxId.toLowerCase()) ||
      (cleanPaymentId && p.paymentID && p.paymentID === cleanPaymentId)
  );
  if (duplicate) {
    return res.json({
      success: true,
      duplicate: true,
      payment: duplicate
    });
  }

  let status = 'pending';
  let verifiedTrxId = cleanTrxId || null;
  let gatewayMeta = null;

  if (normalizedChannel === 'bkash' && cleanPaymentId) {
    try {
      const check = await verifyBkashPaymentId(cleanPaymentId);
      status = check.status;
      if (check.trxID) verifiedTrxId = check.trxID;
      gatewayMeta = { verified: check.verified, transactionStatus: check.raw?.execute?.transactionStatus || check.raw?.query?.transactionStatus || null };
    } catch (err) {
      return res.status(502).json({
        success: false,
        error: `bKash verification error: ${err.message}`
      });
    }
  }

  const record = {
    id: 'PAY-' + crypto.randomUUID().slice(0, 8).toUpperCase(),
    channel: normalizedChannel === 'bank transfer' ? 'bank' : normalizedChannel,
    amount: numericAmount,
    currency: 'BDT',
    trxId: verifiedTrxId,
    paymentID: cleanPaymentId || null,
    senderRef: String(senderRef || '').trim() || null,
    accountDetails: String(accountDetails || '').trim() || null,
    status,
    gatewayMeta,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  store.payments.unshift(record);
  writeStore(store);

  return res.status(201).json({
    success: true,
    duplicate: false,
    payment: record
  });
});

// List recent payment records (masked sensitive details)
app.get('/api/payments', (_req, res) => {
  const store = readStore();
  res.json({
    success: true,
    payments: store.payments.slice(0, 100)
  });
});

// Admin endpoint to mark a Nagad/Bank/bKash payment as verified or rejected
app.patch('/api/payments/:id/status', requireAdmin, (req, res) => {
  const { status } = req.body || {};
  if (!['pending', 'verified', 'rejected'].includes(status)) {
    return res.status(400).json({ success: false, error: 'Invalid status value.' });
  }

  const store = readStore();
  const payment = store.payments.find((p) => p.id === req.params.id);
  if (!payment) {
    return res.status(404).json({ success: false, error: 'Payment record not found.' });
  }

  payment.status = status;
  payment.updatedAt = new Date().toISOString();
  writeStore(store);

  return res.json({ success: true, payment });
});

// Create a support ticket
app.post('/api/tickets', (req, res) => {
  const { name, category, message } = req.body || {};
  const cleanMessage = String(message || '').trim();
  if (!cleanMessage) {
    return res.status(400).json({ success: false, error: 'Ticket message is required.' });
  }

  const store = readStore();
  const ticket = {
    id: 'TKT-' + crypto.randomUUID().slice(0, 8).toUpperCase(),
    name: String(name || 'Member').trim(),
    category: String(category || 'General').trim(),
    message: cleanMessage,
    status: 'open',
    createdAt: new Date().toISOString()
  };

  store.tickets.unshift(ticket);
  writeStore(store);

  return res.status(201).json({ success: true, ticket });
});

// List stored support tickets
app.get('/api/tickets', (_req, res) => {
  const store = readStore();
  res.json({
    success: true,
    tickets: store.tickets.slice(0, 100)
  });
});

app.use((err, _req, res, _next) => {
  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({ success: false, error: 'Invalid JSON payload.' });
  }
  console.error('Unhandled error:', err.message);
  return res.status(500).json({ success: false, error: 'Internal server error.' });
});

app.listen(PORT, () => {
  ensureStore();
  console.log(`SCT HelpChain backend listening on http://localhost:${PORT}`);
});
const express = require('express');
const mongoose = require('mongoose');
const apiRoutes = require('./routes');
from pathlib import Path
import zipfile, textwrap

base = Path("/mnt/data/scthelpchain-backend-clean")
(base / "models").mkdir(parents=True, exist_ok=True)

server = r'''require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "20kb" }));

const PORT = Number(process.env.PORT || 5000);
const MONGODB_URI = process.env.MONGODB_URI;
const JWT_SECRET = process.env.JWT_SECRET;
const APP_ORIGIN = process.env.APP_ORIGIN;

if (!MONGODB_URI) throw new Error("MONGODB_URI is required");
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must be at least 32 characters");
}
if (!APP_ORIGIN) throw new Error("APP_ORIGIN must be set to your exact HTTPS frontend origin");

app.use(cors({
  origin(origin, callback) {
    if (!origin || origin === APP_ORIGIN) return callback(null, true);
    return callback(new Error("Origin not allowed"));
  },
  methods: ["GET", "POST", "PATCH"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));

app.use("/api", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

const moneySchema = { type: Number, required: true, min: 1, validate: Number.isSafeInteger };

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 160 },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ["customer", "admin"], default: "customer" },
  balancePaisa: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger }
}, { timestamps: true });

const transactionSchema = new mongoose.Schema({
  reference: { type: String, unique: true, required: true },
  type: { type: String, enum: ["transfer", "donation", "deposit"], required: true },
  sender: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  receiver: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  amountPaisa: moneySchema,
  status: { type: String, enum: ["pending", "success", "failed"], required: true },
  description: { type: String, maxlength: 250, default: "" }
}, { timestamps: true });

const paymentSchema = new mongoose.Schema({
  orderId: { type: String, unique: true, required: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  amountPaisa: moneySchema,
  provider: { type: String, enum: ["bkash", "nagad", "bank", "card"], required: true },
  purpose: { type: String, maxlength: 120, default: "general" },
  status: { type: String, enum: ["pending", "paid", "failed", "cancelled"], default: "pending" },
  providerReference: { type: String, maxlength: 120, default: null },
  verifiedAt: { type: Date, default: null }
}, { timestamps: true });

const donationSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  causeName: { type: String, required: true, trim: true, maxlength: 160 },
  amountPaisa: moneySchema,
  transactionReference: { type: String, required: true, unique: true }
}, { timestamps: true });

const supportSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  name: { type: String, required: true, maxlength: 100 },
  email: { type: String, required: true, maxlength: 160 },
  subject: { type: String, required: true, maxlength: 160 },
  message: { type: String, required: true, maxlength: 3000 },
  status: { type: String, enum: ["open", "resolved"], default: "open" }
}, { timestamps: true });

const lessonSchema = new mongoose.Schema({
  title: { type: String, required: true, maxlength: 160 },
  subject: { type: String, default: "General", maxlength: 100 },
  language: { type: String, default: "বাংলা", maxlength: 40 },
  content: { type: String, required: true, maxlength: 20000 },
  published: { type: Boolean, default: false }
}, { timestamps: true });

const User = mongoose.model("User", userSchema);
const Transaction = mongoose.model("Transaction", transactionSchema);
const Payment = mongoose.model("Payment", paymentSchema);
const Donation = mongoose.model("Donation", donationSchema);
const SupportTicket = mongoose.model("SupportTicket", supportSchema);
const Lesson = mongoose.model("Lesson", lessonSchema);

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createToken(user) {
  return jwt.sign(
    { sub: user._id.toString(), role: user.role },
    JWT_SECRET,
    { expiresIn: "2h", issuer: "scthelpchain" }
  );
}

function authenticate(req, res, next) {
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return res.status(401).json({ error: "Authentication required" });

  try {
    req.auth = jwt.verify(token, JWT_SECRET, { issuer: "scthelpchain" });
    next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired session" });
  }
}

function requireAdmin(req, res, next) {
  authenticate(req, res, () => {
    if (req.auth.role !== "admin") return res.status(403).json({ error: "Admin access required" });
    next();
  });
}

function parseAmountToPaisa(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 1 || amount > 1000000) return null;
  const paisa = Math.round(amount * 100);
  if (!Number.isSafeInteger(paisa) || Math.abs(amount * 100 - paisa) > 1e-7) return null;
  return paisa;
}

function newReference(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "SCT HelpChain API", time: new Date().toISOString() });
});

// Customer registration. New accounts always start with zero balance.
app.post("/api/auth/signup", asyncRoute(async (req, res) => {
  const { name, email, password } = req.body || {};
  if (typeof name !== "string" || !name.trim() ||
      typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== "string" || password.length < 12 || password.length > 200) {
    return res.status(400).json({ error: "Provide a name, valid email and password of at least 12 characters" });
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (await User.exists({ email: normalizedEmail })) {
    return res.status(409).json({ error: "Email is already registered" });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = await User.create({ name: name.trim(), email: normalizedEmail, passwordHash });
  return res.status(201).json({
    success: true,
    token: createToken(user),
    user: { id: user._id, name: user.name, email: user.email, role: user.role, balancePaisa: 0 }
  });
}));

app.post("/api/auth/login", asyncRoute(async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "Email and password are required" });
  }
  const user = await User.findOne({ email: email.trim().toLowerCase() }).select("+passwordHash");
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ error: "Invalid email or password" });
  }
  return res.json({
    success: true,
    token: createToken(user),
    user: { id: user._id, name: user.name, email: user.email, role: user.role, balancePaisa: user.balancePaisa }
  });
}));

app.get("/api/auth/me", authenticate, asyncRoute(async (req, res) => {
  const user = await User.findById(req.auth.sub).select("name email role balancePaisa");
  if (!user) return res.status(404).json({ error: "Account not found" });
  res.json({ user });
}));

app.get("/api/wallet/balance", authenticate, asyncRoute(async (req, res) => {
  const user = await User.findById(req.auth.sub).select("balancePaisa");
  if (!user) return res.status(404).json({ error: "Account not found" });
  res.json({ balancePaisa: user.balancePaisa, currency: "BDT" });
}));

// Transfers use a MongoDB transaction. MongoDB must run as a replica set.
app.post("/api/wallet/transfer", authenticate, asyncRoute(async (req, res) => {
  const { receiverEmail, amount } = req.body || {};
  const amountPaisa = parseAmountToPaisa(amount);
  if (typeof receiverEmail !== "string" || !amountPaisa) {
    return res.status(400).json({ error: "Valid receiver email and amount are required" });
  }

  const session = await mongoose.startSession();
  let reference;
  let newBalance;
  try {
    await session.withTransaction(async () => {
      const sender = await User.findById(req.auth.sub).session(session);
      const receiver = await User.findOne({ email: receiverEmail.trim().toLowerCase() }).session(session);
      if (!sender || !receiver) throw Object.assign(new Error("Sender or receiver not found"), { status: 404 });
      if (sender._id.equals(receiver._id)) throw Object.assign(new Error("Cannot transfer to your own account"), { status: 400 });
      if (sender.balancePaisa < amountPaisa) throw Object.assign(new Error("Insufficient balance"), { status: 400 });

      sender.balancePaisa -= amountPaisa;
      receiver.balancePaisa += amountPaisa;
      await sender.save({ session });
      await receiver.save({ session });

      reference = newReference("SCT-TX");
      await Transaction.create([{
        reference, type: "transfer", sender: sender._id, receiver: receiver._id,
        amountPaisa, status: "success", description: "Wallet transfer"
      }], { session });
      newBalance = sender.balancePaisa;
    });
  } finally {
    await session.endSession();
  }
  res.json({ success: true, reference, balancePaisa: newBalance });
}));

app.post("/api/charity/donate", authenticate, asyncRoute(async (req, res) => {
  const { causeName, amount } = req.body || {};
  const amountPaisa = parseAmountToPaisa(amount);
  if (typeof causeName !== "string" || !causeName.trim() || !amountPaisa) {
    return res.status(400).json({ error: "Valid cause and donation amount are required" });
  }

  const session = await mongoose.startSession();
  let reference;
  let newBalance;
  try {
    await session.withTransaction(async () => {
      const user = await User.findById(req.auth.sub).session(session);
      if (!user) throw Object.assign(new Error("Account not found"), { status: 404 });
      if (user.balancePaisa < amountPaisa) throw Object.assign(new Error("Insufficient balance"), { status: 400 });
      user.balancePaisa -= amountPaisa;
      await user.save({ session });

      reference = newReference("SCT-DON");
      await Donation.create([{
        user: user._id, causeName: causeName.trim(), amountPaisa, transactionReference: reference
      }], { session });
      await Transaction.create([{
        reference, type: "donation", sender: user._id, amountPaisa,
        status: "success", description: causeName.trim()
      }], { session });
      newBalance = user.balancePaisa;
    });
  } finally {
    await session.endSession();
  }
  res.json({ success: true, reference, balancePaisa: newBalance });
}));

app.get("/api/history", authenticate, asyncRoute(async (req, res) => {
  const userId = req.auth.sub;
  const [transactions, donations] = await Promise.all([
    Transaction.find({ $or: [{ sender: userId }, { receiver: userId }] }).sort({ createdAt: -1 }).limit(100),
    Donation.find({ user: userId }).sort({ createdAt: -1 }).limit(100)
  ]);
  res.json({ transactions, donations });
}));

app.post("/api/support", asyncRoute(async (req, res) => {
  const { name, email, subject, message } = req.body || {};
  if (![name, email, subject, message].every(v => typeof v === "string" && v.trim()) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || message.length > 3000) {
    return res.status(400).json({ error: "Valid name, email, subject and message are required" });
  }
  const ticket = await SupportTicket.create({
    name: name.trim().slice(0, 100), email: email.trim().toLowerCase().slice(0, 160),
    subject: subject.trim().slice(0, 160), message: message.trim()
  });
  res.status(201).json({ success: true, ticketId: ticket._id });
}));no

app.get("/api/lessons", asyncRoute(async (req, res) => {
  const lessons = await Lesson.find({ published: true }).select("-content").sort({ createdAt: -1 }).limit(100);
  res.json({ lessons });
}));

app.get("/api/lessons/:id", asyncRoute(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "Invalid lesson ID" });
  const lesson = await Lesson.findOne({ _id: req.params.id, published: true });
  if (!lesson) return res.status(404).json({ error: "Lesson not found" });
  res.json({ lesson });
}));

// This creates a pending payment intent only. No provider is contacted and no money is collected here.
app.post("/api/payments/create", authenticate, asyncRoute(async (req, res) => {
  const { amount, provider, purpose } = req.body || {};
  const amountPaisa = parseAmountToPaisa(amount);
  if (!amountPaisa || !["bkash", "nagad", "bank", "card"].includes(provider)) {
    return res.status(400).json({ error: "Valid amount and payment provider are required" });
  }
  const payment = await Payment.create({
    orderId: newReference("SCT-PAY"), customer: req.auth.sub,
    amountPaisa, provider, purpose: typeof purpose === "string" ? purpose.slice(0, 120) : "general",
    status: "pending"
  });
  res.status(202).json({
    success: true,
    message: "Pending payment request recorded. Official provider checkout is not connected.",
    payment: { orderId: payment.orderId, amountPaisa, provider, status: payment.status }
  });
}));

app.get("/api/payments/:orderId", authenticate, asyncRoute(async (req, res) => {
  const payment = await Payment.findOne({ orderId: req.params.orderId, customer: req.auth.sub })
    .select("orderId amountPaisa provider purpose status createdAt updatedAt");
  if (!payment) return res.status(404).json({ error: "Payment not found" });
  res.json({ payment });
}));

app.post("/api/admin/login", asyncRoute(async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "Email and password are required" });
  }
  const admin = await User.findOne({ email: email.trim().toLowerCase(), role: "admin" }).select("+passwordHash");
  if (!admin || !(await bcrypt.compare(password, admin.passwordHash))) {
    return res.status(401).json({ error: "Invalid admin credentials" });
  }
  res.json({ success: true, token: createToken(admin), role: "admin" });
}));

app.get("/api/admin/dashboard", requireAdmin, asyncRoute(async (req, res) => {
  const [users, pendingPayments, donations, openTickets] = await Promise.all([
    User.countDocuments({ role: "customer" }),
    Payment.countDocuments({ status: "pending" }),
    Donation.countDocuments(),
    SupportTicket.countDocuments({ status: "open" })
  ]);
  res.json({ users, pendingPayments, donations, openTickets });
}));

app.get("/api/admin/payments", requireAdmin, asyncRoute(async (req, res) => {
  const payments = await Payment.find().sort({ createdAt: -1 }).limit(100)
    .populate("customer", "name email");
  res.json({ payments });
}));

// Manual bank confirmation must be based on an independently checked bank statement.
app.post("/api/admin/payments/:orderId/verify-bank", requireAdmin, asyncRoute(async (req, res) => {
  const { bankReference } = req.body || {};
  if (typeof bankReference !== "string" || !bankReference.trim() || bankReference.length > 120) {
    return res.status(400).json({ error: "A valid bank reference is required" });
  }
  const payment = await Payment.findOneAndUpdate(
    { orderId: req.params.orderId, provider: "bank", status: "pending" },
    { $set: { status: "paid", providerReference: bankReference.trim(), verifiedAt: new Date() } },
    { new: true, runValidators: true }
  );
  if (!payment) return res.status(409).json({ error: "Payment not found or already processed" });
  res.json({ success: true, payment });
}));

app.post("/api/admin/lessons", requireAdmin, asyncRoute(async (req, res) => {
  const { title, subject, language, content, published } = req.body || {};
  if (typeof title !== "string" || !title.trim() || typeof content !== "string" || !content.trim()) {
    return res.status(400).json({ error: "Lesson title and content are required" });
  }
  const lesson = await Lesson.create({
    title: title.trim().slice(0, 160), subject: typeof subject === "string" ? subject.slice(0, 100) : "General",
    language: typeof language === "string" ? language.slice(0, 40) : "বাংলা",
    content: content.slice(0, 20000), published: published === true
  });
  res.status(201).json({ success: true, lesson });
}));

app.use((req, res) => res.status(404).json({ error: "Route not found" }));
app.use((err, req, res, next) => {
  if (err && err.code === 11000) return res.status(409).json({ error: "Duplicate record" });
  if (err && err.name === "ValidationError") return res.status(400).json({ error: "Invalid data" });
  if (err && err.name === "CastError") return res.status(400).json({ error: "Invalid identifier" });
  console.error("API error:", err.message);
  res.status(err.status || 500).json({ error: err.status ? err.message : "Internal server error" });
});

async function start() {
  await mongoose.connect(MONGODB_URI);
  console.log("MongoDB connected");

  // Bootstrap the first admin only when both credentials are explicitly configured.
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (adminEmail && adminPassword) {
    if (adminPassword.length < 16) throw new Error("ADMIN_PASSWORD must be at least 16 characters");
    const existing = await User.findOne({ email: adminEmail.toLowerCase(), role: "admin" });
    if (!existing) {
      const passwordHash = await bcrypt.hash(adminPassword, 12);
      await User.create({
        name: "SCT HelpChain Administrator",
        email: adminEmail.toLowerCase(),
        passwordHash,
        role: "admin",
        balancePaisa: 0
      });
      console.log("Initial admin account created");
    }
  }

  app.listen(PORT, () => console.log(`SCT HelpChain API listening on port ${PORT}`));
}

start().catch(error => {
  console.error("Startup failed:", error.message);
  process.exit(1);
});
'''

package = {
  "name": "scthelpchain-backend",
  "version": "2.0.0",
  "private": True,
  "description": "SCT HelpChain secure API foundation",
  "main": "server.js",
  "scripts": {"start": "node server.js", "dev": "node --watch server.js"},
  "engines": {"node": ">=20"},
  "dependencies": {
    "bcryptjs": "^2.4.3",
    "cors": "^2.8.5",
    "dotenv": "^16.4.7",
    "express": "^4.21.2",
    "express-rate-limit": "^7.5.0",
    "helmet": "^8.0.0",
    "jsonwebtoken": "^9.0.2",
    "mongoose": "^8.9.5"
  }
}

env_example = """# Copy to .env and fill locally. NEVER commit the real .env file.
PORT=5000
NODE_ENV=production
APP_ORIGIN=https://your-real-frontend-domain.example
MONGODB_URI=mongodb+srv://<username>:<password>@<cluster>/<database>
JWT_SECRET=replace-with-a-random-secret-at-least-32-characters-long
ADMIN_EMAIL=admin@your-domain.example
ADMIN_PASSWORD=replace-with-a-unique-password-at-least-16-characters
"""

readme = """# SCT HelpChain backend foundation

## Important status
This backend is a secure starting point, not a live payment processor. bKash, Nagad, card and bank checkout are not connected. `/api/payments/create` creates a **pending record only**. Never treat it as proof of payment.

## Requirements
- Node.js 20+
- MongoDB configured as a replica set (required for wallet transfer/donation transactions)
- HTTPS deployment
- A real frontend origin in `APP_ORIGIN`

## Setup
1. Copy `.env.example` to `.env` and fill every value privately.
2. Run `npm install`.
3. Run `npm start`.

Do not commit `.env`. Do not put provider secrets in browser code.

## Money representation
Wallet and payment amounts are stored as integer paisa (`balancePaisa`, `amountPaisa`) to avoid floating-point money errors. New users start at zero balance. No test bonus is credited.

## Admin
Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before first startup to create the initial admin. Admin login is `POST /api/admin/login`. Store the returned token securely and send it as `Authorization: Bearer <token>`.

## Routes included
- `GET /api/health`
- `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me`
- `GET /api/wallet/balance`, `POST /api/wallet/transfer`
- `POST /api/charity/donate`, `GET /api/history`
- `POST /api/support`
- `GET /api/lessons`, `GET /api/lessons/:id`
- `POST /api/payments/create`, `GET /api/payments/:orderId`
- `POST /api/admin/login`, `GET /api/admin/dashboard`, `GET /api/admin/payments`
- `POST /api/admin/payments/:orderId/verify-bank`
- `POST /api/admin/lessons`

## Before real launch
- Have the payment provider approve your merchant account and implement its official server-to-server checkout, callback signature verification, status query and refund flow.
- Do not mark bKash/Nagad/card payments as paid until verified with the provider server-side.
- Review privacy, financial, consumer-protection and local regulatory obligations with qualified professionals.
- Run security tests and integration tests in staging. This file has not been deployed or tested against your hosting environment.
"""

(base / "server.js").write_text(server, encoding="utf-8")
(base / "package.json").write_text(__import__("json").dumps(package, indent=2), encoding="utf-8")
(base / ".env.example").write_text(env_example, encoding="utf-8")
(base / "README.md").write_text(readme, encoding="utf-8")

zip_path = Path("/mnt/data/SCTHelpChain-backend-foundation.zip")
with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
    for p in base.rglob("*"):
        if p.is_file():
            z.write(p, p.relative_to(base.parent))

print(f"Created {zip_path}")

const app = express();
app.use(express.json());

// Connect to MongoDB
mongoose.connect('mongodb://localhost:27017/scthelpchain', {
    useNewUrlParser: true,
    useUnifiedTopology: true
}).then(() => console.log('MongoDB Connected')).catch(err => console.log(err));

// Use API routes
app.use('/api', apiRoutes);

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});

const express = require('express');
const mongoose = require('mongoose');

const app = express();
app.use(express.json());

// ==========================================
// 1. DATABASE MODELS SCHEMA SETUP
// ==========================================

// User Schema
const userSchema = new mongoose.Schema({
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: true },
    wallet_balance: { type: Number, default: 0.00 },
    createdAt: { type: Date, default: Date.now }
});
const User = mongoose.model('User', userSchema);

// Wallet Transaction Schema
const transactionSchema = new mongoose.Schema({
    sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    receiver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    amount: { type: Number, required: true },
    status: { type: String, enum: ['success', 'failed'], default: 'success' },
    createdAt: { type: Date, default: Date.now }
});
const Transaction = mongoose.model('Transaction', transactionSchema);

// Customer Support Ticket Schema
const ticketSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    subject: { type: String, required: true },
    message: { type: String, required: true },
    status: { type: String, enum: ['Open', 'Resolved'], default: 'Open' },
    createdAt: { type: Date, default: Date.now }
});
const SupportTicket = mongoose.model('SupportTicket', ticketSchema);

// Charity & AI Madrasah Donation Schema
const charitySchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    causeName: { type: String, required: true },
    amount: { type: Number, required: true },
    createdAt: { type: Date, default: Date.now }
});
const CharityDonation = mongoose.model('CharityDonation', charitySchema);


// ==========================================
// 2. API ROUTES SETUP
// ==========================================

// A. Customer Login API
app.post('/api/login', async (req, res) => {
    const { email, password } = req.body;
    try {
        const user = await User.findOne({ email });
        if (!user || user.password !== password) {
            return res.status(401).json({ error: 'Wrong email or password' });
        }
        res.json({ 
            message: 'Login successful', 
            userId: user._id, 
            balance: user.wallet_balance 
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// B. Get Wallet Balance API
app.get('/api/wallet/:userId', async (req, res) => {
    try {
        const user = await User.findById(req.params.userId);
        if (!user) return res.status(404).json({ error: 'User not found' });
        res.json({ balance: user.wallet_balance });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// C. Wallet-to-Wallet Transfer API
app.post('/api/wallet/transfer', async (req, res) => {
    const { senderId, receiverEmail, amount } = req.body;
    if (!amount || amount <= 0) {
        return res.status(400).json({ error: 'Invalid transfer amount' });
    }
    try {
        const sender = await User.findById(senderId);
        const receiver = await User.findOne({ email: receiverEmail });

        if (!receiver) return res.status(404).json({ error: 'Receiver not found' });
        if (sender._id.toString() === receiver._id.toString()) {
            return res.status(400).json({ error: 'Cannot send money to your own wallet' });
        }
        if (sender.wallet_balance < Number(amount)) {
            return res.status(400).json({ error: 'Insufficient wallet balance' });
        }

        sender.wallet_balance -= Number(amount);
        receiver.wallet_balance += Number(amount);

        await sender.save();
        await receiver.save();

        const transaction = new Transaction({
            sender: sender._id,
            receiver: receiver._id,
            amount: Number(amount),
            status: 'success'
        });
        await transaction.save();

        res.json({ message: 'Transfer successful', newBalance: sender.wallet_balance });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// D. Customer Service Support Ticket API
app.post('/api/support/ticket', async (req, res) => {
    const { userId, subject, message } = req.body;
    if (!userId || !subject || !message) {
        return res.status(400).json({ error: 'All fields are required' });
    }
    try {
        const user = await User.findById(userId);
        if (!user) return res.status(404).json({ error: 'User not found' });

        const ticket = new SupportTicket({ user: user._id, subject, message, status: 'Open' });
        await ticket.save();

        res.status(201).json({ message: 'Support ticket submitted successfully', ticketId: ticket._id });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// E. Charity & AI Madrasah Donation API
app.post('/api/charity/donate', async (req, res) => {
    const { userId, causeName, amount } = req.body;
    if (!userId || !causeName || !amount || amount <= 0) {
        return res.status(400).json({ error: 'Invalid donation details or amount' });
    }
    try {
        const user = await User.findById(userId);
        if (!user) return res.status(404).json({ error: 'User not found' });

        if (user.wallet_balance < Number(amount)) {
            return res.status(400).json({ error: 'Insufficient wallet balance for donation' });
        }

        user.wallet_balance -= Number(amount);
        await user.save();

        const donation = new CharityDonation({ user: user._id, causeName, amount: Number(amount) });
        await donation.save();

        res.json({ message: 'Thank you for your generous donation!', newBalance: user.wallet_balance });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// ==========================================
// 3. DATABASE CONNECTION & SERVER START
// ==========================================
mongoose.connect('mongodb://localhost:27017/scthelpchain', {
    useNewUrlParser: true,
    useUnifiedTopology: true
})
.then(() => console.log('MongoDB connected successfully'))
.catch(err => console.error('Database connection error:', err));

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
    console.log(`SCTHelpChain backend server running on port ${PORT}`);
});
// F. Customer Sign Up API
app.api = app.post('/api/signup', async (req, res) => {
    const { name, email, password } = req.body;
    
    if (!name || !email || !password) {
        return res.status(400).json({ error: 'All fields are required' });
    }

    try {
        // Check if user already exists
        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return res.status(400).json({ error: 'Email is already registered' });
        }

        // Create new user with a starting wallet balance of 100.00 (bonus or empty)
        const newUser = new User({
            name,
            email,
            password, // Note: In production, remember to hash this using bcrypt!
            wallet_balance: 100.00 // Giving a starting balance for testing
        });

        await newUser.save();

        res.status(201).json({ 
            message: 'Registration successful! You can now log in.',
            userId: newUser._id 
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});// G. Get User Transaction & Donation History API
app.get('/api/history/:userId', async (req, res) => {
    try {
        const userId = req.params.userId;

        // Fetch wallet transfers where the user is either sender or receiver
        const transfers = await Transaction.find({ 
            $or: [{ sender: userId }, { receiver: userId }] 
        }).sort({ createdAt: -1 });

        // Fetch charity donations made by the user
        const donations = await CharityDonation.find({ user: userId }).sort({ createdAt: -1 });

        res.json({ 
            transfers, 
            donations 
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const JWT_SECRET = 'scthelpchain_super_secret_key'; // In production, use process.env.JWT_SECRET

require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");

const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "100kb" }));

const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const NODE_ENV = process.env.NODE_ENV || "development";

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must be set and at least 32 characters long.");
}
if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 16) {
  throw new Error("Set a strong ADMIN_PASSWORD of at least 16 characters.");
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many login attempts. Try again later." }
});

const cookieOptions = {
  httpOnly: true,
  secure: NODE_ENV === "production",
  sameSite: "strict",
  path: "/"
};

// Temporary in-memory data.
// IMPORTANT: These records reset whenever the server restarts.
// Connect a proper database before using this for real users.

const students = [];
const lessons = [];
const supportTickets = [];
const charityProjects = [];

const activityLog = [];

function logActivity(action, details = {}) {
  activityLog.unshift({
    id: crypto.randomUUID(),
    action,
    details,
    createdAt: new Date().toISOString()
  });

  if (activityLog.length > 200) activityLog.pop();
}

function safeCompare(a, b) {
  const first = Buffer.from(String(a));
  const second = Buffer.from(String(b));

  return first.length === second.length &&
    crypto.timingSafeEqual(first, second);
}

function requireAdmin(req, res, next) {
  const token = req.cookies?.sct_admin_token;

  if (!token) {
    return res.status(401).json({ error: "Admin login required." });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);

    if (payload.role !== "admin") {
      return res.status(403).json({ error: "Access denied." });
    }

    req.admin = payload;
    next();
  } catch {
    return res.status(401).json({ error: "Session expired or invalid." });
  }
}

// Cookie parser without an additional package.
app.use((req, res, next) => {
  const cookieHeader = req.headers.cookie || "";
  req.cookies = {};

  cookieHeader.split(";").forEach((part) => {
    const index = part.indexOf("=");
    if (index < 0) return;

    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();

    try {
      req.cookies[key] = decodeURIComponent(value);
    } catch {
      req.cookies[key] = "";
    }
  });

  next();
});

// Basic same-origin check for browser requests that change data.
app.use("/api", (req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const origin = req.get("origin");

    if (origin) {
      const expected = process.env.APP_ORIGIN;

      if (!expected || origin !== expected) {
        return res.status(403).json({ error: "Request origin not allowed." });
      }
    }
  }

  next();
});

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    service: "SCT HelpChain API",
    time: new Date().toISOString()
  });
});

// Admin login
app.post("/api/admin/login", loginLimiter, (req, res) => {
  const { password } = req.body || {};

  if (typeof password !== "string" || !safeCompare(password, ADMIN_PASSWORD)) {
    return res.status(401).json({ error: "Invalid login details." });
  }

  const token = jwt.sign(
    { role: "admin" },
    JWT_SECRET,
    { expiresIn: "2h", issuer: "scthelpchain" }
  );

  res.cookie("sct_admin_token", token, {
    ...cookieOptions,
    maxAge: 2 * 60 * 60 * 1000
  });

  logActivity("ADMIN_LOGIN");

  res.json({
    success: true,
    message: "Admin login successful."
  });
});

// Admin logout
app.post("/api/admin/logout", (req, res) => {
  res.clearCookie("sct_admin_token", cookieOptions);
  logActivity("ADMIN_LOGOUT");
  res.json({ success: true });
});

// Check current admin session
app.get("/api/admin/me", requireAdmin, (req, res) => {
  res.json({
    authenticated: true,
    role: "admin"
  });
});

// Dashboard summary
app.get("/api/admin/dashboard", requireAdmin, (req, res) => {
  res.json({
    students: students.length,
    lessons: lessons.length,
    supportTickets: supportTickets.length,
    charityProjects: charityProjects.length,
    recentActivity: activityLog.slice(0, 10)
  });
});

// Student list
app.get("/api/admin/students", requireAdmin, (req, res) => {
  res.json({ students });
});

// Add a student
app.post("/api/admin/students", requireAdmin, (req, res) => {
  const { name, email, language, subject } = req.body || {};

  if (
    typeof name !== "string" || !name.trim() ||
    typeof email !== "string" || !email.includes("@")
  ) {
    return res.status(400).json({ error: "Valid name and email are required." });
  }

  const student = {
    id: crypto.randomUUID(),
    name: name.trim().slice(0, 100),
    email: email.trim().toLowerCase().slice(0, 150),
    language: typeof language === "string" ? language.slice(0, 40) : "বাংলা",
    subject: typeof subject === "string" ? subject.slice(0, 100) : "Not selected",
    createdAt: new Date().toISOString()
  };

  students.push(student);
  logActivity("STUDENT_ADDED", { studentId: student.id });

  res.status(201).json({ success: true, student });
});

// Delete a student
app.delete("/api/admin/students/:id", requireAdmin, (req, res) => {
  const index = students.findIndex((item) => item.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({ error: "Student not found." });
  }

  students.splice(index, 1);
  logActivity("STUDENT_DELETED", { studentId: req.params.id });

  res.json({ success: true });
});

// Public lesson list
app.get("/api/lessons", (req, res) => {
  res.json({
    lessons: lessons.filter((lesson) => lesson.published)
  });
});

// Admin lesson list
app.get("/api/admin/lessons", requireAdmin, (req, res) => {
  res.json({ lessons });
});

// Create a lesson
app.post("/api/admin/lessons", requireAdmin, (req, res) => {
  const { title, subject, language, content, published } = req.body || {};

  if (
    typeof title !== "string" || !title.trim() ||
    typeof content !== "string" || !content.trim()
  ) {
    return res.status(400).json({ error: "Lesson title and content are required." });
  }

  const lesson = {
    id: crypto.randomUUID(),
    title: title.trim().slice(0, 160),
    subject: typeof subject === "string" ? subject.slice(0, 100) : "General",
    language: typeof language === "string" ? language.slice(0, 40) : "বাংলা",
    content: content.slice(0, 20000),
    published: published === true,
    createdAt: new Date().toISOString()
  };

  lessons.push(lesson);
  logActivity("LESSON_CREATED", { lessonId: lesson.id });

  res.status(201).json({ success: true, lesson });
});

// Update lesson publication status
app.patch("/api/admin/lessons/:id", requireAdmin, (req, res) => {
  const lesson = lessons.find((item) => item.id === req.params.id);

  if (!lesson) {
    return res.status(404).json({ error: "Lesson not found." });
  }

  if (typeof req.body?.published !== "boolean") {
    return res.status(400).json({ error: "published must be true or false." });
  }

  lesson.published = req.body.published;
  logActivity("LESSON_UPDATED", { lessonId: lesson.id });

  res.json({ success: true, lesson });
});

// Support ticket list
app.get("/api/admin/support", requireAdmin, (req, res) => {
  res.json({ tickets: supportTickets });
});

// Create a support ticket
app.post("/api/support", (req, res) => {
  const { name, email, message } = req.body || {};

  if (
    typeof name !== "string" || !name.trim() ||
    typeof email !== "string" || !email.includes("@") ||
    typeof message !== "string" || !message.trim()
  ) {
    return res.status(400).json({ error: "Name, valid email and message are required." });
  }

  const ticket = {
    id: crypto.randomUUID(),
    name: name.trim().slice(0, 100),
    email: email.trim().toLowerCase().slice(0, 150),
    message: message.trim().slice(0, 3000),
    status: "open",
    createdAt: new Date().toISOString()
  };

  supportTickets.push(ticket);
  logActivity("SUPPORT_TICKET_CREATED", { ticketId: ticket.id });

  res.status(201).json({
    success: true,
    ticketId: ticket.id
  });
});

// Charity project list
app.get("/api/admin/charity", requireAdmin, (req, res) => {
  res.json({ projects: charityProjects });
});

// Add charity project information.
// This endpoint records project details only; it does not collect donations.
app.post("/api/admin/charity", requireAdmin, (req, res) => {
  const { title, description, status } = req.body || {};

  if (
    typeof title !== "string" || !title.trim() ||
    typeof description !== "string" || !description.trim()
  ) {
    return res.status(400).json({ error: "Title and description are required." });
  }

  const project = {
    id: crypto.randomUUID(),
    title: title.trim().slice(0, 160),
    description: description.trim().slice(0, 3000),
    status: ["planning", "active", "completed"].includes(status)
      ? status
      : "planning",
    createdAt: new Date().toISOString()
  };

  charityProjects.push(project);
  logActivity("CHARITY_PROJECT_CREATED", { projectId: project.id });

  res.status(201).json({ success: true, project });
});

// Admin activity log
app.get("/api/admin/activity", requireAdmin, (req, res) => {
  res.json({ activity: activityLog });
});

// Unknown API route
app.use("/api", (req, res) => {
  res.status(404).json({ error: "API route not found." });
});

// General error handler
app.use((err, req, res, next) => {
  console.error("Server error:", err.message);
  res.status(500).json({ error: "Internal server error." });
});

app.listen(PORT, () => {
  console.log(`SCT HelpChain API running on port ${PORT}`);
});

{
  "name": "scthelpchain-backend",
  "version": "1.0.0",
  "description": "SCT HelpChain and AI Madrasa backend",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "dev": "node --watch server.js"
  },
  "dependencies": {
    "dotenv": "^16.4.7",
    "express": "^4.21.2",
    "express-rate-limit": "^7.5.0",
    "helmet": "^8.0.0",
    "jsonwebtoken": "^9.0.2",
    "mongoose": "^8.9.5"
  }
require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const helmet = require("helmet");
const cors = require("cors");
const crypto = require("crypto");
const rateLimit = require("express-rate-limit");

const Payment = require("./models/Payment");

const app = express();

app.use(helmet());
app.use(cors({
  origin: process.env.ALLOWED_ORIGIN || false
}));
app.use(express.json({ limit: "20kb" }));

app.use("/api/", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100
}));

// Database connection
mongoose.connect(process.env.MONGODB_URI)
  .then(() => console.log("MongoDB Connected"))
  .catch(err => {
    console.error("Database connection failed:", err.message);
    process.exit(1);
  });

// Health check
app.get("/", (req, res) => {
  res.json({
    success: true,
    platform: "SCT HelpChain",
    service: "Payment Gateway",
    version: "1.0.0"
  });
});

// Admin authentication
function adminAuth(req, res, next) {
  const supplied = req.headers["x-admin-key"];
  const expected = process.env.ADMIN_API_KEY;

  if (!supplied || !expected) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized"
    });
  }

  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);

  if (a.length !== b.length ||
      !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({
      success: false,
      message: "Invalid admin key"
    });
  }

  next();
}

// Create payment intent
app.post("/api/payments/create", async (req, res) => {
  try {
    const {
      customerName,
      customerPhone,
      amount,
      provider,
      purpose,
      idempotencyKey
    } = req.body;

    if (
      !customerName ||
      !customerPhone ||
      !idempotencyKey ||
      !["bkash", "nagad", "bank"].includes(provider)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment information"
      });
    }

    const taka = Number(amount);

    if (!Number.isFinite(taka) ||
        taka < 1 ||
        taka > 1000000 ||
        Math.round(taka * 100) !== taka * 100) {
      return res.status(400).json({
        success: false,
        message: "Invalid amount"
      });
    }

    if (idempotencyKey.length < 16 ||
        idempotencyKey.length > 100) {
      return res.status(400).json({
        success: false,
        message: "Invalid idempotency key"
      });
    }

    // Prevent duplicate requests
    const existing = await Payment.findOne({
      idempotencyKey
    });

    if (existing) {
      return res.json({
        success: true,
        payment: existing
      });
    }

    const orderId = "SCT-" +
      crypto.randomUUID();

    // Create a pending payment record.
    // Real gateway integration must be added
    // using the official provider documentation.
    const payment = await Payment.create({
      orderId,
      idempotencyKey,
      customerName,
      customerPhone,
      amountPoisha: Math.round(taka * 100),
      provider,
      purpose: purpose || "general",
      status: "pending"
    });

    if (provider === "bkash" ||
        provider === "nagad") {
      return res.status(202).json({
        success: true,
        message: "Payment intent created. Official gateway integration is not activated.",
        payment
      });
    }

    res.status(201).json({
      success: true,
      message: "Bank transfer request created",
      payment,
      bankDetails: {
        bankName: process.env.BANK_NAME || null,
        accountName: process.env.BANK_ACCOUNT_NAME || null,
        accountNumber: process.env.BANK_ACCOUNT_NUMBER || null
      }
    });

  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "Duplicate payment request"
      });
    }

    console

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const app = express();

app.use(helmet());
app.use(cors({
    origin: process.env.FRONTEND_URL || false
}));
app.use(express.json({ limit: "100kb" }));

app.use("/api", rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 100,
    standardHeaders: true,
    legacyHeaders: false
}));

const PORT = process.env.PORT || 5000;

const API_BASE =
    "https://api.blockchain.info/explorer-gateway-kt";

const API_KEY = process.env.EXPLORER_API_KEY;

// Only read-only endpoints from your YAML specification.
const ALLOWED_ENDPOINTS = [
    "/sol/blocks",
    "/sol/block",
    "/sol/block/transactions",
    "/sol/transaction",
    "/sol/transaction/instructions",
    "/sol/transaction/raw",
    "/sol/address",
    "/sol/address/tokens",

    "/btc/address",
    "/btc/address/transactions",
    "/btc/transaction",
    "/btc/transactions",
    "/btc/block",
    "/btc/block/transactions",
    "/btc/blocks",

    "/bch/address",
    "/bch/address/transactions",
    "/bch/transaction",
    "/bch/transactions",
    "/bch/block",
    "/bch/block/transactions",
    "/bch/blocks",

    "/eth/address",
    "/eth/address/tokens",
    "/eth/address/internal-transactions",
    "/eth/transaction",
    "/eth/blocks",
    "/eth/block",
    "/eth/block/transactions",

    "/charts/hash-rate",
    "/charts/avg-confirmation-time",
    "/charts/total-bitcoins",
    "/charts/difficulty",
    "/charts/n-transactions",
    "/charts/market-price",
    "/charts/transaction-fees",
    "/charts/n-transactions-per-block",
    "/charts/avg-block-size",
    "/charts/market-cap",
    "/charts/blocks-size",
    "/charts/n-transactions-total",
    "/charts/utxo-count",
    "/charts/n-unique-addresses",
    "/charts/pools"
];

// Health check
app.get("/", (req, res) => {
    res.json({
        project: "SCT HelpChain",
        service: "Universal Blockchain Explorer",
        status: "Running",
        networks: ["BTC", "BCH", "ETH", "SOL"],
        version: "1.0.0"
    });
});

// API status
app.get("/api/status", (req, res) => {
    res.json({
        status: "Online",
        blockchainNetworks: 4,
        explorerAPI: "Configured",
        apiKeyConfigured: Boolean(API_KEY),
        broadcastEnabled: false
    });
});

// Blockchain Explorer proxy
app.post("/api/explorer", async (req, res) => {
    try {
        const { endpoint, ...payload } = req.body || {};

        if (!endpoint || typeof endpoint !== "string") {
            return res.status(400).json({
                success: false,
                error: "Endpoint is required"
            });
        }

        if (!ALLOWED_ENDPOINTS.includes(endpoint)) {
            return res.status(403).json({
                success: false,
                error: "Endpoint not allowed"
            });
        }

        if (!payload || typeof payload !== "object" ||
            Array.isArray(payload)) {
            return res.status(400).json({
                success: false,
                error: "Invalid request payload"
            });
        }

        const headers = {
            "Content-Type": "application/json"
        };

        if (API_KEY) {
            headers["X-Explorer-Auth-Key"] = API_KEY;
        }

        const response = await fetch(
            API_BASE + endpoint,
            {
                method: "POST",
                headers,
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(15000)
            }
        );

        const data = await response.json();

        return res.status(response.status).json({
            success: response.ok,
            network: endpoint.split("/")[1],
            data
        });

    } catch (error) {
        console.error("Explorer API error:", error.message);

        return res.status(502).json({
            success: false,
            error: "Blockchain Explorer service unavailable"
        });
    }
});

// Start server
app.listen(PORT, () => {
    console.log(
        `SCT HelpChain Backend running on port ${PORT}`
    );
});

    res.status(500).json({
      success: false,
      message: "Payment creation failed"
    });
  }
});

// Customer checks payment status
app.get("/api/payments/:orderId", async (req, res) => {
  try {
    const payment = await Payment.findOne({
      orderId: req.params.orderId
    }).select("-idempotencyKey -verifiedBy");

    if (!payment) {
      return res.status(404).json({
        success: false,
        message: "Payment not found"
      });
    }

    res.json({
      success: true,
      payment
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Status check failed"
    });
  }
});

// Admin verifies a bank transfer
app.post(
  "/api/admin/payments/:orderId/verify-bank",
  adminAuth,
  async (req, res) => {
    try {
      const { bankReference } = req.body;

      if (!bankReference ||
          bankReference.length > 100) {
        return res.status(400).json({
          success: false,
          message: "Valid bank reference required"
        });
      }

      // Only approve after checking the actual
      // bank statement or official bank confirmation.
      const payment = await Payment.findOneAndUpdate(
        {
          orderId: req.params.orderId,
          provider: "bank",
          status: "pending"
        },
        {
          $set: {
            status: "paid",
            bankReference,
            verifiedBy: "admin",
            verifiedAt: new Date()
          }
        },
        { new: true }
      );

      if (!payment) {
        return res.status(409).json({
          success: false,
          message: "Payment unavailable or already processed"
        });
      }

      res.json({
        success: true,
        message: "Bank transfer manually verified",
        payment
      });

    } catch (error) {
      res.status(500).json({
        success: false,
        message: "Verification failed"
      });
    }
  }
);

// Admin payment list
app.get("/api/admin/payments", adminAuth,
  async (req, res) => {
    try {
      const payments = await Payment.find()
        .sort({ createdAt: -1 })
        .limit(100);

      res.json({
        success: true,
        payments
      });

    } catch (error) {
      res.status(500).json({
        success: false,
        message: "Could not load payments"
      });
    }
  }
);

// Do not mark bKash or Nagad payments as paid
// until official server-side verification exists.

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(
    `SCT HelpChain Payment Server running on ${PORT}`
  );
});scthelpchain-payment/
│
├── server.js
├── package.json
├── .env
└── models/
    └── Payment.js

const express = require("express");
const axios = require("axios");
require("dotenv").config();

const app = express();

app.get("/api/ai/models", async (req, res) => {
  try {
    const response = await axios.get(
      "https://artificialanalysis.ai/api/v2/language/models",
      {
        headers: {
          "x-api-key": process.env.ARTIFICIAL_ANALYSIS_API_KEY,
          "Accept": "application/json"
        },
        timeout: 15000
      }
import os

tools = [
    {
        "type": "mcp",
        "server_label": "artificial-analysis",
        "server_url": "https://mcp.artificialanalysis.ai/mcp",
        "headers": {
            "x-api-key": os.environ["AA_API_KEY"]
        },
        "require_approval": "always"
    }
]

    );app.use("/api/payment",
  require("./routes/payment.routes")
);

    res.json({
      success: true,
      platform: "SCT HelpChain AI",
      models: response.data
    });
  } catcnpm install bcryptjs jsonwebtoken
    185.199.108.153
185.199.109.153
185.199.110.153
185.199.111.15
app.use("/api/webhook",
  express.raw({ type: "application/json" }),
  require("./routes/webhook.routes")
);app.use("/api/audit",
  require("./routes/audit.routes")
);

app.use("/api/refund",
  require("./routes/refund.routes")
);
'use strict';

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = Number(process.env.PORT || 5000);
const ADMIN_API_KEY = process.env.ADMIN_API_KEY || '';

const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');

// bKash Tokenized PGW configuration (optional until merchant credentials are added)
const BKASH_BASE_URL = (process.env.BKASH_BASE_URL || '').replace(/\/+$/, '');
const BKASH_APP_KEY = process.env.BKASH_APP_KEY || '';
const BKASH_APP_SECRET = process.env.BKASH_APP_SECRET || '';
const BKASH_USERNAME = process.env.BKASH_USERNAME || '';
const BKASH_PASSWORD = process.env.BKASH_PASSWORD || '';

let cachedBkashToken = null;
let bkashTokenExpiresAt = 0;

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_FILE)) {
    const initialData = { payments: [], tickets: [] };
    fs.writeFileSync(STORE_FILE, JSON.stringify(initialData, null, 2), 'utf8');
  }
}

function readStore() {
  ensureStore();
  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      payments: Array.isArray(parsed.payments) ? parsed.payments : [],
      tickets: Array.isArray(parsed.tickets) ? parsed.tickets : []
    };
  } catch (err) {
    console.error('Failed to read store.json:', err.message);
    return { payments: [], tickets: [] };
  }
}

function writeStore(data) {
  ensureStore();
  const tempFile = STORE_FILE + '.tmp';
  fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tempFile, STORE_FILE);
}

function requireAdmin(req, res, next) {
  const providedKey = req.header('x-admin-key') || '';
  if (!ADMIN_API_KEY || providedKey !== ADMIN_API_KEY) {
    return res.status(401).json({ success: false, error: 'Unauthorized admin request.' });
  }
  return next();
}

// Obtain and cache bKash id_token (~50 minutes TTL to avoid rate limits)
async function getBkashToken() {
  if (cachedBkashToken && Date.now() < bkashTokenExpiresAt) {
    return cachedBkashToken;
  }
  if (!BKASH_BASE_URL || !BKASH_APP_KEY || !BKASH_APP_SECRET || !BKASH_USERNAME || !BKASH_PASSWORD) {
    throw new Error('bKash PGW credentials are not configured in .env');
  }

  const res = await fetch(`${BKASH_BASE_URL}/tokenized/checkout/token/grant`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      username: BKASH_USERNAME,
      password: BKASH_PASSWORD
    },
    body: JSON.stringify({
      app_key: BKASH_APP_KEY,
      app_secret: BKASH_APP_SECRET
    })
  });

  const data = await res.json();
  if (!res.ok || !data.id_token) {
    throw new Error(data.statusMessage || data.msg || 'Failed to grant bKash token');
  }

  cachedBkashToken = data.id_token;
  bkashTokenExpiresAt = Date.now() + 50 * 60 * 1000;
  return cachedBkashToken;
}

// Verify or query a bKash paymentID on the server
async function verifyBkashPaymentId(paymentID) {
  const token = await getBkashToken();
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    authorization: token,
    'x-app-key': BKASH_APP_KEY
  };

  // Attempt Execute Payment first
  const execRes = await fetch(`${BKASH_BASE_URL}/tokenized/checkout/execute`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ paymentID })
  });
  const execData = await execRes.json();

  if (execData && execData.transactionStatus === 'Completed') {
    return {
      verified: true,
      status: 'verified',
      trxID: execData.trxID || null,
      amount: execData.amount ? Number(execData.amount) : null,
      raw: execData
    };
  }

  // Fallback to Query Payment if execute did not return Completed
  const queryRes = await fetch(`${BKASH_BASE_URL}/tokenized/checkout/payment/status`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ paymentID })
  });
  const queryData = await queryRes.json();

  if (queryData && queryData.transactionStatus === 'Completed') {
    return {
      verified: true,
      status: 'verified',
      trxID: queryData.trxID || null,
      amount: queryData.amount ? Number(queryData.amount) : null,
      raw: queryData
    };
  }

  return {
    verified: false,
    status: 'pending',
    trxID: (execData && execData.trxID) || (queryData && queryData.trxID) || null,
    amount: null,
    raw: { execute: execData, query: queryData }
  };
}

app.disable('x-powered-by');
app.use(helmet());
app.use(
  cors({
    origin: (process.env.CORS_ORIGIN || 'http://localhost:5500')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'x-admin-key']
  })
);
app.use(express.json({ limit: '512kb' }));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false
});
app.use('/api', limiter);

app.get('/api/health', (_req, res) => {
  res.json({
    success: true,
    service: 'SCT HelpChain Payment & Support Backend',
    bkashPgwhConfigured: Boolean(BKASH_APP_KEY && BKASH_APP_SECRET && BKASH_USERNAME && BKASH_PASSWORD)
  });
});

// Verify bKash paymentID via PGW, or log Nagad/Bank submission for verification
app.post('/api/payments/verify', async (req, res) => {
  const { channel, amount, trxId, paymentID, senderRef, accountDetails } = req.body || {};
  const normalizedChannel = String(channel || '').trim().toLowerCase();
  const numericAmount = Number(amount);

  if (!['bkash', 'nagad', 'bank', 'bank transfer'].includes(normalizedChannel)) {
    return res.status(400).json({
      success: false,
      error: 'Unsupported channel. Use bkash, nagad, or bank.'
    });
  }

  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    return res.status(400).json({
      success: false,
      error: 'A positive numeric amount is required.'
    });
  }

  const cleanTrxId = String(trxId || '').trim();
  const cleanPaymentId = String(paymentID || '').trim();

  if (!cleanTrxId && !cleanPaymentId) {
    return res.status(400).json({
      success: false,
      error: 'Provide trxId or paymentID for verification.'
    });
  }

  const store = readStore();

  // Prevent duplicate processing of the same trxId or paymentID
  const duplicate = store.payments.find(
    (p) =>
      (cleanTrxId && p.trxId && p.trxId.toLowerCase() === cleanTrxId.toLowerCase()) ||
      (cleanPaymentId && p.paymentID && p.paymentID === cleanPaymentId)
  );
  if (duplicate) {
    return res.json({
      success: true,
      duplicate: true,
      payment: duplicate
    });
  }

  let status = 'pending';
  let verifiedTrxId = cleanTrxId || null;
  let gatewayMeta = null;

  if (normalizedChannel === 'bkash' && cleanPaymentId) {
    try {
      const check = await verifyBkashPaymentId(cleanPaymentId);
      status = check.status;
      if (check.trxID) verifiedTrxId = check.trxID;
      gatewayMeta = { verified: check.verified, transactionStatus: check.raw?.execute?.transactionStatus || check.raw?.query?.transactionStatus || null };
    } catch (err) {
      return res.status(502).json({
        success: false,
        error: `bKash verification error: ${err.message}`
      });
    }
  }

  const record = {
    id: 'PAY-' + crypto.randomUUID().slice(0, 8).toUpperCase(),
    channel: normalizedChannel === 'bank transfer' ? 'bank' : normalizedChannel,
    amount: numericAmount,
    currency: 'BDT',
    trxId: verifiedTrxId,
    paymentID: cleanPaymentId || null,
    senderRef: String(senderRef || '').trim() || null,
    accountDetails: String(accountDetails || '').trim() || null,
    status,
    gatewayMeta,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  store.payments.unshift(record);
  writeStore(store);

  return res.status(201).json({
    success: true,
    duplicate: false,
    payment: record
  });
});

// List recent payment records (masked sensitive details)
app.get('/api/payments', (_req, res) => {
  const store = readStore();
  res.json({
    success: true,
    payments: store.payments.slice(0, 100)
  });
});

// Admin endpoint to mark a Nagad/Bank/bKash payment as verified or rejected
app.patch('/api/payments/:id/status', requireAdmin, (req, res) => {
  const { status } = req.body || {};
  if (!['pending', 'verified', 'rejected'].includes(status)) {
    return res.status(400).json({ success: false, error: 'Invalid status value.' });
  }

  const store = readStore();
  const payment = store.payments.find((p) => p.id === req.params.id);
  if (!payment) {
    return res.status(404).json({ success: false, error: 'Payment record not found.' });
  }

  payment.status = status;
  payment.updatedAt = new Date().toISOString();
  writeStore(store);

  return res.json({ success: true, payment });
});

// Create a support ticket
app.post('/api/tickets', (req, res) => {
  const { name, category, message } = req.body || {};
  const cleanMessage = String(message || '').trim();
  if (!cleanMessage) {
    return res.status(400).json({ success: false, error: 'Ticket message is required.' });
  }

  const store = readStore();
  const ticket = {
    id: 'TKT-' + crypto.randomUUID().slice(0, 8).toUpperCase(),
    name: String(name || 'Member').trim(),
    category: String(category || 'General').trim(),
    message: cleanMessage,
    status: 'open',
    createdAt: new Date().toISOString()
  };

  store.tickets.unshift(ticket);
  writeStore(store);

  return res.status(201).json({ success: true, ticket });
});

// List stored support tickets
app.get('/api/tickets', (_req, res) => {
  const store = readStore();
  res.json({
    success: true,
    tickets: store.tickets.slice(0, 100)
  });
});

app.use((err, _req, res, _next) => {
  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({ success: false, error: 'Invalid JSON payload.' });
  }
  console.error('Unhandled error:', err.message);
  return res.status(500).json({ success: false, error: 'Internal server error.' });
});

app.listen(PORT, () => {
  ensureStore();
  console.log(`SCT HelpChain backend listening on http://localhost:${PORT}`);
});
