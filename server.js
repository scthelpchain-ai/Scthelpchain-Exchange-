const express = require('express');
const mongoose = require('mongoose');
const apiRoutes = require('./routes');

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

    );

    res.json({
      success: true,
      platform: "SCT HelpChain AI",
      models: response.data
    });
  } catc
    res.status(error.response?.status || 500).json({
      success: false,
      message: "AI model service unavailable"
    });
  }
});

module.exports = app;

}
