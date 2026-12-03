const mongoose = require("mongoose");

const auditSchema = new mongoose.Schema({
  adminId: {
    type: String,
    required: true,
    index: true
  },
  action: {
    type: String,
    required: true
  },
  reference: String,
  details: {
    type: mongoose.Schema.Types.Mixed
  },
  ipAddress: String,
  createdAt: {
    type: Date,
    default: Date.now
  }
});

auditSchema.index({ createdAt: -1 });

module.exports = mongoose.model("AuditLog", auditSchema);
