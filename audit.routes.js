const express = require("express");
const router = express.Router();

const AuditLog = require("../models/AuditLog");
const requireMasterAdmin =
  require("../middleware/requireMasterAdmin");

// Master Admin audit history
router.get("/", requireMasterAdmin, async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Number(req.query.limit) || 25)
    );

    const [logs, total] = await Promise.all([
      AuditLog.find()
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),

      AuditLog.countDocuments()
    ]);

    res.json({
      success: true,
      page,
      total,
      logs
    });
  } catch {
    res.status(500).json({
      success: false,
      message: "Audit history unavailable"
    });
  }
});

module.exports = router;
