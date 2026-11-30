package ro.gangstyle.api.security;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import ro.gangstyle.api.exception.TooManyAttemptsException;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * In-memory, thread-safe rate limiter protecting public authentication and booking endpoints
 * against brute-force password attacks, credential stuffing, and automated calendar spam.
 *
 * Throws TooManyAttemptsException (mapped to HTTP 429 Too Many Requests by GlobalExceptionHandler).
 */
@Component
public class ApiRateLimiter {

    // Recommended OWASP thresholds (externalized via application.properties for tuning)
    private final int loginMaxAttempts;
    private final long loginLockoutSeconds;
    private final int loginIpMaxAttempts;

    private final int bookingMaxRequests;
    private final long bookingWindowSeconds;

    private final int registerMaxRequests;
    private final long registerWindowSeconds;

    // Login brute-force tracking: per (IP + email) and per IP (credential-stuffing guard)
    private final Map<String, LockoutRecord> loginByIpAndEmail = new ConcurrentHashMap<>();
    private final Map<String, Deque<Instant>> loginFailuresByIp = new ConcurrentHashMap<>();

    // Sliding-window counters for public booking and registration spam protection
    private final Map<String, Deque<Instant>> bookingsByIp = new ConcurrentHashMap<>();
    private final Map<String, Deque<Instant>> registrationsByIp = new ConcurrentHashMap<>();

    public ApiRateLimiter(
            @Value("${gangstyle.security.login.max-attempts:5}") int loginMaxAttempts,
            @Value("${gangstyle.security.login.lockout-seconds:300}") long loginLockoutSeconds,
            @Value("${gangstyle.security.login.ip-max-attempts:20}") int loginIpMaxAttempts,
            @Value("${gangstyle.security.booking.max-requests:5}") int bookingMaxRequests,
            @Value("${gangstyle.security.booking.window-seconds:600}") long bookingWindowSeconds,
            @Value("${gangstyle.security.register.max-requests:5}") int registerMaxRequests,
            @Value("${gangstyle.security.register.window-seconds:900}") long registerWindowSeconds) {
        this.loginMaxAttempts = loginMaxAttempts;
        this.loginLockoutSeconds = loginLockoutSeconds;
        this.loginIpMaxAttempts = loginIpMaxAttempts;
        this.bookingMaxRequests = bookingMaxRequests;
        this.bookingWindowSeconds = bookingWindowSeconds;
        this.registerMaxRequests = registerMaxRequests;
        this.registerWindowSeconds = registerWindowSeconds;
    }

    /**
     * Checks whether a login attempt for the given IP + email is currently allowed.
     */
    public void checkLoginAllowed(String clientIp, String email) {
        String ip = normalize(clientIp);
        String key = ip + "|" + normalize(email);
        Instant now = Instant.now();

        // 1. Check IP + email lockout (protects individual accounts without locking shared Wi-Fi users)
        LockoutRecord record = loginByIpAndEmail.get(key);
        if (record != null && record.lockedUntil != null) {
            if (now.isBefore(record.lockedUntil)) {
                long remaining = Math.max(1, Duration.between(now, record.lockedUntil).getSeconds());
                throw new TooManyAttemptsException(
                        "Prea multe încercări eșuate de autentificare. Încearcă din nou în " + remaining + " secunde."
                );
            }
            loginByIpAndEmail.remove(key);
        }

        // 2. Check aggregate per-IP failed login sliding window (blocks credential-stuffing sweeps)
        Deque<Instant> ipQueue = loginFailuresByIp.get(ip);
        if (ipQueue != null) {
            synchronized (ipQueue) {
                pruneExpired(ipQueue, now.minusSeconds(loginLockoutSeconds));
                if (ipQueue.size() >= loginIpMaxAttempts) {
                    throw new TooManyAttemptsException(
                            "Prea multe încercări eșuate de pe această conexiune. Te rugăm să aștepți câteva minute."
                    );
                }
            }
        }
    }

    /**
     * Records a failed login attempt and triggers temporary lockout once loginMaxAttempts is reached.
     */
    public void recordLoginFailure(String clientIp, String email) {
        String ip = normalize(clientIp);
        String key = ip + "|" + normalize(email);
        Instant now = Instant.now();

        loginByIpAndEmail.compute(key, (k, existing) -> {
            if (existing == null || (existing.lockedUntil != null && now.isAfter(existing.lockedUntil))) {
                existing = new LockoutRecord(0, null);
            }
            int updated = existing.failedAttempts + 1;
            Instant lockedUntil = updated >= loginMaxAttempts ? now.plusSeconds(loginLockoutSeconds) : null;
            return new LockoutRecord(updated, lockedUntil);
        });

        Deque<Instant> ipQueue = loginFailuresByIp.computeIfAbsent(ip, k -> new ArrayDeque<>());
        synchronized (ipQueue) {
            pruneExpired(ipQueue, now.minusSeconds(loginLockoutSeconds));
            ipQueue.addLast(now);
        }
    }

    /**
     * Clears failed login history for the IP + email pair after a successful authentication.
     */
    public void resetLoginAttempts(String clientIp, String email) {
        String key = normalize(clientIp) + "|" + normalize(email);
        loginByIpAndEmail.remove(key);
    }

    /**
     * Enforces a sliding-window IP rate limit on public guest/client booking submissions
     * to prevent automated spam from filling up the salon's schedule.
     */
    public void checkAndRecordBooking(String clientIp) {
        enforceSlidingWindow(
                bookingsByIp,
                normalize(clientIp),
                bookingMaxRequests,
                bookingWindowSeconds,
                "Ai trimis prea multe cereri de programare într-un interval scurt. Te rugăm să încerci din nou peste câteva minute."
        );
    }

    /**
     * Enforces a sliding-window IP rate limit on new account registrations.
     */
    public void checkAndRecordRegistration(String clientIp) {
        enforceSlidingWindow(
                registrationsByIp,
                normalize(clientIp),
                registerMaxRequests,
                registerWindowSeconds,
                "Prea multe conturi create de pe această conexiune. Te rugăm să încerci din nou mai târziu."
        );
    }

    /**
     * Resolves the caller's IP address, respecting X-Forwarded-For when running behind a reverse proxy.
     */
    public String extractClientIp(HttpServletRequest request) {
        if (request == null) {
            return "unknown";
        }
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            return forwarded.split(",")[0].trim();
        }
        String realIp = request.getHeader("X-Real-IP");
        if (realIp != null && !realIp.isBlank()) {
            return realIp.trim();
        }
        return request.getRemoteAddr() != null ? request.getRemoteAddr() : "unknown";
    }

    private void enforceSlidingWindow(
            Map<String, Deque<Instant>> store,
            String key,
            int maxRequests,
            long windowSeconds,
            String errorMessage) {

        Instant now = Instant.now();
        Instant cutoff = now.minusSeconds(windowSeconds);
        Deque<Instant> timestamps = store.computeIfAbsent(key, k -> new ArrayDeque<>());

        synchronized (timestamps) {
            pruneExpired(timestamps, cutoff);
            if (timestamps.size() >= maxRequests) {
                throw new TooManyAttemptsException(errorMessage);
            }
            timestamps.addLast(now);
        }
    }

    private void pruneExpired(Deque<Instant> timestamps, Instant cutoff) {
        while (!timestamps.isEmpty() && timestamps.peekFirst().isBefore(cutoff)) {
            timestamps.pollFirst();
        }
    }

    private String normalize(String value) {
        return value == null ? "" : value.trim().toLowerCase();
    }

    private static class LockoutRecord {
        final int failedAttempts;
        final Instant lockedUntil;

        LockoutRecord(int failedAttempts, Instant lockedUntil) {
            this.failedAttempts = failedAttempts;
            this.lockedUntil = lockedUntil;
        }
    }
}
