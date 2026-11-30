package ro.gangstyle.api.controller;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.web.bind.annotation.*;
import ro.gangstyle.api.dto.AppointmentRequestDto;
import ro.gangstyle.api.dto.AppointmentResponseDto;
import ro.gangstyle.api.dto.AppointmentStatusUpdateDto;
import ro.gangstyle.api.dto.AppointmentUpdateDto;
import ro.gangstyle.api.security.ApiRateLimiter;
import ro.gangstyle.api.service.AppointmentService;

import java.util.List;

/**
 * REST Controller managing salon appointments: creation, personal history,
 * barber schedule views, cancellations, and status transitions.
 */
@RestController
@RequestMapping("/api/appointments")
public class AppointmentController {

    private final AppointmentService appointmentService;
    private final ApiRateLimiter apiRateLimiter;

    public AppointmentController(AppointmentService appointmentService, ApiRateLimiter apiRateLimiter) {
        this.appointmentService = appointmentService;
        this.apiRateLimiter = apiRateLimiter;
    }

    /**
     * POST /api/appointments
     * Creates a new appointment after validating barber availability, duration, and business rules.
     *
     * Security: Public/client bookings are rate-limited per IP (default: 5 requests / 10 min)
     * to prevent automated spam from blocking the salon calendar. Authenticated staff (BARBER/ADMIN)
     * are exempt so phone bookings can be entered without friction.
     */
    @PostMapping
    public ResponseEntity<AppointmentResponseDto> createAppointment(
            @Valid @RequestBody AppointmentRequestDto request,
            Authentication authentication,
            HttpServletRequest httpRequest) {

        String authenticatedEmail = extractEmail(authentication);
        boolean isStaff = hasStaffAuthority(authentication);

        if (!isStaff) {
            String clientIp = apiRateLimiter.extractClientIp(httpRequest);
            apiRateLimiter.checkAndRecordBooking(clientIp);
        }

        AppointmentResponseDto created = appointmentService.createAppointment(request, authenticatedEmail, isStaff);
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    /**
     * GET /api/appointments/my
     * Returns all appointments belonging to the currently authenticated user.
     *
     * Security (Anti-IDOR): Intentionally does NOT accept any client-supplied email or phone
     * query parameter. Both identity and registered phone number are resolved exclusively
     * server-side from the verified JWT Authentication principal and the database user record.
     */
    @GetMapping("/my")
    public ResponseEntity<List<AppointmentResponseDto>> getMyAppointments(Authentication authentication) {
        String authenticatedEmail = extractEmail(authentication);
        List<AppointmentResponseDto> appointments = appointmentService.getMyAppointments(authenticatedEmail);
        return ResponseEntity.ok(appointments);
    }

    /**
     * GET /api/appointments
     * Lists appointments filtered optionally by barber slug and/or ISO date (YYYY-MM-DD).
     *
     * Security (Barber Chair Isolation): ROLE_ADMIN can view all barbers' schedules, whereas
     * a ROLE_BARBER is strictly scoped to their own barber slug and cannot query another barber's agenda.
     */
    @GetMapping
    public ResponseEntity<List<AppointmentResponseDto>> getAppointments(
            @RequestParam(required = false) String barber,
            @RequestParam(required = false) String date,
            Authentication authentication) {

        String effectiveBarber = barber;
        if (!hasAdminAuthority(authentication)) {
            String ownSlug = resolveBarberSlug(authentication);
            if (barber != null && !barber.isBlank() && !barber.trim().equalsIgnoreCase(ownSlug)) {
                throw new AccessDeniedException("Nu ai permisiunea să accesezi agenda altui frizer.");
            }
            effectiveBarber = ownSlug;
        }

        return ResponseEntity.ok(appointmentService.getAppointments(effectiveBarber, date));
    }

    /**
     * GET /api/appointments/barber/{slug}
     * Lists all appointments for a specific barber, optionally filtered by date.
     *
     * Security (Barber Chair Isolation): Enforces that a barber can ONLY access their own chair's
     * schedule; attempting to fetch another barber's slug returns 403 Forbidden. ROLE_ADMIN has full access.
     */
    @GetMapping("/barber/{slug}")
    public ResponseEntity<List<AppointmentResponseDto>> getBarberAppointments(
            @PathVariable String slug,
            @RequestParam(required = false) String date,
            Authentication authentication) {

        if (!hasAdminAuthority(authentication)) {
            String ownSlug = resolveBarberSlug(authentication);
            String targetSlug = slug != null ? slug.trim().toLowerCase() : "";
            if (ownSlug.isEmpty() || !ownSlug.equals(targetSlug)) {
                throw new AccessDeniedException("Nu ai permisiunea să accesezi agenda altui frizer.");
            }
        }

        return ResponseEntity.ok(appointmentService.getAppointments(slug, date));
    }

    /**
     * GET /api/appointments/{id}
     * Retrieves a single appointment by ID with Anti-IDOR ownership verification.
     * Regular clients can only access their own bookings; staff can access any booking.
     */
    @GetMapping("/{id}")
    public ResponseEntity<AppointmentResponseDto> getAppointmentById(
            @PathVariable String id,
            Authentication authentication) {

        String requesterEmail = extractEmail(authentication);
        boolean isStaff = hasStaffAuthority(authentication);
        return ResponseEntity.ok(appointmentService.getAppointmentById(id, requesterEmail, isStaff));
    }

    /**
     * PUT /api/appointments/{id}
     * Modifies or reschedules an existing appointment (date, startTime, serviceId, notes, or status).
     * Enforces Anti-IDOR ownership check (403 Forbidden if a client attempts to edit another user's appointment),
     * the 3-hour notice rule for clients, and self-excluding time-slot overlap validation (409 Conflict).
     */
    @PutMapping("/{id}")
    public ResponseEntity<AppointmentResponseDto> updateAppointment(
            @PathVariable String id,
            @Valid @RequestBody AppointmentUpdateDto request,
            Authentication authentication) {

        String requesterEmail = extractEmail(authentication);
        boolean isStaff = hasStaffAuthority(authentication);
        return ResponseEntity.ok(appointmentService.updateAppointment(id, request, requesterEmail, isStaff));
    }

    /**
     * PATCH /api/appointments/{id}/cancel
     * Cancels an appointment (enforces Anti-IDOR ownership check and the 3-hour notice rule for clients).
     */
    @PatchMapping("/{id}/cancel")
    public ResponseEntity<AppointmentResponseDto> cancelAppointmentPatch(
            @PathVariable String id,
            Authentication authentication) {

        String requesterEmail = extractEmail(authentication);
        boolean isStaff = hasStaffAuthority(authentication);
        return ResponseEntity.ok(appointmentService.cancelAppointment(id, requesterEmail, isStaff));
    }

    /**
     * DELETE /api/appointments/{id}
     * Cancels/releases an appointment time slot.
     */
    @DeleteMapping("/{id}")
    public ResponseEntity<AppointmentResponseDto> cancelAppointmentDelete(
            @PathVariable String id,
            Authentication authentication) {

        String requesterEmail = extractEmail(authentication);
        boolean isStaff = hasStaffAuthority(authentication);
        return ResponseEntity.ok(appointmentService.cancelAppointment(id, requesterEmail, isStaff));
    }

    /**
     * PATCH /api/appointments/{id}/status
     * Allows barbers and admins to mark an appointment as COMPLETED, NO_SHOW, CONFIRMED, or CANCELLED.
     */
    @PatchMapping("/{id}/status")
    public ResponseEntity<AppointmentResponseDto> updateAppointmentStatus(
            @PathVariable String id,
            @Valid @RequestBody AppointmentStatusUpdateDto request) {

        return ResponseEntity.ok(appointmentService.updateStatus(id, request.getStatus()));
    }

    private String extractEmail(Authentication authentication) {
        if (authentication == null || !authentication.isAuthenticated()) {
            return null;
        }
        String principalName = authentication.getName();
        return "anonymousUser".equalsIgnoreCase(principalName) ? null : principalName;
    }

    private boolean hasStaffAuthority(Authentication authentication) {
        if (authentication == null || authentication.getAuthorities() == null) {
            return false;
        }
        for (GrantedAuthority authority : authentication.getAuthorities()) {
            String role = authority.getAuthority();
            if ("ROLE_BARBER".equals(role) || "ROLE_ADMIN".equals(role)) {
                return true;
            }
        }
        return false;
    }

    // Checks whether the authenticated principal has full salon-wide ADMIN privileges.
    private boolean hasAdminAuthority(Authentication authentication) {
        if (authentication == null || authentication.getAuthorities() == null) {
            return false;
        }
        for (GrantedAuthority authority : authentication.getAuthorities()) {
            String role = authority.getAuthority();
            if ("ROLE_ADMIN".equalsIgnoreCase(role) || "ADMIN".equalsIgnoreCase(role)) {
                return true;
            }
        }
        return false;
    }

    // Derives the barber's chair slug from their verified JWT email prefix (e.g. "filip@gangstyle.ro" -> "filip").
    private String resolveBarberSlug(Authentication authentication) {
        String email = extractEmail(authentication);
        if (email == null || email.isBlank()) {
            return "";
        }
        String normalized = email.trim().toLowerCase();
        int atIdx = normalized.indexOf('@');
        return atIdx > 0 ? normalized.substring(0, atIdx).trim() : normalized;
    }
}
