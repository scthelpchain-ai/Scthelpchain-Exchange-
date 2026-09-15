const express = require('express');
const path = require('path');
const cors = require('cors');

const app = express();

app.use(express.json());
app.use(cors());

// Serve static files from the 'public' directory
app.use(express.static(path.join(__dirname, 'public')));

// Route for Customer Interface
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Route for Admin Dashboard
app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// Start Node.js Server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
    console.log(`Admin Dashboard: http://localhost:${PORT}/admin`);
});const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const { OpenAI } = require('openai');
const admin = require('firebase-admin');

const app = express();
app.use(cors());
app.use(bodyParser.json());

// 1. Firebase Admin Initialization for Google Auth Verification
// Download this file from: Firebase Console -> Project Settings -> Service Accounts
const serviceAccount = require("./firebase-service-account.json");
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

// 2. OpenAI Configuration for AI Arabic Teacher
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY, // Store your key in environment variables
});

// 3. Temporary In-Memory Database for Offline Student Tracking
let offlineStudents = [
  { id: 1, name: "Abdur Rahman", status: "Book Support Given", location: "Dhaka" },
  { id: 2, name: "Fatima Khatun", status: "Offline Study Material Sent", location: "Chittagong" }
];

// 4. API Endpoint for AI Teacher Communication
app.post('/api/ai-teacher', async (req, res) => {
    const { studentMessage } = req.body;
    try {
        const completion = await openai.chat.completions.create({
            model: "gpt-4o",
            messages: [
                { role: "system", content: "You are an expert Arabic language and Quran teacher for Global Free AI Madrasah. Teach the student step-by-step with clear explanations, English translations, and pronunciation tips." },
                { role: "user", content: studentMessage }
            ],
        });
        res.json({ reply: completion.choices[0].message.content });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "AI Teacher is currently offline." });
    }
});

// 5. API Endpoints for Offline Student Support Tracking
app.get('/api/offline-students', (req, res) => {
    res.json(offlineStudents);
});

app.post('/api/offline-students', (req, res) => {
    const { name, status, location } = req.body;
    const newStudent = { id: offlineStudents.length + 1, name, status, location };
    offlineStudents.push(newStudent);
    res.status(201).json({ message: "Offline student support recorded!", student: newStudent });
});

// Start the server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Madrasah Master Server running on port ${PORT}`));


