
const axios = require("axios");

const providers = {
  bkash: process.env.BKASH_ENABLED === "true",
  nagad: process.env.NAGAD_ENABLED === "true",
  bank: process.env.BANK_ENABLED === "true"
};

async function createPayment(provider, amount, reference) {
  if (!providers[provider]) {
    throw new Error(`${provider} payment is not configured`);
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Invalid payment amount");
  }

  switch (provider) {
    case "bkash":
      return require("./bkash").createPayment(amount, reference);

    case "nagad":
      return require("./nagad").createPayment(amount, reference);

    case "bank":
      return require("./bank").createPayment(amount, reference);

    default:
      throw new Error("Unsupported payment provider");
  }
}

module.exports = { createPayment };
