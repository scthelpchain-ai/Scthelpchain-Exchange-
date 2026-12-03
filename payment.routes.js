const express = require("express");
const crypto = require("crypto");

const router = express.Router();

// Import your existing models and authentication middleware
const Transaction = require("../models/Transaction");
const Invoice = require("../models/Invoice");

const requireUser = require("../middleware/requireUser");
const requireMasterAdmin = require("../middleware/requireMasterAdmin");

// Only approved and configured providers are enabled.
const gateways = {
  bkash: process.env.BKASH_ENABLED === "true",
  nagad: process.env.NAGAD_ENABLED === "true",
  sslcommerz: process.env.SSLCOMMERZ_ENABLED === "true",
  aamarpay: process.env.AAMARPAY_ENABLED === "true",
  shurjopay: process.env.SHURJOPAY_ENABLED === "true",
  bank_transfer: true
};

const providers = {
  bkash: require("../services/bkash"),
  nagad: require("../services/nagad"),
  sslcommerz: require("../services/sslcommerz"),
  aamarpay: require("../services/aamarpay"),
  shurjopay: require("../services/shurjopay")
};

// Create payment
router.post("/create", requireUser, async (req, res) => {
  try {
    const { invoiceId, gateway } = req.body;

    if (!invoiceId || !gateways[gateway]) {
      return res.status(400).json({
        success: false,
        message: "Invalid invoice or payment gateway"
      });
    }

    if (!gateways[gateway]) {
      return res.status(503).json({
        success: false,
        message: "Gateway is not enabled"
      });
    }

    const invoice = await Invoice.findOne({
      _id: invoiceId,
      userId: req.user.id,
      status: "unpaid"
    });

    if (!invoice) {
      return res.status(404).json({
        success: false,
        message: "Valid unpaid invoice not found"
      });
    }

    const idempotencyKey =
      `${req.user.id}:${invoice._id}:${gateway}`;

    const existing = await Transaction.findOne({
      idempotencyKey
    });

    if (existing) {
      return res.json({
        success: true,
        transaction: existing,
        message: "Existing transaction returned"
      });
    }

    const transactionId = "SCT-" +
      crypto.randomUUID().replace(/-/g, "");

    const transaction = await Transaction.create({
      transactionId,
      idempotencyKey,
      userId: req.user.id,
      invoiceId: invoice._id,
      gateway,
      amount: invoice.amount,
      currency: invoice.currency || "BDT",
      status: "pending"
    });

    // Bank transfers require independent verification.
    if (gateway === "bank_transfer") {
      return res.status(201).json({
        success: true,
        transactionId,
        status: "pending",
        message: "Bank transfer instructions required"
      });
    }

    const provider = providers[gateway];

    if (!provider || typeof provider.createPayment !== "function") {
      return res.status(503).json({
        success: false,
        message: "Provider integration unavailable"
      });
    }

    const checkout = await provider.createPayment({
      transactionId,
      amount: invoice.amount,
      currency: invoice.currency || "BDT"
    });

    await Transaction.updateOne(
      { _id: transaction._id },
      {
        $set: {
          providerReference: checkout.reference
        }
      }
    );

    res.status(201).json({
      success: true,
      transactionId,
      status: "pending",
      checkoutUrl: checkout.url
    });

  } catch (error) {
    console.error("Payment creation failed:", error.message);

    res.status(500).json({
      success: false,
      message: "Payment creation failed"
    });
  }
});

// User transaction history
router.get("/history", requireUser, async (req, res) => {
  try {
    const transactions = await Transaction.find({
      userId: req.user.id
    })
      .select("transactionId gateway amount currency status createdAt")
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    res.json({
      success: true,
      transactions
    });

  } catch {
    res.status(500).json({
      success: false,
      message: "Unable to load history"
    });
  }
});

// Master Admin gateway status
router.get("/admin/gateways",
  requireMasterAdmin,
  (req, res) => {
    res.json({
      success: true,
      gateways: Object.entries(gateways).map(
        ([name, enabled]) => ({
          name,
          enabled,
          status: enabled ? "CONFIGURED" : "PENDING"
        })
      )
    });
  }
);

module.exports = router;

const express = require("express");
const router = express.Router();

const Payout = require("../models/Payout");
const requireMasterAdmin =
  require("../middleware/requireMasterAdmin");

router.post("/request", requireMasterAdmin, async (req, res) => {
  try {
    const { beneficiaryId, amount, method, purpose } = req.body;

    if (
      !beneficiaryId ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !["bkash", "nagad", "bank"].includes(method) ||
      !["food", "salary", "rent", "education", "charity"].includes(purpose)
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid payout information"
      });
    }

    const payout = await Payout.create({
      beneficiaryId,
      amount,
      method,
      purpose,
      status: "pending",
      requestedBy: req.admin.id
    });

    res.status(201).json({
      success: true,
      payout,
      message: "Payout request created; no money transferred yet"
    });

  } catch {
    res.status(500).json({
      success: false,
      message: "Payout request failed"
    });
  }
});

router.get("/admin/list", requireMasterAdmin, async (req, res) => {
  const payouts = await Payout.find()
    .sort({ createdAt: -1 })
    .limit(100);

  res.json({ success: true, payouts });
});

module.exports = router;
