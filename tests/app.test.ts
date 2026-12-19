import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import request from "supertest";
import { createApp, dispatchDueReminders } from "../server/app.js";
import { createDatabase, type EventfulDatabase } from "../server/database.js";

describe("Eventful API", () => {
  let db: EventfulDatabase;
  let app: ReturnType<typeof createApp>;
  let creatorToken: string;
  let attendeeToken: string;
  let eventId: string;

  beforeEach(async () => {
    db = createDatabase(":memory:");
    app = createApp(db, {
      jwtSecret: "test-jwt-secret",
      qrSecret: "test-qr-secret",
      callbackUrl: "http://localhost:5173",
      appUrl: "http://localhost:5173",
    });

    const creator = await request(app).post("/api/auth/register").send({
      name: "Event Host",
      email: "host@example.test",
      password: "password-123",
      role: "creator",
    });
    creatorToken = creator.body.token as string;
    const attendee = await request(app).post("/api/auth/register").send({
      name: "Event Guest",
      email: "guest@example.test",
      password: "password-123",
      role: "attendee",
    });
    attendeeToken = attendee.body.token as string;

    const startAt = new Date(Date.now() + 2 * 60 * 60_000);
    const endAt = new Date(startAt.getTime() + 2 * 60 * 60_000);
    const created = await request(app).post("/api/events").set("Authorization", `Bearer ${creatorToken}`).send({
      title: "Lagos After Hours",
      description: "An evening of live music, local artists and good company.",
      category: "Music",
      location: "Victoria Island, Lagos",
      imageUrl: "",
      startAt: startAt.toISOString(),
      endAt: endAt.toISOString(),
      price: 0,
      capacity: 20,
      remindersBefore: [10080],
    });
    expect(created.status).toBe(201);
    eventId = created.body.event.id as string;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    db.close();
  });

  it("supports role-aware registration, event publishing, free ticketing and signed QR check-in", async () => {
    const docs = await request(app).get("/api/docs/");
    expect(docs.status).toBe(200);
    expect(docs.text).toContain("swagger-ui");

    const forbidden = await request(app).post("/api/events").set("Authorization", `Bearer ${attendeeToken}`).send({});
    expect(forbidden.status).toBe(403);

    const listing = await request(app).get("/api/events");
    expect(listing.status).toBe(200);
    expect(listing.body.events).toHaveLength(1);
    expect(listing.body.events[0].title).toBe("Lagos After Hours");

    const booking = await request(app).post(`/api/events/${eventId}/tickets`).set("Authorization", `Bearer ${attendeeToken}`);
    expect(booking.status).toBe(201);
    expect(booking.body.ticket.status).toBe("paid");
    const ticketId = booking.body.ticket.id as string;

    const qr = await request(app).get(`/api/tickets/${ticketId}/qr`).set("Authorization", `Bearer ${attendeeToken}`);
    expect(qr.status).toBe(200);
    expect(qr.body.dataUrl).toMatch(/^data:image\/png;base64,/);

    const verified = await request(app).post(`/api/tickets/${ticketId}/verify`)
      .set("Authorization", `Bearer ${creatorToken}`).send({ qrData: qr.body.qrData });
    expect(verified.status).toBe(200);
    expect(verified.body).toMatchObject({ valid: true, alreadyScanned: false, attendeeName: "Event Guest" });

    const duplicateScan = await request(app).post(`/api/tickets/${ticketId}/verify`)
      .set("Authorization", `Bearer ${creatorToken}`).send({ qrData: qr.body.qrData });
    expect(duplicateScan.body.alreadyScanned).toBe(true);

    const analytics = await request(app).get("/api/creator/analytics").set("Authorization", `Bearer ${creatorToken}`);
    expect(analytics.body.totals).toMatchObject({ attendees: 1, ticketsSold: 1, ticketsScanned: 1, revenue: 0 });
  });

  it("rejects altered QR codes and prevents creators from reading other creators' attendance", async () => {
    const booking = await request(app).post(`/api/events/${eventId}/tickets`).set("Authorization", `Bearer ${attendeeToken}`);
    const ticketId = booking.body.ticket.id as string;
    const qr = await request(app).get(`/api/tickets/${ticketId}/qr`).set("Authorization", `Bearer ${attendeeToken}`);

    const forged = await request(app).post(`/api/tickets/${ticketId}/verify`)
      .set("Authorization", `Bearer ${creatorToken}`).send({ qrData: `${qr.body.qrData.slice(0, -1)}0` });
    expect(forged.status).toBe(400);

    const otherCreator = await request(app).post("/api/auth/register").send({
      name: "Another Host",
      email: "another@example.test",
      password: "password-123",
      role: "creator",
    });
    const unauthorized = await request(app).post(`/api/tickets/${ticketId}/verify`)
      .set("Authorization", `Bearer ${otherCreator.body.token}`).send({ qrData: qr.body.qrData });
    expect(unauthorized.status).toBe(403);
  });

  it("dispatches due reminders once and creates an in-app notification", async () => {
    await request(app).post(`/api/events/${eventId}/tickets`).set("Authorization", `Bearer ${attendeeToken}`);
    expect(dispatchDueReminders(db, new Date(Date.now() + 2_000))).toBe(1);
    expect(dispatchDueReminders(db, new Date(Date.now() + 3_000))).toBe(0);

    const notifications = await request(app).get("/api/notifications").set("Authorization", `Bearer ${attendeeToken}`);
    expect(notifications.body.notifications).toHaveLength(1);
    expect(notifications.body.notifications[0].title).toBe("Your event is coming up");
  });

  it("does not leave a pending ticket when paid checkout is not configured", async () => {
    const startAt = new Date(Date.now() + 24 * 60 * 60_000);
    const paidEvent = await request(app).post("/api/events").set("Authorization", `Bearer ${creatorToken}`).send({
      title: "A Ticketed Night",
      description: "A ticketed evening with music and performances.",
      category: "Arts & culture",
      location: "Lagos",
      startAt: startAt.toISOString(),
      endAt: new Date(startAt.getTime() + 60 * 60_000).toISOString(),
      price: 5000,
      remindersBefore: [],
    });

    const booking = await request(app).post(`/api/events/${paidEvent.body.event.id}/tickets`).set("Authorization", `Bearer ${attendeeToken}`);
    expect(booking.status).toBe(503);
    expect(db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE status = 'pending'").get()).toMatchObject({ count: 0 });
  });

  it("initializes Paystack checkout and only settles a payment with a valid signed, matching webhook", async () => {
    const startAt = new Date(Date.now() + 24 * 60 * 60_000);
    const paidEvent = await request(app).post("/api/events").set("Authorization", `Bearer ${creatorToken}`).send({
      title: "Lagos Live Sessions",
      description: "An intimate ticketed evening with local live music.",
      category: "Music",
      location: "Lagos",
      startAt: startAt.toISOString(),
      endAt: new Date(startAt.getTime() + 2 * 60 * 60_000).toISOString(),
      price: 2500,
      remindersBefore: [1440],
    });
    const paidApp = createApp(db, {
      jwtSecret: "test-jwt-secret",
      qrSecret: "test-qr-secret",
      paystackSecret: "paystack-test-secret",
      callbackUrl: "http://localhost:5173",
      appUrl: "http://localhost:5173",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: true,
      data: { authorization_url: "https://checkout.paystack.com/test" },
    }), { status: 200, headers: { "Content-Type": "application/json" } })));

    const booking = await request(paidApp).post(`/api/events/${paidEvent.body.event.id}/tickets`)
      .set("Authorization", `Bearer ${attendeeToken}`);
    expect(booking.status).toBe(201);
    expect(booking.body.ticket.status).toBe("pending");
    expect(booking.body.authorizationUrl).toBe("https://checkout.paystack.com/test");
    expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ method: "POST" });

    const reference = booking.body.ticket.reference as string;
    const webhook = JSON.stringify({
      event: "charge.success",
      data: { reference, status: "success", amount: 250000, currency: "NGN" },
    });
    const signature = createHmac("sha512", "paystack-test-secret").update(webhook).digest("hex");
    const settled = await request(paidApp).post("/api/payments/webhook").set("x-paystack-signature", signature)
      .set("Content-Type", "application/json").send(webhook);
    expect(settled.status).toBe(200);
    expect(db.prepare("SELECT status FROM tickets WHERE reference = ?").get(reference)).toMatchObject({ status: "paid" });

    const forged = await request(paidApp).post("/api/payments/webhook").set("x-paystack-signature", "not-a-valid-signature")
      .set("Content-Type", "application/json").send(webhook);
    expect(forged.status).toBe(401);
  });
});
