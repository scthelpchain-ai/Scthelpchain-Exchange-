const express = require("express");
const router = express.Router();

const Transaction = require("../models/Transaction");
const Refund = require("../models/Refund");
const AuditLog = require("../models/AuditLog");

const requireMasterAdmin =
  require("../middleware/requireMasterAdmin");

// Refund request
router.post("/request", async (req, res) => {
  try {
    const { transactionId, reason } = req.body;

    if (!transactionId || !reason) {
      return res.status(400).json({
        success: false,
        message: "Transaction ID and reason required"
      });
    }

    const transaction = await Transaction.findOne({
      transactionId,
      status: "success"
    });

    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: "Successful transaction not found"
      });
    }

    const existing = await Refund.findOne({
      transactionId,
      status: { $in: ["pending", "approved", "processing", "refunded"] }
    });

    if (existing) {
      return res.status(409).json({
        success: false,
        message: "Refund already requested"
      });
    }

    const refund = await Refund.create({
      transactionId,
      amount: transaction.amount,
      reason,
      status: "pending"
    });

    res.status(201).json({
      success: true,
      refund
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Refund request failed"
    });
  }
});

// Master Admin refund review
router.get("/admin/pending",
  requireMasterAdmin,
  async (req, res) => {
    const refunds = await Refund.find({
      status: "pending"
    }).sort({ createdAt: -1 });

    res.json({ success: true, refunds });
  }
);

// Approve request, not automatic money transfer
router.post("/admin/:id/approve",
  requireMasterAdmin,
  async (req, res) => {
    try {
      const refund = await Refund.findOneAndUpdate(
        { _id: req.params.id, status: "pending" },
        {
          $set: {
            status: "approved",
            approvedBy: req.admin.id,
            approvedAt: new Date()
          }
        },
        { new: true }
      );

      if (!refund) {
        return res.status(409).json({
          success: false,
          message: "Refund unavailable or already reviewed"
        });
      }

      await AuditLog.create({
        adminId: req.admin.id,
        action: "REFUND_APPROVED",
        reference: refund.transactionId
      });

      res.json({
        success: true,
        message: "Refund approved for provider processing",
        refund
      });

    } catch {
      res.status(500).json({
        success: false,
        message: "Approval failed"
      });
    }
  }
);

module.exports = router;

const mongoose = require("mongoose");

const refundSchema = new mongoose.Schema({
  transactionId: {
    type: String,
    required: true,
    index: true
  },
  amount: {
    type: Number,
    required: true,
    min: 0.01
  },
  reason: {
    type: String,
    required: true,
    maxlength: 500
  },
  status: {
    type: String,
    enum: [
      "pending",
      "approved",
      "processing",
      "refunded",
      "rejected",
      "failed"
    ],
    default: "pending"
  },
  approvedBy: String,
  approvedAt: Date
}, { timestamps: true });

module.exports = mongoose.model("Refund", refundSchema);
