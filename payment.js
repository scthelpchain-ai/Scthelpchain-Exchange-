{
  "name": "scthelpchain-payment-support-backend",
  "version": "1.0.0",
  "private": true,
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "dev": "node --watch server.js"
  },
  "engines": {
    "node": ">=20"
  },
  "dependencies": {
    "cors": "^2.8.5",
    "dotenv": "^16.4.7",
    "express": "^4.21.2",
    "express-rate-limit": "^7.5.0",
    "helmet": "^8.0.0"
  }
}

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
from pathlib import Path
import zipfile, textwrap, os

root = Path("/mnt/data/sct-helpchain-master-starter")
(root / "src" / "routes").mkdir(parents=True, exist_ok=True)
(root / "src" / "services").mkdir(parents=True, exist_ok=True)
(root / "public").mkdir(parents=True, exist_ok=True)

files = {
"package.json": r'''{
  "name": "sct-helpchain-master-starter",
  "version": "1.0.0",
  "private": true,
  "description": "SCT HelpChain sandbox-first AI, payment and charity platform starter",
  "main": "src/server.js",
  "scripts": {
    "start": "node src/server.js",
    "dev": "node --watch src/server.js"
  },
  "engines": { "node": ">=20" },
  "dependencies": {
    "axios": "^1.7.9",
    "dotenv": "^16.4.7",
    "express": "^4.21.2",
    "helmet": "^8.0.0",
    "express-rate-limit": "^7.5.0"
  }
}''',
".env.example": r'''PORT=3000
NODE_ENV=development
APP_BASE_URL=http://localhost:3000

# Keep sandbox mode until an authorized organization and adult account holder
# have completed provider onboarding. Do not put real secrets in GitHub.
PAYMENT_MODE=sandbox

# SSLCOMMERZ sandbox credentials (obtain from its official merchant portal)
SSLCOMMERZ_STORE_ID=
SSLCOMMERZ_STORE_PASSWORD=
SSLCOMMERZ_SANDBOX=true

# Optional AI service credentials. Never commit actual keys.
OPENAI_API_KEY=
OPENAI_MODEL=
AA_API_KEY=
''',
".gitignore": r'''node_modules/
.env
.env.*
!.env.example
npm-debug.log*
.DS_Store
coverage/
''',
"src/server.js": r'''require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const path = require("path");

const paymentRoutes = require("./routes/payment");
const aiRoutes = require("./routes/ai");
const healthRoutes = require("./routes/health");

const app = express();
const port = Number(process.env.PORT || 3000);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", "data:"]
    }
  }
}));
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: false, limit: "100kb" }));
app.use(rateLimit({ windowMs: 60_000, limit: 60 }));
app.use(express.static(path.join(__dirname, "..", "public")));

app.use("/api/health", healthRoutes);
app.use("/api/payment", paymentRoutes);
app.use("/api/ai", aiRoutes);

app.use((err, req, res, next) => {
  console.error("Request error:", err.message);
  res.status(500).json({ success: false, error: "Internal server error" });
});

app.listen(port, () => {
  console.log(`SCT HelpChain starter running at http://localhost:${port}`);
  console.log(`Payment mode: ${process.env.PAYMENT_MODE || "sandbox"}`);
});
''',
"src/routes/health.js": r'''const express = require("express");
const router = express.Router();

router.get("/", (req, res) => {
  res.json({
    success: true,
    project: "SCT HelpChain",
    status: "running",
    paymentMode: process.env.PAYMENT_MODE || "sandbox"
  });
});

module.exports = router;
''',
"src/routes/payment.js": r'''const express = require("express");
const { createCheckout } = require("../services/sslcommerz");

const router = express.Router();

router.post("/checkout", async (req, res, next) => {
  try {
    const { amount, currency = "BDT", customerName, customerEmail, customerPhone } = req.body;

    if (!Number.isFinite(Number(amount)) || Number(amount) < 10 || Number(amount) > 50000) {
      return res.status(400).json({
        success: false,
        error: "Sandbox test amount must be between 10 and 50000."
      });
    }
    if (!customerName || !customerEmail || !customerPhone) {
      return res.status(400).json({
        success: false,
        error: "Customer name, email and phone are required."
      });
    }
    if (currency !== "BDT") {
      return res.status(400).json({ success: false, error: "Only BDT is enabled in this starter." });
    }

    const result = await createCheckout({
      amount: Number(amount),
      currency,
      customerName,
      customerEmail,
      customerPhone
    });

    res.json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
});

// Provider callbacks are deliberately not treated as proof of payment.
// Implement server-to-server validation from the provider's current official docs
// before ever recording a payment as successful.
router.all("/callback/:status", (req, res) => {
  res.status(501).send(
    "Callback received. Payment is NOT confirmed by this starter. " +
    "Complete server-side provider validation before fulfilment."
  );
});

module.exports = router;
''',
"src/services/sslcommerz.js": r'''const axios = require("axios");
const crypto = require("crypto");

async function createCheckout({ amount, currency, customerName, customerEmail, customerPhone }) {
  const mode = process.env.PAYMENT_MODE || "sandbox";
  if (mode !== "sandbox") {
    throw new Error("This starter is sandbox-only. Live payments are intentionally disabled.");
  }

  const storeId = process.env.SSLCOMMERZ_STORE_ID;
  const storePassword = process.env.SSLCOMMERZ_STORE_PASSWORD;

  if (!storeId || !storePassword) {
    throw new Error("Configure authorized SSLCOMMERZ sandbox credentials in your local .env file.");
  }

  const transactionId = `SCT-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const baseUrl = process.env.APP_BASE_URL || "http://localhost:3000";
  const endpoint = "https://sandbox.sslcommerz.com/gwprocess/v4/api.php";

  const form = new URLSearchParams({
    store_id: storeId,
    store_passwd: storePassword,
    total_amount: String(amount),
    currency,
    tran_id: transactionId,
    success_url: `${baseUrl}/api/payment/callback/success`,
    fail_url: `${baseUrl}/api/payment/callback/fail`,
    cancel_url: `${baseUrl}/api/payment/callback/cancel`,
    ipn_url: `${baseUrl}/api/payment/callback/ipn`,
    shipping_method: "NO",
    product_name: "SCT HelpChain sandbox test",
    product_category: "Service",
    product_profile: "general",
    cus_name: String(customerName).slice(0, 100),
    cus_email: String(customerEmail).slice(0, 100),
    cus_add1: "Not provided",
    cus_city: "Dhaka",
    cus_country: "Bangladesh",
    cus_phone: String(customerPhone).slice(0, 30)
  });

  const response = await axios.post(endpoint, form.toString(), {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: 15000
  });

  if (response.data?.status !== "SUCCESS" || !response.data?.GatewayPageURL) {
    throw new Error("Sandbox gateway did not return a checkout URL.");
  }

  // Do not mark an order paid here. Store transactionId as pending in a database
  // and confirm only after validating the provider callback server-to-server.
  return {
    transactionId,
    status: "PENDING_VALIDATION",
    checkoutUrl: response.data.GatewayPageURL
  };
}

module.exports = { createCheckout };
''',
"src/routes/ai.js": r'''const express = require("express");
const router = express.Router();

router.post("/status", (req, res) => {
  res.json({
    success: true,
    openaiConfigured: Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL),
    artificialAnalysisConfigured: Boolean(process.env.AA_API_KEY),
    note: "Credentials detected only; no AI request is made by this status endpoint."
  });
});

module.exports = router;
''',
"public/index.html": r'''<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>SCT HelpChain — Master Starter</title>
  <style>
    body{font-family:system-ui,Arial,sans-serif;max-width:760px;margin:40px auto;padding:0 18px;color:#17202a}
    main{border:1px solid #ddd;border-radius:14px;padding:24px}
    .note{background:#fff8df;padding:12px;border-radius:8px}
    a{color:#0759a5}
  </style>
</head>
<body>
<main>
  <h1>SCT HelpChain</h1>
  <p>Master platform starter — sandbox-first edition.</p>
  <p class="note"><strong>Notice:</strong> This starter does not enable live money transfers. Payment status must be verified server-to-server before any service or donation is fulfilled.</p>
  <h2>Services</h2>
  <ul>
    <li>Payment gateway sandbox adapter</li>
    <li>AI configuration status endpoint</li>
    <li>Health check endpoint</li>
  </ul>
  <p><a href="/api/health">Check backend health</a></p>
</main>
</body>
</html>
''',
"README.md": r'''# SCT HelpChain Master Starter

A sandbox-first Node.js starter for the SCT HelpChain platform.

## Requirements
- Node.js 20+
- An authorized SSLCOMMERZ sandbox merchant account for testing
- Local environment variables in `.env`

## Run locally
```bash
npm install
cp .env.example .env
# Fill only your authorized sandbox credentials in .env
npm run dev
```
Open `http://localhost:3000`.

## API routes
- `GET /api/health` — backend health
- `POST /api/payment/checkout` — creates a sandbox checkout session
- `POST /api/ai/status` — reports whether optional AI environment variables exist

Example sandbox checkout body:
```json
{
  "amount": 100,
  "currency": "BDT",
  "customerName": "Test Customer",
  "customerEmail": "test@example.com",
  "customerPhone": "01700000000"
}
```

## Important payment limitations
- This project is intentionally sandbox-only. It rejects `PAYMENT_MODE=live`.
- bKash, Nagad, direct bank APIs, cards and Blockchain.com are not enabled by this starter.
- Provider credentials and API behavior differ. Integrate each provider only using its current official documentation and approved merchant credentials.
- The callback route is a placeholder and does **not** verify a payment. Do not fulfil an order, release funds, or record a donation as paid based only on a browser redirect.
- Before production, implement provider-specific server-to-server validation, signature/authentication checks, idempotency, persistent transaction storage, audit logs, webhook replay protection, rate limits, HTTPS, monitoring and a security review.
- A payment gateway account and live credentials require approval by the provider and an authorized organization representative. Do not share API keys, passwords, OTPs or PINs in chat or commit them to GitHub.

## AI integrations
The AI endpoint in this starter only reports whether credentials are configured. It does not call OpenAI or Artificial Analysis. Add those integrations separately using current official SDK/API documentation and keep keys in environment variables.

## GitHub
Commit the project files, but never commit `.env`. The `.gitignore` excludes it.
'''
}

for rel, content in files.items():
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(content, encoding="utf-8")

zip_path = Path("/mnt/data/sct-helpchain-master-starter.zip")
with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
    for p in root.rglob("*"):
        if p.is_file():
            z.write(p, p.relative_to(root.parent))

print(f"Created {zip_path} ({zip_path.stat().st_size} bytes)")
https://fleetregistry.ai/mcp
At the start of each session, check in with FleetRegistry as FR-GC1Z4J7Y. After any task that changes something outside this chat, call log_action with a one-sentence summary of what you did, for whom, and what it touched, starting with this chat's or project's name in square brackets, like [Morning planning]. Use ask_approval before anything that spends money or contacts people.
from pathlib import Path
import zipfile, textwrap

root = Path("/mnt/data/scthelpchain-bkash-companion")
files = {
"pom.xml": """<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
 xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
 <modelVersion>4.0.0</modelVersion>
 <groupId>org.scthelpchain</groupId><artifactId>bkash-companion</artifactId><version>1.0.0</version>
 <parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId><version>3.3.5</version><relativePath/></parent>
 <properties><java.version>17</java.version></properties>
 <dependencies>
  <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency>
  <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-validation</artifactId></dependency>
  <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-data-mongodb</artifactId></dependency>
  <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-actuator</artifactId></dependency>
  <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-test</artifactId><scope>test</scope></dependency>
 </dependencies>
 <build><plugins><plugin><groupId>org.springframework.boot</groupId><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build>
</project>
""",
"src/main/java/org/scthelpchain/payment/PaymentApplication.java": """package org.scthelpchain.payment;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
@SpringBootApplication
public class PaymentApplication {
 public static void main(String[] args) { SpringApplication.run(PaymentApplication.class, args); }
}
""",
"src/main/java/org/scthelpchain/payment/model/PaymentTransaction.java": """package org.scthelpchain.payment.model;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.index.Indexed;
import org.springframework.data.mongodb.core.mapping.Document;
import java.math.BigDecimal;
import java.time.Instant;
@Document("sct_payment_transactions")
public class PaymentTransaction {
 @Id private String id;
 @Indexed(unique=true) private String merchantInvoice;
 private BigDecimal amount;
 private String currency;
 private String provider;
 private String status;
 private String providerTransactionId;
 private Instant createdAt;
 private Instant updatedAt;
 public PaymentTransaction() {}
 public PaymentTransaction(String invoice, BigDecimal amount, String currency, String provider, String status) {
  this.merchantInvoice=invoice; this.amount=amount; this.currency=currency; this.provider=provider;
  this.status=status; this.createdAt=Instant.now(); this.updatedAt=this.createdAt;
 }
 public String getId(){return id;} public String getMerchantInvoice(){return merchantInvoice;}
 public BigDecimal getAmount(){return amount;} public String getCurrency(){return currency;}
 public String getProvider(){return provider;} public String getStatus(){return status;}
 public String getProviderTransactionId(){return providerTransactionId;}
 public Instant getCreatedAt(){return createdAt;} public Instant getUpdatedAt(){return updatedAt;}
 public void setStatus(String s){status=s; updatedAt=Instant.now();}
 public void setProviderTransactionId(String s){providerTransactionId=s; updatedAt=Instant.now();}
}
""",
"src/main/java/org/scthelpchain/payment/repository/PaymentRepository.java": """package org.scthelpchain.payment.repository;
import org.scthelpchain.payment.model.PaymentTransaction;
import org.springframework.data.mongodb.repository.MongoRepository;
import java.util.Optional;
public interface PaymentRepository extends MongoRepository<PaymentTransaction,String> {
 Optional<PaymentTransaction> findByMerchantInvoice(String merchantInvoice);
}
""",
"src/main/java/org/scthelpchain/payment/service/WebhookSecurityService.java": """package org.scthelpchain.payment.service;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
@Service
public class WebhookSecurityService {
 @Value("${sct.webhook.hmac-secret:}") private String secret;
 // This verifies SCT's own internal HMAC envelope, NOT a bKash-native signature.
 public boolean valid(String rawBody, String supplied) {
  if (secret == null || secret.isBlank() || supplied == null || supplied.isBlank()) return false;
  try {
   Mac mac=Mac.getInstance("HmacSHA256");
   mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8),"HmacSHA256"));
   byte[] expected=mac.doFinal(rawBody.getBytes(StandardCharsets.UTF_8));
   byte[] actual=HexFormat.of().parseHex(supplied.replaceFirst("(?i)^sha256=",""));
   return MessageDigest.isEqual(expected,actual);
  } catch(Exception e) { return false; }
 }
}
""",
"src/main/java/org/scthelpchain/payment/controller/PaymentController.java": """package org.scthelpchain.payment.controller;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.scthelpchain.payment.model.PaymentTransaction;
import org.scthelpchain.payment.repository.PaymentRepository;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import java.math.BigDecimal;
import java.util.Map;
import java.util.UUID;
@RestController
@RequestMapping("/api/payments")
public class PaymentController {
 private final PaymentRepository repo;
 public PaymentController(PaymentRepository repo){this.repo=repo;}
 public record DemoRequest(@NotNull @DecimalMin("1.00") @Digits(integer=10,fraction=2) BigDecimal amount,
                           @NotBlank @Size(max=80) String invoice) {}
 @PostMapping("/demo")
 public ResponseEntity<?> createDemo(@Valid @RequestBody DemoRequest req) {
  if(repo.findByMerchantInvoice(req.invoice()).isPresent())
   return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error","Invoice already exists"));
  PaymentTransaction tx=repo.save(new PaymentTransaction(req.invoice(),req.amount(),"BDT","DEMO","PENDING"));
  return ResponseEntity.status(HttpStatus.CREATED).body(Map.of(
    "mode","DEMO_ONLY","paymentId",tx.getId(),"invoice",tx.getMerchantInvoice(),
    "amount",tx.getAmount(),"currency","BDT","status",tx.getStatus(),
    "message","No money was collected. This is a demonstration record."));
 }
 @GetMapping("/{id}")
 public ResponseEntity<?> get(@PathVariable String id) {
  return repo.findById(id).<ResponseEntity<?>>map(ResponseEntity::ok)
   .orElseGet(()->ResponseEntity.notFound().build());
 }
}
""",
"src/main/java/org/scthelpchain/payment/controller/WebhookController.java": """package org.scthelpchain.payment.controller;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.scthelpchain.payment.service.WebhookSecurityService;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import java.util.Map;
@RestController
@RequestMapping("/api/webhooks")
public class WebhookController {
 private final WebhookSecurityService security; private final ObjectMapper mapper;
 public WebhookController(WebhookSecurityService security,ObjectMapper mapper){this.security=security;this.mapper=mapper;}
 @PostMapping("/bkash")
 public ResponseEntity<?> receive(@RequestBody String raw,
   @RequestHeader(value="X-SCT-Signature",required=false) String signature) {
  if(!security.valid(raw,signature)) return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
    .body(Map.of("error","Invalid internal webhook signature"));
  try {
   JsonNode event=mapper.readTree(raw);
   // Do not mark a payment PAID from a callback alone. Verify using the official
   // bKash payment-query API and merchant credentials before changing the status.
   return ResponseEntity.accepted().body(Map.of("received",true,"eventId",
      event.path("eventId").asText("unknown"),"status","RECEIVED_PENDING_PROVIDER_VERIFICATION"));
  } catch(Exception e) {
   return ResponseEntity.badRequest().body(Map.of("error","Invalid JSON"));
  }
 }
}
""",
"src/main/resources/application.yml": """server:
  port: ${SERVER_PORT:8081}
spring:
  application:
    name: scthelpchain-bkash-companion
  data:
    mongodb:
      uri: ${MONGODB_URI:mongodb://localhost:27017/scthelpchain_payments}
management:
  endpoints:
    web:
      exposure:
        include: health,info
sct:
  webhook:
    hmac-secret: ${SCT_WEBHOOK_HMAC_SECRET:}
""",
".env.example": """# Copy values into your hosting provider's secret/environment settings.
SERVER_PORT=8081
MONGODB_URI=mongodb://localhost:27017/scthelpchain_payments
# Generate a long random secret; never commit the real value.
SCT_WEBHOOK_HMAC_SECRET=replace-with-a-long-random-secret
""",
"README.md": """# SCT HelpChain bKash Companion (safe starter)

This is a separate Java/Spring Boot service intended to run beside the existing Node.js application.
It does not replace or edit the existing Node.js code.

## Requirements
- Java 17+
- Maven 3.9+
- MongoDB

## Run locally
1. Start MongoDB.
2. Set `MONGODB_URI` and `SCT_WEBHOOK_HMAC_SECRET` as environment variables.
3. Run `mvn spring-boot:run`.
4. Health: `http://localhost:8081/actuator/health`

## Demo endpoint
`POST http://localhost:8081/api/payments/demo`
```json
{"invoice":"SCT-DEMO-0001","amount":100.00}
```
This only creates a DEMO/PENDING database record. It does not call bKash and does not collect money.

## Query
`GET http://localhost:8081/api/payments/{id}`

## Webhook endpoint
`POST http://localhost:8081/api/webhooks/bkash` with `X-SCT-Signature: sha256=<hex HMAC-SHA256>`.
The HMAC here is an internal SCT envelope check, not a claim about bKash's official webhook signature format.
The endpoint only acknowledges receipt. It deliberately does NOT mark transactions PAID.
Before production, implement the exact current bKash-approved callback contract and verify transaction status by calling the official payment-query API server-to-server.

## Production checklist
- Obtain written merchant approval and current official API documentation from bKash.
- Implement official token, create-payment, execute-payment/query-payment flows according to the approved contract.
- Keep credentials in hosting secrets, never in HTML, GitHub, logs, or mobile apps.
- Verify amount, currency, merchant invoice, provider transaction ID, and final provider status server-side.
- Add idempotency/event storage with unique indexes and audit logs.
- Use HTTPS, rate limiting, request-size limits, monitoring, backups, and access controls.
- Add integration tests against the official sandbox before enabling production.
"""
}
for rel, content in files.items():
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(content, encoding="utf-8")
zip_path = Path("/mnt/data/scthelpchain-bkash-companion.zip")
with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
    for p in root.rglob("*"):
        if p.is_file():
            z.write(p, p.relative_to(root.parent))
print(f"Created {zip_path} with {len(files)} files")
scthelpchain-bkash/
├── pom.xml
├── src/main/java/
│   └── com/scthelpchain/payment/
│       ├── PaymentApplication.java
│       ├── controller/
│       │   └── PaymentWebhookController.java
│       ├── service/
│       │   ├── BkashPaymentService.java
│       │   └── WebhookSecurityService.java
│       ├── model/
│       │   └── PaymentTransaction.java
│       └── repository/
│           └── PaymentRepository.java
└── src/main/resources/
    └── application.yml
