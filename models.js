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
 mongoose = require('mongoose');

// 1. User Schema
const userSchema = new mongoose.Schema({
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: true },
    wallet_balance: { type: Number, default: 0.00 },
    createdAt: { type: Date, default: Date.now }
});
const User = mongoose.model('User', userSchema);

// 2. Transaction Schema (Wallet to Wallet)
const transactionSchema = new mongoose.Schema({
    sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    receiver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    amount: { type: Number, required: true },
    status: { type: String, enum: ['success', 'failed'], default: 'success' },
    createdAt: { type: Date, default: Date.now }
});
const Transaction = mongoose.model('Transaction', transactionSchema);

// 3. Support Ticket Schema (Customer Services)
const ticketSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    subject: { type: String, required: true },
    message: { type: String, required: true },
    status: { type: String, enum: ['Open', 'Resolved'], default: 'Open' },
    createdAt: { type: Date, default: Date.now }
});
const SupportTicket = mongoose.model('SupportTicket', ticketSchema);

module.exports = { User, Transaction, SupportTicket };
router.post('/wallet/transfer', async (req, res) => {
    const { senderId, receiverEmail, amount } = req.body;

    // Validate transfer amount
    if (!amount || amount <= 0) {
        return res.status(400).json({ error: 'Invalid transfer amount' });
    }

    try {
        const sender = await User.findById(senderId);
        const receiver = await User.findOne({ email: receiverEmail });

        // Check if receiver exists
        if (!receiver) {
            return res.status(404).json({ error: 'Receiver not found' });
        }

        // Prevent sending money to oneself
        if (sender._id.toString() === receiver._id.toString()) {
            return res.status(400).json({ error: 'Cannot send money to your own wallet' });
        }

        // Check if sender has enough balance
        if (sender.wallet_balance < Number(amount)) {
            return res.status(400).json({ error: 'Insufficient wallet balance' });
        }

        // Perform balance update
        sender.wallet_balance -= Number(amount);
        receiver.wallet_balance += Number(amount);

        await sender.save();
        await receiver.save();

        // Save transaction log
        const transaction = new Transaction({
            sender: sender._id,
            receiver: receiver._id,
            amount: Number(amount),
            status: 'success'
        });
        await transaction.save();

        res.json({ 
            message: 'Transfer successful', 
            newBalance: sender.wallet_balance 
        });

    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

const mongoose = require('mongoose');

// 1. User Schema
const userSchema = new mongoose.Schema({
    name: { type: String, required: true },
    email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true
    },
    password: { type: String, required: true, select: false },
    wallet_balance: { type: Number, default: 0, min: 0 },
    createdAt: { type: Date, default: Date.now }
});

// 2. Wallet Transaction Schema
const transactionSchema = new mongoose.Schema({
    sender: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    receiver: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    amount: { type: Number, required: true, min: 0.01 },
    status: {
        type: String,
        enum: ['success', 'failed'],
        default: 'success'
    },
    createdAt: { type: Date, default: Date.now }
});

// 3. Customer Support Ticket
const ticketSchema = new mongoose.Schema({
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    subject: { type: String, required: true },
    message: { type: String, required: true },
    status: {
        type: String,
        enum: ['Open', 'Resolved'],
        default: 'Open'
    },
    createdAt: { type: Date, default: Date.now }
});

const User = mongoose.model('User', userSchema);
const Transaction = mongoose.model('Transaction', transactionSchema);
const SupportTicket = mongoose.model('SupportTicket', ticketSchema);

module.exports = { User, Transaction, SupportTicket };
const express = require('express');
const mongoose = require('mongoose');

const app = express();

app.use(express.json());

// Your authentication middleware must run
// before walletRoutes and populate req.user.
const walletRoutes = require('./walletRoutes');
app.use('/api', walletRoutes);

mongoose.connect(process.env.MONGODB_URI)
    .then(() => {
        console.log('MongoDB Connected');

        app.listen(3000, () => {
            console.log('SCT HelpChain Server Running');
        });
    })
    .catch(err =>
const mongoose = require("mongoose");

const PaymentSchema = new mongoose.Schema({
  orderId: {
    type: String,
    required: true,
    unique: true
  },

  idempotencyKey: {
    type: String,
    required: true,
    unique: true
  },

  customerName: {
    type: String,
    required: true
  },

  customerPhone: {
    type: String,
    required: true
  },

  amountPoisha: {
    type: Number,
    required: true,
    min: 100
  },

  currency: {
    type: String,
    default: "BDT"
  },

  provider: {
    type: String,
    enum: ["bkash", "nagad", "bank"],
    required: true
  },

  status: {
    type: String,
    enum: ["pending", "paid", "failed", "refunded"],
    default: "pending"
  },

  providerTransactionId: {
    type: String,
    sparse: true,
    unique: true
  },

  bankReference: String,
  verifiedBy: String,
  verifiedAt: Date,

  purpose: {
    type: String,
    enum: ["donation", "education", "general"],
    default: "general"
  }

}, { timestamps: true });

module.exports = mongoose.model("Payment", PaymentSchema);

curl -X GET "https://artificialanalysis.ai/api/v2/language/models" \
  -H "x-api-key: YOUR_API_KEY" \
  -H "Accept: application/json"

const mongoose = require("mongoose");

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  password: {
    type: String,
    required: true,
    select: false
  },
  wallet_balance: {
    type: Number,
    default: 0,
    min: 0
  }
}, { timestamps: true });

const transactionSchema = new mongoose.Schema({
  sender: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true
  },
  receiver: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true
  },
  amount: {
    type: Number,
    required: true,
    min: 0.01
  },
  status: {
    type: String,
    enum: ["pending", "success", "failed"],
    default: "pending"
  },
  reference: {
    type: String,
    unique: true,
    sparse: true
  }
}, { timestamps: true });

const supportTicketSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true
  },
  subject: {
    type: String,
    required: true
  },
  message: {
    type: String,
    required: true
  },
  status: {
    type: String,
    enum: ["Open", "Resolved"],
    default: "Open"
  }
}, { timestamps: true });

const User =
  mongoose.models.User ||
  mongoose.model("User", userSchema);

const Transaction =
  mongoose.models.Transaction ||
  mongoose.model("Transaction", transactionSchema);

const SupportTicket =
  mongoose.models.SupportTicket ||
  mongoose.model("SupportTicket", supportTicketSchema);

module.exports = {
  User,
  Transaction,
  SupportTicket
};
