# Gang Style Barber Shop

Full-stack booking and salon management web app built for **Gang Style Barber Shop (Giurgiu)**.

## Overview

Small barbershops usually manage appointments through phone calls, paper notebooks, or third-party apps that take commissions and promote competing salons. This app provides a direct booking site and an internal management portal:

- **Public pages & booking (`/`, `/:slug`):** salon overview, barber profiles (`/filip`, `/sebi`), portfolio photos, and real-time slot booking for guests or registered clients.
- **Client dashboard (`/dashboard`):** upcoming bookings, visit history, free cancellation up to 3 hours before the visit, and optional 2FA setup.
- **Barber dashboard (`/dashboard`):** personal daily/weekly agenda with search, edit/reschedule/cancel actions, manual phone bookings, time-off blocking, portfolio uploads, and blocked clients list.
- **Admin panel (`/admin`):** salon KPIs, barber/referral stats, client list, full Services CRUD, full agenda, and blocked clients management.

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
        ├── config/    # SecurityConfig, DataInitializer (@Profile("dev"))
        ├── controller/# Auth, Appointments, Availability, Barbers, Services, Admin
        ├── service/   # booking rules, overlap checks, availability, email
        ├── repository/# MongoDB repositories
        ├── model/     # User, Barber, ServicePackage, Appointment, RevokedToken
        ├── dto/       # validated request/response DTOs
        ├── security/  # JwtUtil, JwtAuthenticationFilter, ApiRateLimiter, TotpService
        └── exception/ # GlobalExceptionHandler and custom exceptions
```

**MongoDB collections:** `users`, `barbers`, `services` *(CRUD #1)*, `appointments` *(CRUD #2)*, and `revoked_tokens` (logged-out JWTs).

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

Created automatically on first startup by `DataInitializer` (`@Profile("dev")`):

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
- **Automated SMS/WhatsApp reminders** before scheduled appointments.
- **Cloud storage** (e.g. S3 or Cloudinary) for barber portfolio images instead of storing them in MongoDB.
- **More automated tests** covering booking rules, permissions, and main UI flows.

## AI Usage

I used AI assistants during development to speed up coding, debug issues, and review security, while testing everything myself and making the final product and UX decisions:

- **What I used AI for:** generating repetitive Angular forms and responsive SCSS layouts, helping wire up Spring Security JWT/2FA filters and backend DTOs, debugging mobile layout overflows (`393px`) and proxy/CORS issues, and running a final security review.
- **What I accepted:** keeping Angular in the root with Spring Boot under `backend/` in one repo, replacing wide Admin tables with mobile cards, and applying the security review fixes (removing `?phone=` IDOR on `/api/appointments/my`, isolating barber agendas/portfolios, adding rate limiting, saving revoked JWTs in MongoDB, and splitting `dev`/`prod` profiles).
- **What I modified or rejected:** removed unfinished notification test buttons from the UI, replaced technical labels ("CRM", "Blacklist", "No-Show") with simpler Romanian terms in the Admin panel, redesigned the barber portfolio viewer so actions appear below the fullscreen photo, replaced the static hero image with an autoplay salon carousel, skipped an unnecessary cookie banner, changed "remember last barber" from auto-save to explicit opt-in, and exempted staff from the booking rate limit so barbers can enter phone bookings quickly.
