export const openApiDocument = {
  openapi: "3.0.3",
  info: {
    title: "Eventful API",
    version: "1.0.0",
    description: "Event discovery, ticketing, Paystack payments, reminders, and attendance verification.",
  },
  servers: [{ url: "/api" }],
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
  },
  paths: {
    "/auth/register": { post: { summary: "Register a creator or attendee", responses: { "201": { description: "Account created" } } } },
    "/auth/login": { post: { summary: "Sign in", responses: { "200": { description: "JWT and account returned" } } } },
    "/auth/me": { get: { security: [{ bearerAuth: [] }], summary: "Get the signed-in account", responses: { "200": { description: "Account returned" } } } },
    "/events": {
      get: { summary: "Browse upcoming events", parameters: [{ in: "query", name: "q", schema: { type: "string" } }, { in: "query", name: "category", schema: { type: "string" } }], responses: { "200": { description: "Events returned" } } },
      post: { security: [{ bearerAuth: [] }], summary: "Create an event (creator)", responses: { "201": { description: "Event created" } } },
    },
    "/events/{eventId}": {
      get: { summary: "Get event details", parameters: [{ in: "path", name: "eventId", required: true, schema: { type: "string" } }], responses: { "200": { description: "Event returned" } } },
      patch: { security: [{ bearerAuth: [] }], summary: "Update an event (owner only)", responses: { "200": { description: "Event updated" } } },
    },
    "/events/{eventId}/tickets": { post: { security: [{ bearerAuth: [] }], summary: "Reserve a free ticket or initialize a Paystack payment", responses: { "201": { description: "Ticket and optional authorization URL returned" } } } },
    "/tickets": { get: { security: [{ bearerAuth: [] }], summary: "List your tickets", responses: { "200": { description: "Tickets returned" } } } },
    "/tickets/{ticketId}/qr": { get: { security: [{ bearerAuth: [] }], summary: "Get a paid ticket QR code", responses: { "200": { description: "QR code data URL returned" } } } },
    "/tickets/{ticketId}/verify": { post: { security: [{ bearerAuth: [] }], summary: "Scan and validate a ticket (event creator)", responses: { "200": { description: "Admission result returned" } } } },
    "/events/{eventId}/reminders": { put: { security: [{ bearerAuth: [] }], summary: "Set your event reminder offsets in minutes", responses: { "200": { description: "Reminder schedule updated" } } } },
    "/creator/analytics": { get: { security: [{ bearerAuth: [] }], summary: "Ticket sales and attendance analytics", responses: { "200": { description: "Creator analytics returned" } } } },
    "/creator/events": { get: { security: [{ bearerAuth: [] }], summary: "List your events and ticket holders", responses: { "200": { description: "Creator events returned" } } } },
    "/payments/verify/{reference}": { get: { security: [{ bearerAuth: [] }], summary: "Verify a Paystack checkout", responses: { "200": { description: "Payment status returned" } } } },
  },
} as const;
