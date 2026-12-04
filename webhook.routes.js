const express = require("express");
const router = express.Router();

const Transaction = require("../models/Transaction");
const Invoice = require("../models/Invoice");

// Provider adapters must verify the actual provider signature
// and fetch/confirm the payment directly with the provider.
const providers = {
  bkash: require("../services/bkash"),
  nagad: require("../services/nagad"),
  sslcommerz: require("../services/sslcommerz"),
  aamarpay: require("../services/aamarpay"),
  shurjopay: require("../services/shurjopay")
};

router.post("/:gateway", async (req, res) => {
  try {
    const { gateway } = req.params;
    const provider = providers[gateway];

    if (!provider ||
        typeof provider.verifyWebhook !== "function") {
      return res.status(404).json({
        success: false,
        message: "Unknown or unsupported gateway"
      });
    }

    // Verify signature and provider-side payment status.
    const result = await provider.verifyWebhook(req);

    if (!result || result.verified !== true) {
      return res.status(401).json({
        success: false,
        message: "Payment verification failed"
      });
    }

    const transaction = await Transaction.findOne({
      transactionId: result.transactionId
    });

    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: "Transaction not found"
      });
    }

    // Never change an already-final transaction.
    if (transaction.status !== "pending") {
      return res.json({
        success: true,
        message: "Transaction already processed"
      });
    }

    // Verify all critical payment fields.
    if (
      result.amount !== transaction.amount ||
      result.currency !== transaction.currency ||
      result.providerReference !== transaction.providerReference ||
      result.paymentStatus !== "success"
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment details do not match"
      });
    }

    // Atomically claim the pending transaction.
    const updated = await Transaction.findOneAndUpdate(
      {
        _id: transaction._id,
        status: "pending"
      },
      {
        $set: {
          status: "success",
          verifiedAt: new Date()
        }
      },
      { new: true }
    );

    if (!updated) {
      return res.json({
        success: true,
        message: "Transaction already processed"
      });
    }

    // Invoice settlement must also be idempotent.
    await Invoice.updateOne(
      {
        _id: transaction.invoiceId,
        status: "unpaid"
      },
      {
        $set: {
          status: "paid",
          paidAt: new Date(),
          transactionId: transaction.transactionId
        }
      }
    );

    res.json({
      success: true,
      message: "Payment verified"
    });

  } catch (error) {
    console.error("Webhook processing error:", error.message);

    res.status(500).json({
      success: false,
      message: "Webhook processing failed"
    });
  }
});

module.exports = router;
app.use(
  "/api/webhook",
  express.raw({ type: "application/json" }),
  require("./routes/webhook.routes")
);

app.use(
  "/api/audit",
  require("./routes/audit.routes")
);

app.use(
  "/api/refund",
  require("./routes/refund.routes")
);
