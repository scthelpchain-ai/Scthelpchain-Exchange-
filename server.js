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


