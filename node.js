í{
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
    "jsonwebtoken": "^9.0.2"
  }require("dotenv").config();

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
}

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
}SCT HELPCHAIN
     |npm install express dotenv mongoose
npm install @ecashbd/bkash @ecashbd/nagad
     v
Node.js + Express
     |
     +---- MongoDB
     |
     +---- Blockchain API Gateway
               |
               +---- Bitcoin (BTC)
               +---- Bitcoin Cash (BCH)
               +---- Ethereum (ETH)
               +---- Solana (SOL)
               +---- Blockchain Charts
