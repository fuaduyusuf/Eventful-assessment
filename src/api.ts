export type Role = "creator" | "attendee";
export type User = { id: string; name: string; email: string; role: Role };
export type EventItem = {
  id: string;
  creatorId: string;
  title: string;
  description: string;
  category: string;
  location: string;
  imageUrl: string;
  startAt: string;
  endAt: string;
  price: number;
  currency: string;
  capacity: number | null;
  remindersBefore: number[];
  organizerName?: string;
  ticketsSold?: number;
  ticketsScanned?: number;
  attendees?: Array<{
    ticket_id: string;
    status: string;
    amount: number;
    reference: string;
    paid_at: string | null;
    scanned_at: string | null;
    name: string;
    email: string;
  }>;
};
export type Ticket = {
  id: string;
  status: string;
  amount: number;
  reference: string;
  createdAt: string;
  paidAt: string | null;
  scannedAt: string | null;
  event: Pick<EventItem, "id" | "title" | "location" | "startAt" | "endAt" | "organizerName">;
};
export type NotificationItem = {
  id: string;
  title: string;
  message: string;
  created_at: string;
  read_at: string | null;
  event_id: string | null;
  event_title: string | null;
};
export type Analytics = {
  totals: { attendees: number; ticketsSold: number; ticketsScanned: number; revenue: number };
  events: Array<{
    id: string;
    title: string;
    start_at: string;
    tickets_sold: number;
    attendees: number;
    tickets_scanned: number;
    revenue: number;
  }>;
};

const API_URL = import.meta.env.VITE_API_URL ?? "";

export class ApiError extends Error {
  constructor(message: string, public status: number, public code: string) {
    super(message);
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem("eventful_token");
  const response = await fetch(`${API_URL}/api${path}`, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  const data = await response.json().catch(() => ({})) as { error?: { message?: string; code?: string } };
  if (!response.ok) {
    throw new ApiError(data.error?.message ?? "The request could not be completed", response.status, data.error?.code ?? "REQUEST_FAILED");
  }
  return data as T;
}

export const api = {
  register: (input: { name: string; email: string; password: string; role: Role }) =>
    request<{ user: User; token: string }>("/auth/register", { method: "POST", body: JSON.stringify(input) }),
  login: (input: { email: string; password: string }) =>
    request<{ user: User; token: string }>("/auth/login", { method: "POST", body: JSON.stringify(input) }),
  me: () => request<{ user: User }>("/auth/me"),
  events: (params: { q?: string; category?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.q) query.set("q", params.q);
    if (params.category) query.set("category", params.category);
    return request<{ events: EventItem[] }>(`/events${query.size ? `?${query}` : ""}`);
  },
  createEvent: (input: Record<string, unknown>) =>
    request<{ event: EventItem }>("/events", { method: "POST", body: JSON.stringify(input) }),
  book: (eventId: string) => request<{ ticket: { id: string; status: string }; authorizationUrl?: string }>(`/events/${eventId}/tickets`, { method: "POST" }),
  tickets: () => request<{ tickets: Ticket[] }>("/tickets"),
  qr: (ticketId: string) => request<{ qrData: string; dataUrl: string }>(`/tickets/${ticketId}/qr`),
  reminders: (eventId: string, minutesBefore: number[]) =>
    request<{ minutesBefore: number[] }>(`/events/${eventId}/reminders`, { method: "PUT", body: JSON.stringify({ minutesBefore }) }),
  notifications: () => request<{ notifications: NotificationItem[] }>("/notifications"),
  readNotification: (id: string) => request<{ success: boolean }>(`/notifications/${id}/read`, { method: "PATCH" }),
  creatorEvents: () => request<{ events: EventItem[] }>("/creator/events"),
  analytics: () => request<Analytics>("/creator/analytics"),
  verifyTicket: (ticketId: string, qrData: string) =>
    request<{ valid: boolean; alreadyScanned: boolean; attendeeName: string; ticketId: string }>(`/tickets/${ticketId}/verify`, {
      method: "POST",
      body: JSON.stringify({ qrData }),
    }),
  verifyPayment: (reference: string) => request<{ status: string; ticketId: string }>(`/payments/verify/${encodeURIComponent(reference)}`),
};
