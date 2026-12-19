# Eventful

Eventful is a TypeScript event-discovery and ticketing application. Attendees can discover events, reserve free tickets or pay through Paystack, receive in-app reminders, and present signed QR tickets at the door. Organizers can publish and share events, review ticket holders, scan attendees, and view sales and check-in analytics.

## Features

- Separate attendee and event-creator accounts, JWT authentication, and role-based API authorization.
- Searchable, categorized events; event sharing through the Web Share API with a copy-link fallback.
- Paid and free ticket flows. Paid checkout uses Paystack transaction initialization, server-side verification, and signed webhooks.
- A unique signed QR code for each paid ticket, with camera-based scanning and a manual-code fallback for event check-in.
- Event creator reminder defaults and attendee-selected reminders (one hour, one day, one week, or a custom interval). A once-a-minute worker creates in-app notifications.
- Organizer dashboard with paid ticket, attendee, revenue, and QR check-in totals, plus per-event ticket-holder details.
- Short-lived event-list caching, API and authentication rate limits, request validation, and Swagger API docs.
- SQLite persistence and focused API integration tests.

Amounts are whole Nigerian naira (NGN); Paystack receives the equivalent amount in kobo. Reminders are delivered to the Eventful in-app notification center. Email/SMS delivery is not configured.

## Requirements

- Node.js 22 or later
- npm 10 or later
- A Paystack test or live secret key to enable paid checkout

## Run locally

```bash
npm install
cp .env.example .env
npm run dev
```

The Vite app runs at [http://localhost:5173](http://localhost:5173), the API at [http://localhost:3000](http://localhost:3000), and Swagger documentation at [http://localhost:3000/api/docs/](http://localhost:3000/api/docs/). The development server proxies API requests to the backend.

Set `PAYSTACK_SECRET_KEY` in `.env` to a Paystack test secret to try a paid ticket. Configure the Paystack webhook URL as `https://your-public-host/api/payments/webhook`. For local webhook testing, use a secure tunnel to expose port 3000. Free events work without Paystack credentials.

### Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | No | API port (default `3000`) |
| `DATABASE_PATH` | No | SQLite file path (default `./data/eventful.sqlite`) |
| `JWT_SECRET` | Production | Secret for signing seven-day access tokens |
| `TICKET_QR_SECRET` | Production | Separate secret for signing admission QR codes |
| `APP_URL` | No | Allowed frontend origin (default `http://localhost:5173`) |
| `PAYSTACK_SECRET_KEY` | For paid events | Paystack test or live API secret |
| `PAYSTACK_CALLBACK_URL` | No | URL Paystack redirects to after checkout |

Use long, unique random values for both secrets. Never commit `.env` or use a live Paystack key in development.

## Commands

```bash
npm run dev        # Start API and frontend in watch mode
npm run typecheck  # Type-check API and frontend
npm test           # Run API integration tests
npm run build      # Build the API and production frontend
npm start          # Start the production server
```

## Deploy

The included `Dockerfile` builds the frontend and API in one container. Persist the SQLite data directory between deployments and set `DATABASE_PATH` to a file on that persistent volume. Configure `JWT_SECRET`, `TICKET_QR_SECRET`, `APP_URL`, and your Paystack credentials as deployment secrets/environment variables. Point the Paystack webhook to `/api/payments/webhook`.

For a Render web service, connect the GitHub repository, use `npm ci && npm run build` as the build command and `npm start` as the start command. Attach a persistent disk (for example, mounted at `/var/data`) and set `DATABASE_PATH=/var/data/eventful.sqlite`. Set the environment variables above in the Render dashboard. SQLite is appropriate for a single application instance; use a shared database and distributed job/cache services before scaling to multiple instances.

To submit, create a GitHub repository, push this project, deploy it, test the deployed health endpoint at `/api/health`, Swagger UI at `/api/docs/`, and submit the live app and repository links through the provided form.

## API overview

All API routes are under `/api`. Authenticated requests use `Authorization: Bearer <token>`.

- `POST /auth/register`, `POST /auth/login`, `GET /auth/me`
- `GET /events`, `GET /events/:eventId`, `POST /events`, `PATCH /events/:eventId`
- `POST /events/:eventId/tickets`, `GET /tickets`, `GET /tickets/:ticketId/qr`
- `POST /tickets/:ticketId/verify`, `PUT /events/:eventId/reminders`
- `GET /notifications`, `PATCH /notifications/:notificationId/read`
- `GET /creator/events`, `GET /creator/analytics`
- `GET /payments/verify/:reference`, `POST /payments/webhook`
- `GET /health`; interactive API documentation at `/api/docs/`

## Security notes

The payment success route and Paystack webhook only mark a ticket paid after Paystack confirms its reference, amount and currency. QR tokens are HMAC-signed and checked against the ticket and event; a ticket can only be checked in by the event's creator. Do not expose server secrets to the frontend. The default SQLite setup and in-memory rate limiter are designed for a single server instance.
