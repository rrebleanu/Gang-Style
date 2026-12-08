# Gang Style Barber Shop

Full-stack booking and salon management web app built for **Gang Style Barber Shop (Giurgiu)**.

## Video Demo

[![Watch Gang Style Demo on YouTube](https://img.youtube.com/vi/wmVV9-2Nmy0/maxresdefault.jpg)](https://youtu.be/wmVV9-2Nmy0)

▶ **[Watch Full Walkthrough on YouTube](https://youtu.be/wmVV9-2Nmy0)**

## Overview

Replaces manual phone/message scheduling and commission-based booking platforms with a dedicated storefront and internal salon management portal:

- **Public pages & booking (`/`, `/:slug`):** salon overview, barber profiles (`/filip`, `/sebi`), portfolio photos, and real-time slot booking for guests or registered clients.
- **Client dashboard (`/dashboard`):** upcoming bookings, booking history, 1-click in-place rescheduling, free cancellation up to 3 hours before the visit, and optional 2FA setup.
- **Barber dashboard (`/dashboard`):** personal daily/weekly agenda with search, edit/reschedule/cancel actions, manual phone bookings, time-off blocking, portfolio uploads, and blocked clients list.
- **Admin panel (`/admin`):** salon KPIs, barber/referral stats, client list, full Services CRUD, full agenda, and blocked clients management.

## Screenshots

| Public Landing Page | Online Booking Flow |
| :---: | :---: |
| <img src="docs/screenshots/01-landing.png" alt="Public Landing Page" width="100%" /> | <img src="docs/screenshots/02-booking.png" alt="Online Booking Flow" width="100%" /> |

| Barber Agenda Dashboard | Admin Panel & KPIs |
| :---: | :---: |
| <img src="docs/screenshots/03-barber-dashboard.png" alt="Barber Agenda Dashboard" width="100%" /> | <img src="docs/screenshots/04-admin-panel.png" alt="Admin Panel & KPIs" width="100%" /> |

## Tech Stack

- **Frontend:** Angular 21.2 (Standalone Components, Signals), TypeScript 5.9, RxJS 7.8, SCSS
- **Backend:** Java 21, Spring Boot 3.4.3, Spring Security, Bean Validation, JJWT 0.12.6
- **Database:** MongoDB 6+/7+ (Spring Data MongoDB)
- **Auth:** JWT (`HttpOnly` cookie + Bearer), BCrypt, 2FA (Google Authenticator / TOTP)

## Architecture & Project Structure

Single repository with an Angular frontend in the root and a Spring Boot REST API in `backend/`:

```text
.
├── src/app/
│   ├── core/          # config, guards, interceptors, API services
│   ├── features/      # public, booking (/:slug), auth + verify-2fa, portal (dashboard/admin), legal
│   └── shared/        # header, footer, barber-card, 2FA modal, models
├── proxy.conf.json    # forwards /api/* to http://localhost:8080 in dev
└── backend/
    └── src/main/java/ro/gangstyle/api/
        ├── config/    # SecurityConfig, DataInitializer (dev profile only)
        ├── controller/# Auth, Appointments, Availability, Barbers, Services, Admin
        ├── service/   # booking rules, overlap checks, availability, email
        ├── repository/# MongoDB repositories
        ├── model/     # User, Barber, ServicePackage, Appointment, RevokedToken
        ├── dto/       # validated request/response DTOs
        ├── security/  # JwtUtil, JwtAuthenticationFilter, ApiRateLimiter, TotpService
        └── exception/ # GlobalExceptionHandler and custom exceptions
```

**MongoDB collections:** `users`, `barbers`, `services`, `appointments`, and `revoked_tokens` (revoked JWTs after logout).

## Running Locally

**Prerequisites:** Node.js 20+, npm 10+, Java 21, Maven 3.9+ (or IntelliJ IDEA), and local MongoDB on `localhost:27017`.

1. **Clone the repository:**
   ```bash
   git clone https://github.com/rrebleanu/Gang-Style.git
   cd Gang-Style
   ```
2. **Start MongoDB** locally on port `27017` (database: `gangstyle`).
3. **Start the backend** (runs on `http://localhost:8080`, defaults to `dev` profile):
   ```bash
   cd backend
   mvn spring-boot:run
   ```
   *(Or open `backend/pom.xml` in IntelliJ IDEA and run `GangStyleApiApplication`.)*
4. **Start the frontend** in a second terminal from the repository root (runs on `http://localhost:4200`):
   ```bash
   npm install
   npm start
   ```
   `proxy.conf.json` (configured in `angular.json`) automatically forwards `/api/**` requests to `http://localhost:8080`.

**Production build check:**
```bash
npm run build
cd backend && SPRING_PROFILES_ACTIVE=prod JWT_SECRET="replace-with-a-strong-32-char-secret-key" mvn spring-boot:run
```

## Environment Variables & Profiles

Configuration is split between `application-dev.properties` (used locally by default) and `application-prod.properties` (`SPRING_PROFILES_ACTIVE=prod`). No production secrets are committed to Git.

| Variable | Purpose | Required in `prod` |
| :--- | :--- | :--- |
| `SPRING_PROFILES_ACTIVE` | `dev` (default locally) or `prod` | Yes (`prod`) |
| `MONGODB_URI` | MongoDB connection string | Yes |
| `JWT_SECRET` | Secret key (min 32 characters) for signing JWT tokens | Yes |
| `JWT_EXPIRATION_MS` | Token lifetime (`7200000` = 2h in `prod`, `28800000` = 8h in `dev`) | Optional |
| `CORS_ALLOWED_ORIGINS` | Allowed frontend origins | Optional |
| `MAIL_USERNAME` / `MAIL_PASSWORD` | SMTP credentials for booking emails | Optional |

## Demo Accounts (`dev` profile only)

Created automatically on first startup when running with the `dev` profile:

| Role | Email | Password |
| :--- | :--- | :--- |
| Admin | `admin@gangstyle.ro` | `AdminPass123!` |
| Barber (Filip) | `filip@gangstyle.ro` | `FilipPass123!` |
| Barber (Sebi) | `sebi@gangstyle.ro` | `SebiPass123!` |
| Client | `client@gangstyle.ro` | `ClientPass123!` |

## Key Technical Decisions

- **Angular Standalone Components + Signals:** keeps components modular without NgModule boilerplate and updates slots, filters, and dashboard stats reactively.
- **Server-side booking rules:** checking free slots, blocking overlapping bookings, the 14-day booking window, max 2 active bookings per phone number, and the 3-hour cancellation cutoff all run on the backend in `AppointmentService` rather than trusting the browser.
- **Dev proxy (`proxy.conf.json`) & direct barber links (`/:slug`):** forwarding `/api` through the Angular dev server simplifies local and mobile testing, while direct links (`/filip`, `/sebi`) let barbers share their own booking page directly.

## Security & Authentication

- **Passwords & 2FA:** passwords are stored hashed with BCrypt, and failed logins return a generic error message. Users can enable optional 2FA with Google Authenticator (6-digit code); until the code is verified, the temporary login token can only access the 2FA verification endpoint (max 5 attempts).
- **JWT sessions & logout:** tokens expire in 2h (`prod`) / 8h (`dev`), support `HttpOnly` cookies, and on logout are saved in MongoDB (`revoked_tokens`) so they cannot be reused even after a server restart.
- **Roles & ownership (RBAC / Anti-IDOR):** new registrations always receive `ROLE_CLIENT` on the backend. Client bookings (`GET /api/appointments/my`) are loaded strictly from the logged-in user's JWT (no `?phone=` query param). Each barber can only view their own agenda and edit their own portfolio (`403 Forbidden` otherwise, with image count/size/type checks).
- **Rate limiting:** `ApiRateLimiter` returns `429 Too Many Requests` on repeated failed logins, registration spam, and public booking spam (staff accounts are exempt so barbers can log phone bookings quickly).
- **Dev vs. prod separation:** `DataInitializer` only runs in `dev`; `prod` requires `JWT_SECRET` from environment variables, uses strict CORS, and lowers logs to `INFO`.

## Future Improvements

- **Flexible / approval-based booking:** based on feedback from the salon's barbers (whose schedules change day by day), add a mode where days are closed by default and barbers either open specific hours manually or approve client booking requests.
- **Automated email reminders** before scheduled appointments.
- **Cloud storage** (e.g. S3 or Cloudinary) for barber portfolio images instead of storing them in MongoDB.
- **More automated tests** covering booking rules, permissions, and main UI flows.

## AI Usage

AI tools were used during development to speed up boilerplate, debug layout and CORS issues, and run a final security pass, while all product decisions and testing were done manually:

- **Used for:** scaffolding Angular forms and responsive styles, wiring Spring Security JWT/2FA filters and DTOs, troubleshooting mobile layouts, and reviewing security edge cases.
- **Accepted:** keeping the Angular frontend and Spring Boot backend in a single repository, switching wide Admin tables to mobile cards, and applying the security fixes (anti-IDOR on `/api/appointments/my`, barber agenda isolation, rate limiting, MongoDB token revocation, and `dev`/`prod` profiles).
- **Changed or rejected:** cleaned up unused UI controls, simplified Admin panel labels for barbers, adjusted the hero carousel and portfolio viewer layout, made "remember last barber" opt-in, and exempted staff accounts from the public booking rate limit.
