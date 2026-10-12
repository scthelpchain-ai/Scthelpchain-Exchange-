const express = require('express');
const router = express.Router();
const { User, Transaction, SupportTicket } = require('./models');

// 1. Customer Login API
router.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        const user = await User.findOne({ email });
        
        if (!user || user.password !== password) {
            return res.status(401).json({ error: 'Invalid email or password' });
        }
        
        res.json({ message: 'Login successful', userId: user._id, balance: user.wallet_balance });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 2. Get Wallet Balance API
router.get('/wallet/:userId', async (req, res) => {
    try {
        const user = await User.findById(req.params.userId);
        if (!user) return res.status(404).json({ error: 'User not found' });
        
        res.json({ balance: user.wallet_balance });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 3. Wallet-to-Wallet Transfer API (Send & Receive)
router.post('/wallet/transfer', async (req, res) => {
    const { senderId, receiverEmail, amount } = req.body;

    if (amount <= 0) {
        return res.status(400).json({ error: 'Invalid transfer amount' });
    }

    try {
        const sender = await User.findById(senderId);
        const receiver = await User.findOne({ email: receiverEmail });

        if (!receiver) return res.status(404).json({ error: 'Receiver not found' });
        if (sender._id.toString() === receiver._id.toString()) {
            return res.status(400).json({ error: 'Cannot send money to yourself' });
        }
        if (sender.wallet_balance < amount) {
            return res.status(400).json({ error: 'Insufficient wallet balance' });
        }

        // Deduct from sender and add to receiver
        sender.wallet_balance -= Number(amount);
        receiver.wallet_balance += Number(amount);

        await sender.save();
        await receiver.save();

        // Save transaction history
        const transaction = new Transaction({
            sender: sender._id,
            receiver: receiver._id,
            amount,
            status: 'success'
        });
        await transaction.save();

        res.json({ message: 'Transfer successful', newBalance: sender.wallet_balance });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 4. Customer Service Support Ticket API
router.post('/support/ticket', async (req, res) => {
    try {
        const { userId, subject, message } = req.body;
        const ticket = new SupportTicket({ user: userId, subject, message });
        await ticket.save();

        res.json({ message: 'Support ticket submitted successfully', ticketId: ticket._id });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
router.post('/login', async (req, res) => {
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
