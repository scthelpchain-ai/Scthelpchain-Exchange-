const mongoose = require("mongoose");

const transactionSchema = new mongoose.Schema({
  transactionId: {
    type: String,
    required: true,
    unique: true,
    index: true
  },

  idempotencyKey: {
    type: String,
    required: true
  },

  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
    index: true
  },

  invoiceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Invoice",
    required: true,
    index: true
  },

  gateway: {
    type: String,
    required: true,
    trim: true
  },

  amount: {
    type: mongoose.Schema.Types.Decimal128,
    required: true,
    validate: {
      validator: value =>
        value && Number(value.toString()) > 0,
      message: "Amount must be greater than zero"
    }
  },

  currency: {
    type: String,
    default: "BDT",
    uppercase: true,
    enum: ["BDT", "USD"]
  },

  providerReference: {
    type: String,
    default: null,
    index: true
  },

  status: {
    type: String,
    enum: ["pending", "success", "failed", "refunded"],
    default: "pending",
    index: true
  },

  failureReason: {
    type: String,
    default: null
  },

  paidAt: Date,
  refundedAt: Date

}, {
  timestamps: true,
  versionKey: false
});

// Idempotency per user
transactionSchema.index(
  { userId: 1, idempotencyKey: 1 },
  { unique: true }
);

// Gateway reference lookup
transactionSchema.index({
  gateway: 1,
  providerReference: 1
});

module.exports = mongoose.model(
  "Transaction",
  transactionSchema
);
 mongoose = require("mongoose");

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
