const mongoose = require("mongoose");

const transactionSchema = new mongoose.Schema({
  transactionId: {
    type: String,
    required: true,
    unique: true
  },
  idempotencyKey: {
    type: String,
    required: true,
    unique: true
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    index: true
  },
  invoiceId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true
  },
  gateway: {
    type: String,
    required: true
  },
  amount: {
    type: Number,
    required: true,
    min: 0.01
  },
  currency: {
    type: String,
    default: "BDT"
  },
  providerReference: String,
  status: {
    type: String,
    enum: ["pending", "success", "failed", "refunded"],
    default: "pending"
  }
}, { timestamps: true });

module.exports = mongoose.model(
  "Transaction",
  transactionSchema
);
