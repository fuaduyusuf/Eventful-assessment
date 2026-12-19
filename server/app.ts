import { randomBytes, randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import bcrypt from "bcryptjs";
import cors from "cors";
import express, { type ErrorRequestHandler, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import jwt from "jsonwebtoken";
import NodeCache from "node-cache";
import QRCode from "qrcode";
import swaggerUi from "swagger-ui-express";
import { z } from "zod";
import type { EventfulDatabase } from "./database.js";
import { openApiDocument } from "./openapi.js";

type Role = "creator" | "attendee";
type AuthUser = { id: string; name: string; email: string; role: Role };
type AppConfig = {
  jwtSecret: string;
  qrSecret: string;
  paystackSecret?: string;
  callbackUrl: string;
  appUrl: string;
};
type DbEvent = {
  id: string;
  creator_id: string;
  title: string;
  description: string;
  category: string;
  location: string;
  image_url: string;
  start_at: string;
  end_at: string;
  price: number;
  capacity: number | null;
  reminders_before: string;
  created_at: string;
  organizer_name?: string;
  tickets_sold?: number;
};

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
    }
  }
}

class HttpError extends Error {
  constructor(public status: number, message: string, public code = "REQUEST_ERROR") {
    super(message);
  }
}

const registerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.email().max(254),
  password: z.string().min(8).max(128),
  role: z.enum(["creator", "attendee"]),
});
const loginSchema = z.object({ email: z.email(), password: z.string().min(1) });
const eventSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(5000),
  category: z.string().trim().min(2).max(60),
  location: z.string().trim().min(2).max(200),
  imageUrl: z.string().trim().max(1000).default(""),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  price: z.number().int().min(0).max(100_000_000),
  capacity: z.number().int().positive().nullable().default(null),
  remindersBefore: z.array(z.number().int().positive().max(43_200)).max(8).default([1440]),
});
const reminderSchema = z.object({ minutesBefore: z.array(z.number().int().positive().max(43_200)).max(8) });

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, result.error.issues.map((issue) => issue.message).join("; "), "INVALID_INPUT");
  return result.data;
}

function publicEvent(row: DbEvent) {
  return {
    id: row.id,
    creatorId: row.creator_id,
    title: row.title,
    description: row.description,
    category: row.category,
    location: row.location,
    imageUrl: row.image_url,
    startAt: row.start_at,
    endAt: row.end_at,
    price: row.price,
    currency: "NGN",
    capacity: row.capacity,
    remindersBefore: JSON.parse(row.reminders_before) as number[],
    organizerName: row.organizer_name,
    ticketsSold: row.tickets_sold,
    createdAt: row.created_at,
  };
}

function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.header("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return next(new HttpError(401, "Sign in to continue", "AUTH_REQUIRED"));
  try {
    const user = jwt.verify(token, req.app.locals.config.jwtSecret) as AuthUser;
    req.authUser = user;
    next();
  } catch {
    next(new HttpError(401, "Your session has expired. Sign in again.", "INVALID_TOKEN"));
  }
}

function requireRole(role: Role) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.authUser?.role !== role) return next(new HttpError(403, `A ${role} account is required`, "FORBIDDEN"));
    next();
  };
}

function ticketSignature(ticketId: string, eventId: string, secret: string) {
  return createHmac("sha256", secret).update(`${ticketId}:${eventId}`).digest("hex");
}

function addReminders(db: EventfulDatabase, userId: string, eventId: string, offsets: number[], startAt: string) {
  const now = Date.now();
  const insert = db.prepare(`
    INSERT OR IGNORE INTO reminders (id, event_id, user_id, minutes_before, scheduled_for, status)
    VALUES (?, ?, ?, ?, ?, 'pending')
  `);
  for (const minutes of new Set(offsets)) {
    const planned = new Date(new Date(startAt).getTime() - minutes * 60_000);
    if (planned.getTime() <= now) planned.setTime(now);
    insert.run(randomUUID(), eventId, userId, minutes, planned.toISOString());
  }
}

export function dispatchDueReminders(db: EventfulDatabase, now = new Date()) {
  const due = db.prepare(`
    SELECT r.id AS reminder_id, r.user_id, r.event_id, e.title, e.start_at
    FROM reminders r JOIN events e ON e.id = r.event_id
    WHERE r.status = 'pending' AND r.scheduled_for <= ?
  `).all(now.toISOString()) as Array<{ reminder_id: string; user_id: string; event_id: string; title: string; start_at: string }>;
  const updateSent = db.prepare("UPDATE reminders SET status = 'sent' WHERE id = ?");
  const updateSkipped = db.prepare("UPDATE reminders SET status = 'skipped' WHERE id = ?");
  const notify = db.prepare(`
    INSERT INTO notifications (id, user_id, event_id, title, message, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const transaction = db.transaction(() => {
    for (const reminder of due) {
      if (new Date(reminder.start_at).getTime() <= now.getTime()) {
        updateSkipped.run(reminder.reminder_id);
      } else {
        updateSent.run(reminder.reminder_id);
        notify.run(
          randomUUID(),
          reminder.user_id,
          reminder.event_id,
          "Your event is coming up",
          `${reminder.title} starts ${new Date(reminder.start_at).toLocaleString("en-NG", { timeZone: "Africa/Lagos" })}.`,
          now.toISOString(),
        );
      }
    }
  });
  transaction();
  return due.length;
}

async function initializePaystack(secret: string, email: string, amount: number, reference: string, callbackUrl: string, ticketId: string, eventId: string) {
  const response = await fetch("https://api.paystack.co/transaction/initialize", {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      amount: amount * 100,
      currency: "NGN",
      reference,
      callback_url: callbackUrl,
      metadata: { ticketId, eventId },
    }),
  });
  const body = await response.json() as { status?: boolean; message?: string; data?: { authorization_url?: string } };
  if (!response.ok || !body.status || !body.data?.authorization_url) {
    throw new HttpError(502, body.message ?? "Could not start payment with Paystack", "PAYSTACK_INITIALIZATION_FAILED");
  }
  return body.data.authorization_url;
}

export function createApp(db: EventfulDatabase, config: AppConfig) {
  const app = express();
  const eventCache = new NodeCache({ stdTTL: 30, checkperiod: 60, useClones: false });
  app.locals.config = config;
  app.locals.database = db;
  app.disable("x-powered-by");
  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(cors({
    origin: (origin, callback) => {
      if (!origin || origin === config.appUrl || origin === "http://localhost:5173") return callback(null, true);
      callback(new HttpError(403, "Origin is not allowed", "CORS_ORIGIN_DENIED"));
    },
  }));
  app.use("/api", rateLimit({ windowMs: 15 * 60_000, limit: 300, standardHeaders: "draft-8", legacyHeaders: false }));

  app.post("/api/payments/webhook", express.raw({ type: "application/json" }), (req, res, next) => {
    try {
      if (!config.paystackSecret) throw new HttpError(503, "Paystack is not configured", "PAYSTACK_NOT_CONFIGURED");
      const signature = req.header("x-paystack-signature");
      if (!signature) throw new HttpError(401, "Missing Paystack signature", "INVALID_WEBHOOK_SIGNATURE");
      const expected = createHmac("sha512", config.paystackSecret).update(req.body as Buffer).digest("hex");
      const expectedBuffer = Buffer.from(expected);
      const receivedBuffer = Buffer.from(signature);
      if (expectedBuffer.length !== receivedBuffer.length || !timingSafeEqual(expectedBuffer, receivedBuffer)) {
        throw new HttpError(401, "Invalid Paystack signature", "INVALID_WEBHOOK_SIGNATURE");
      }
      const payload = JSON.parse((req.body as Buffer).toString("utf8")) as {
        event?: string;
        data?: { reference?: string; status?: string; amount?: number; currency?: string };
      };
      if (payload.event === "charge.success" && payload.data?.status === "success" && payload.data.reference) {
        settlePayment(db, payload.data.reference, payload.data.amount, payload.data.currency);
      }
      res.sendStatus(200);
    } catch (error) {
      next(error);
    }
  });

  app.use(express.json({ limit: "1mb" }));
  app.use("/api/auth", rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false }));
  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));

  app.post("/api/auth/register", async (req, res) => {
    const input = parseOrThrow(registerSchema, req.body);
    const email = input.email.trim().toLowerCase();
    const exists = db.prepare("SELECT 1 FROM users WHERE email = ?").get(email);
    if (exists) throw new HttpError(409, "An account with this email already exists", "EMAIL_IN_USE");
    const user: AuthUser = { id: randomUUID(), name: input.name, email, role: input.role };
    const passwordHash = await bcrypt.hash(input.password, 12);
    db.prepare("INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(user.id, user.name, user.email, passwordHash, user.role, new Date().toISOString());
    const token = jwt.sign(user, config.jwtSecret, { expiresIn: "7d" });
    res.status(201).json({ user, token });
  });

  app.post("/api/auth/login", async (req, res) => {
    const input = parseOrThrow(loginSchema, req.body);
    const userRow = db.prepare("SELECT id, name, email, password_hash, role FROM users WHERE email = ? COLLATE NOCASE").get(input.email) as
      | (AuthUser & { password_hash: string })
      | undefined;
    if (!userRow || !(await bcrypt.compare(input.password, userRow.password_hash))) {
      throw new HttpError(401, "Email or password is incorrect", "INVALID_CREDENTIALS");
    }
    const user: AuthUser = { id: userRow.id, name: userRow.name, email: userRow.email, role: userRow.role };
    res.json({ user, token: jwt.sign(user, config.jwtSecret, { expiresIn: "7d" }) });
  });

  app.get("/api/auth/me", requireAuth, (req, res) => res.json({ user: req.authUser }));

  app.get("/api/events", (req, res) => {
    const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const category = typeof req.query.category === "string" ? req.query.category.trim() : "";
    const cacheKey = JSON.stringify([query, category]);
    const cached = eventCache.get<ReturnType<typeof publicEvent>[]>(cacheKey);
    if (cached) return res.json({ events: cached });
    const conditions = ["e.start_at > ?"];
    const params: (string | number)[] = [new Date().toISOString()];
    if (query) {
      conditions.push("(e.title LIKE ? OR e.description LIKE ? OR e.location LIKE ?)");
      params.push(`%${query}%`, `%${query}%`, `%${query}%`);
    }
    if (category) {
      conditions.push("e.category = ?");
      params.push(category);
    }
    const rows = db.prepare(`
      SELECT e.*, u.name AS organizer_name,
        (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'paid') AS tickets_sold
      FROM events e JOIN users u ON u.id = e.creator_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY e.start_at ASC LIMIT 100
    `).all(...params) as DbEvent[];
    const events = rows.map(publicEvent);
    eventCache.set(cacheKey, events);
    res.json({ events });
  });

  app.get("/api/events/:eventId", (req, res) => {
    const event = db.prepare(`
      SELECT e.*, u.name AS organizer_name,
        (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'paid') AS tickets_sold
      FROM events e JOIN users u ON u.id = e.creator_id WHERE e.id = ?
    `).get(req.params.eventId) as DbEvent | undefined;
    if (!event) throw new HttpError(404, "Event not found", "EVENT_NOT_FOUND");
    res.json({ event: publicEvent(event) });
  });

  app.post("/api/events", requireAuth, requireRole("creator"), (req, res) => {
    const input = parseOrThrow(eventSchema, req.body);
    const start = new Date(input.startAt);
    const end = new Date(input.endAt);
    if (start.getTime() <= Date.now() || end <= start) throw new HttpError(400, "The event must start in the future and end after it starts", "INVALID_EVENT_DATES");
    const id = randomUUID();
    db.prepare(`
      INSERT INTO events (id, creator_id, title, description, category, location, image_url, start_at, end_at, price, capacity, reminders_before, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, req.authUser!.id, input.title, input.description, input.category, input.location, input.imageUrl, start.toISOString(), end.toISOString(), input.price, input.capacity, JSON.stringify(input.remindersBefore), new Date().toISOString());
    eventCache.flushAll();
    res.status(201).json({ event: { id, ...input, creatorId: req.authUser!.id, startAt: start.toISOString(), endAt: end.toISOString(), currency: "NGN" } });
  });

  app.patch("/api/events/:eventId", requireAuth, requireRole("creator"), (req, res) => {
    const event = db.prepare("SELECT * FROM events WHERE id = ?").get(req.params.eventId) as DbEvent | undefined;
    if (!event) throw new HttpError(404, "Event not found", "EVENT_NOT_FOUND");
    if (event.creator_id !== req.authUser!.id) throw new HttpError(403, "You can only edit your own events", "FORBIDDEN");
    const input = parseOrThrow(eventSchema, req.body);
    const start = new Date(input.startAt);
    const end = new Date(input.endAt);
    if (start.getTime() <= Date.now() || end <= start) throw new HttpError(400, "The event must start in the future and end after it starts", "INVALID_EVENT_DATES");
    if (input.price !== event.price && db.prepare("SELECT 1 FROM tickets WHERE event_id = ? AND status = 'paid'").get(event.id)) {
      throw new HttpError(409, "Price cannot change after tickets have been sold", "EVENT_HAS_SALES");
    }
    db.prepare(`
      UPDATE events SET title = ?, description = ?, category = ?, location = ?, image_url = ?, start_at = ?, end_at = ?, price = ?, capacity = ?, reminders_before = ?
      WHERE id = ?
    `).run(input.title, input.description, input.category, input.location, input.imageUrl, start.toISOString(), end.toISOString(), input.price, input.capacity, JSON.stringify(input.remindersBefore), event.id);
    eventCache.flushAll();
    res.json({ event: { id: event.id, ...input, creatorId: event.creator_id, startAt: start.toISOString(), endAt: end.toISOString(), currency: "NGN" } });
  });

  app.post("/api/events/:eventId/tickets", requireAuth, requireRole("attendee"), async (req, res) => {
    const event = db.prepare("SELECT * FROM events WHERE id = ?").get(req.params.eventId) as DbEvent | undefined;
    if (!event) throw new HttpError(404, "Event not found", "EVENT_NOT_FOUND");
    if (new Date(event.start_at).getTime() <= Date.now()) throw new HttpError(400, "Ticket sales for this event have ended", "EVENT_STARTED");
    const existing = db.prepare("SELECT id, status, reference FROM tickets WHERE event_id = ? AND user_id = ?")
      .get(event.id, req.authUser!.id) as { id: string; status: string; reference: string } | undefined;
    if (existing) throw new HttpError(409, existing.status === "paid" ? "You already have a ticket for this event" : "You already have a pending booking", "TICKET_EXISTS");
    if (event.capacity !== null) {
      const sold = db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE event_id = ? AND status IN ('paid', 'pending')").get(event.id) as { count: number };
      if (sold.count >= event.capacity) throw new HttpError(409, "This event is sold out", "SOLD_OUT");
    }

    const ticketId = randomUUID();
    const reference = `evt_${randomBytes(12).toString("hex")}`;
    const createdAt = new Date().toISOString();
    const isFree = event.price === 0;
    db.prepare(`
      INSERT INTO tickets (id, event_id, user_id, status, amount, reference, created_at, paid_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(ticketId, event.id, req.authUser!.id, isFree ? "paid" : "pending", event.price, reference, createdAt, isFree ? createdAt : null);

    let authorizationUrl: string | undefined;
    if (isFree) {
      addReminders(db, req.authUser!.id, event.id, JSON.parse(event.reminders_before) as number[], event.start_at);
      eventCache.flushAll();
    } else {
      if (!config.paystackSecret) {
        db.prepare("DELETE FROM tickets WHERE id = ?").run(ticketId);
        throw new HttpError(503, "Payments are not configured yet. Please contact the event organizer.", "PAYSTACK_NOT_CONFIGURED");
      }
      try {
        authorizationUrl = await initializePaystack(config.paystackSecret, req.authUser!.email, event.price, reference, config.callbackUrl, ticketId, event.id);
      } catch (error) {
        db.prepare("DELETE FROM tickets WHERE id = ? AND status = 'pending'").run(ticketId);
        throw error;
      }
    }
    res.status(201).json({ ticket: { id: ticketId, eventId: event.id, status: isFree ? "paid" : "pending", amount: event.price, reference }, authorizationUrl });
  });

  app.get("/api/tickets", requireAuth, requireRole("attendee"), (req, res) => {
    const tickets = db.prepare(`
      SELECT t.id, t.status, t.amount, t.reference, t.created_at, t.paid_at, t.scanned_at,
        e.id AS event_id, e.title, e.location, e.start_at, e.end_at, u.name AS organizer_name
      FROM tickets t JOIN events e ON e.id = t.event_id JOIN users u ON u.id = e.creator_id
      WHERE t.user_id = ? ORDER BY e.start_at ASC
    `).all(req.authUser!.id) as Array<Record<string, string | number | null>>;
    res.json({ tickets: tickets.map((ticket) => ({
      id: ticket.id, status: ticket.status, amount: ticket.amount, reference: ticket.reference,
      createdAt: ticket.created_at, paidAt: ticket.paid_at, scannedAt: ticket.scanned_at,
      event: { id: ticket.event_id, title: ticket.title, location: ticket.location, startAt: ticket.start_at, endAt: ticket.end_at, organizerName: ticket.organizer_name },
    })) });
  });

  app.get("/api/tickets/:ticketId/qr", requireAuth, requireRole("attendee"), async (req, res) => {
    const ticket = db.prepare("SELECT id, event_id, status FROM tickets WHERE id = ? AND user_id = ?")
      .get(req.params.ticketId, req.authUser!.id) as { id: string; event_id: string; status: string } | undefined;
    if (!ticket) throw new HttpError(404, "Ticket not found", "TICKET_NOT_FOUND");
    if (ticket.status !== "paid") throw new HttpError(409, "A QR code is available after payment is confirmed", "TICKET_NOT_PAID");
    const signature = ticketSignature(ticket.id, ticket.event_id, config.qrSecret);
    const qrData = `eventful:ticket:${ticket.id}:${signature}`;
    res.json({ qrData, dataUrl: await QRCode.toDataURL(qrData, { width: 320, margin: 2, errorCorrectionLevel: "M" }) });
  });

  app.post("/api/tickets/:ticketId/verify", requireAuth, requireRole("creator"), (req, res) => {
    const body = z.object({ qrData: z.string().min(1).max(1000) }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, "Provide the scanned QR code content", "INVALID_INPUT");
    const ticket = db.prepare(`
      SELECT t.id, t.event_id, t.user_id, t.status, t.scanned_at, e.creator_id, u.name AS attendee_name
      FROM tickets t JOIN events e ON e.id = t.event_id JOIN users u ON u.id = t.user_id WHERE t.id = ?
    `).get(req.params.ticketId) as { id: string; event_id: string; user_id: string; status: string; scanned_at: string | null; creator_id: string; attendee_name: string } | undefined;
    if (!ticket) throw new HttpError(404, "Ticket not found", "TICKET_NOT_FOUND");
    if (ticket.creator_id !== req.authUser!.id) throw new HttpError(403, "This ticket belongs to another creator's event", "FORBIDDEN");
    const match = body.data.qrData.match(/^eventful:ticket:([^:]+):([a-f0-9]{64})$/);
    if (!match || match[1] !== ticket.id) throw new HttpError(400, "This QR code is not valid for the selected ticket", "INVALID_QR");
    const expected = Buffer.from(ticketSignature(ticket.id, ticket.event_id, config.qrSecret));
    const received = Buffer.from(match[2]);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) throw new HttpError(400, "This QR code is invalid or has been altered", "INVALID_QR");
    if (ticket.status !== "paid") throw new HttpError(409, "Payment has not been confirmed for this ticket", "TICKET_NOT_PAID");
    const alreadyScanned = ticket.scanned_at !== null;
    if (!alreadyScanned) db.prepare("UPDATE tickets SET scanned_at = ? WHERE id = ? AND scanned_at IS NULL").run(new Date().toISOString(), ticket.id);
    res.json({ valid: true, alreadyScanned, attendeeName: ticket.attendee_name, ticketId: ticket.id });
  });

  app.put("/api/events/:eventId/reminders", requireAuth, requireRole("attendee"), (req, res) => {
    const input = parseOrThrow(reminderSchema, req.body);
    const event = db.prepare("SELECT id, start_at FROM events WHERE id = ?").get(req.params.eventId) as { id: string; start_at: string } | undefined;
    if (!event) throw new HttpError(404, "Event not found", "EVENT_NOT_FOUND");
    if (new Date(event.start_at).getTime() <= Date.now()) throw new HttpError(400, "Reminders are unavailable after an event starts", "EVENT_STARTED");
    const ticket = db.prepare("SELECT 1 FROM tickets WHERE event_id = ? AND user_id = ? AND status = 'paid'").get(event.id, req.authUser!.id);
    if (!ticket) throw new HttpError(403, "Buy a ticket before setting event reminders", "TICKET_REQUIRED");
    const transaction = db.transaction(() => {
      db.prepare("DELETE FROM reminders WHERE event_id = ? AND user_id = ? AND status = 'pending'").run(event.id, req.authUser!.id);
      addReminders(db, req.authUser!.id, event.id, input.minutesBefore, event.start_at);
    });
    transaction();
    res.json({ minutesBefore: [...new Set(input.minutesBefore)] });
  });

  app.get("/api/notifications", requireAuth, (req, res) => {
    const notifications = db.prepare(`
      SELECT n.id, n.title, n.message, n.created_at, n.read_at, n.event_id, e.title AS event_title
      FROM notifications n LEFT JOIN events e ON e.id = n.event_id
      WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT 50
    `).all(req.authUser!.id);
    res.json({ notifications });
  });

  app.patch("/api/notifications/:notificationId/read", requireAuth, (req, res) => {
    const updated = db.prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?")
      .run(new Date().toISOString(), req.params.notificationId, req.authUser!.id);
    if (!updated.changes) throw new HttpError(404, "Notification not found", "NOTIFICATION_NOT_FOUND");
    res.json({ success: true });
  });

  app.get("/api/creator/events", requireAuth, requireRole("creator"), (req, res) => {
    const events = db.prepare(`
      SELECT e.*, (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'paid') AS tickets_sold,
        (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'paid' AND t.scanned_at IS NOT NULL) AS tickets_scanned
      FROM events e WHERE e.creator_id = ? ORDER BY e.start_at DESC
    `).all(req.authUser!.id) as Array<DbEvent & { tickets_scanned: number }>;
    const results = events.map((event) => {
      const attendees = db.prepare(`
        SELECT t.id AS ticket_id, t.status, t.amount, t.reference, t.paid_at, t.scanned_at, u.name, u.email
        FROM tickets t JOIN users u ON u.id = t.user_id WHERE t.event_id = ? ORDER BY t.created_at DESC
      `).all(event.id);
      return { ...publicEvent(event), ticketsScanned: event.tickets_scanned, attendees };
    });
    res.json({ events: results });
  });

  app.get("/api/creator/analytics", requireAuth, requireRole("creator"), (req, res) => {
    const totals = db.prepare(`
      SELECT COUNT(DISTINCT CASE WHEN t.status = 'paid' THEN t.user_id END) AS attendees,
        COUNT(CASE WHEN t.status = 'paid' THEN 1 END) AS ticketsSold,
        COUNT(CASE WHEN t.status = 'paid' AND t.scanned_at IS NOT NULL THEN 1 END) AS ticketsScanned,
        COALESCE(SUM(CASE WHEN t.status = 'paid' THEN t.amount ELSE 0 END), 0) AS revenue
      FROM events e LEFT JOIN tickets t ON t.event_id = e.id WHERE e.creator_id = ?
    `).get(req.authUser!.id);
    const events = db.prepare(`
      SELECT e.id, e.title, e.start_at,
        COUNT(CASE WHEN t.status = 'paid' THEN 1 END) AS tickets_sold,
        COUNT(DISTINCT CASE WHEN t.status = 'paid' THEN t.user_id END) AS attendees,
        COUNT(CASE WHEN t.status = 'paid' AND t.scanned_at IS NOT NULL THEN 1 END) AS tickets_scanned,
        COALESCE(SUM(CASE WHEN t.status = 'paid' THEN t.amount ELSE 0 END), 0) AS revenue
      FROM events e LEFT JOIN tickets t ON t.event_id = e.id WHERE e.creator_id = ?
      GROUP BY e.id ORDER BY e.start_at DESC
    `).all(req.authUser!.id);
    res.json({ totals, events });
  });

  app.get("/api/payments/verify/:reference", requireAuth, requireRole("attendee"), async (req, res) => {
    if (!config.paystackSecret) throw new HttpError(503, "Payments are not configured", "PAYSTACK_NOT_CONFIGURED");
    const ticket = db.prepare("SELECT id, user_id, status, reference FROM tickets WHERE reference = ?").get(req.params.reference) as
      | { id: string; user_id: string; status: string; reference: string }
      | undefined;
    if (!ticket || ticket.user_id !== req.authUser!.id) throw new HttpError(404, "Payment reference not found", "TICKET_NOT_FOUND");
    if (ticket.status === "paid") return res.json({ status: "paid", ticketId: ticket.id });
    const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(ticket.reference)}`, {
      headers: { Authorization: `Bearer ${config.paystackSecret}` },
    });
    const body = await response.json() as { status?: boolean; message?: string; data?: { status?: string; reference?: string; amount?: number; currency?: string } };
    if (!response.ok || !body.status || body.data?.reference !== ticket.reference) {
      throw new HttpError(502, body.message ?? "Could not verify this payment with Paystack", "PAYSTACK_VERIFICATION_FAILED");
    }
    if (body.data.status === "success") settlePayment(db, ticket.reference, body.data.amount, body.data.currency);
    const status = (db.prepare("SELECT status FROM tickets WHERE id = ?").get(ticket.id) as { status: string }).status;
    res.json({ status, ticketId: ticket.id });
  });

  app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "eventful-api" }));

  if (process.env.NODE_ENV === "production") {
    const staticPath = resolve(process.cwd(), "dist", "client");
    if (existsSync(staticPath)) {
      app.use(express.static(staticPath));
      app.get("/{*path}", (_req, res) => res.sendFile(resolve(staticPath, "index.html")));
    }
  }

  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : "Something went wrong";
    if (status >= 500) console.error(error);
    res.status(status).json({ error: { code: error instanceof HttpError ? error.code : "INTERNAL_ERROR", message } });
  };
  app.use(errorHandler);
  return app;
}

function settlePayment(db: EventfulDatabase, reference: string, amount?: number, currency?: string) {
  const ticket = db.prepare(`
    SELECT t.id, t.event_id, t.user_id, t.amount, t.status, e.start_at, e.reminders_before
    FROM tickets t JOIN events e ON e.id = t.event_id WHERE t.reference = ?
  `).get(reference) as { id: string; event_id: string; user_id: string; amount: number; status: string; start_at: string; reminders_before: string } | undefined;
  if (!ticket) return;
  if (ticket.status === "paid") return;
  if (amount !== undefined && amount !== ticket.amount * 100) return;
  if (currency && currency !== "NGN") return;
  const now = new Date().toISOString();
  const transaction = db.transaction(() => {
    db.prepare("UPDATE tickets SET status = 'paid', paid_at = ? WHERE id = ? AND status = 'pending'").run(now, ticket.id);
    addReminders(db, ticket.user_id, ticket.event_id, JSON.parse(ticket.reminders_before) as number[], ticket.start_at);
  });
  transaction();
}
