import "dotenv/config";
import { randomBytes } from "node:crypto";
import cron from "node-cron";
import { createApp, dispatchDueReminders } from "./app.js";
import { createDatabase } from "./database.js";

if (process.env.NODE_ENV === "production" && (!process.env.JWT_SECRET || !process.env.TICKET_QR_SECRET)) {
  throw new Error("JWT_SECRET and TICKET_QR_SECRET must be configured in production");
}

const database = createDatabase();
const app = createApp(database, {
  jwtSecret: process.env.JWT_SECRET ?? randomBytes(32).toString("hex"),
  qrSecret: process.env.TICKET_QR_SECRET ?? randomBytes(32).toString("hex"),
  paystackSecret: process.env.PAYSTACK_SECRET_KEY,
  callbackUrl: process.env.PAYSTACK_CALLBACK_URL ?? "http://localhost:5173/payment/callback",
  appUrl: process.env.APP_URL ?? "http://localhost:5173",
});

const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, () => {
  console.log(`Eventful API listening on http://localhost:${port}`);
  console.log(`Swagger docs available at http://localhost:${port}/api/docs/`);
});

cron.schedule("* * * * *", () => {
  try {
    dispatchDueReminders(database);
  } catch (error) {
    console.error("Could not dispatch event reminders:", error);
  }
});

function shutdown() {
  server.close(() => {
    database.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
