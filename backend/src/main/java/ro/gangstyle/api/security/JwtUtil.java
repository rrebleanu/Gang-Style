package ro.gangstyle.api.security;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import ro.gangstyle.api.model.RevokedToken;
import ro.gangstyle.api.model.User;
import ro.gangstyle.api.repository.RevokedTokenRepository;

import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.Date;
import java.util.HexFormat;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

// Generates, validates, and persistently revokes JWTs (MongoDB + fast RAM cache).
@Component
public class JwtUtil {

    private static final long PRE_AUTH_EXPIRATION_MS = 300_000L; // 5 min window for 2FA code entry

    private final SecretKey key;
    private final long expirationMs;
    private final RevokedTokenRepository revokedTokenRepository;
    private final Set<String> revokedCache = ConcurrentHashMap.newKeySet();

    public JwtUtil(
            @Value("${gangstyle.jwt.secret}") String secret,
            @Value("${gangstyle.jwt.expiration-ms:7200000}") long expirationMs,
            RevokedTokenRepository revokedTokenRepository) {
        this.key = Keys.hmacShaKeyFor(secret.getBytes(StandardCharsets.UTF_8));
        this.expirationMs = expirationMs;
        this.revokedTokenRepository = revokedTokenRepository;
    }

    // Signs a short-lived JWT strictly bounded by configured expirationMs (no 30-day privilege override).
    public String generateToken(User user) {
        Date now = new Date();
        Date expiryDate = new Date(now.getTime() + expirationMs);

        return Jwts.builder()
                .subject(user.getEmail())
                .claim("role", user.getRole())
                .claim("displayName", user.getDisplayName())
                .claim("preAuth", false)
                .issuedAt(now)
                .expiration(expiryDate)
                .signWith(key)
                .compact();
    }

    public long getExpirationSeconds() {
        return Math.max(60L, expirationMs / 1000L);
    }

    // Creates a temporary pre-authentication token for users who still need to verify their 2FA code.
    public String generatePreAuthToken(User user) {
        Date now = new Date();
        Date expiryDate = new Date(now.getTime() + PRE_AUTH_EXPIRATION_MS);

        return Jwts.builder()
                .subject(user.getEmail())
                .claim("role", "ROLE_PRE_AUTH")
                .claim("displayName", user.getDisplayName())
                .claim("preAuth", true)
                .issuedAt(now)
                .expiration(expiryDate)
                .signWith(key)
                .compact();
    }

    public String extractEmail(String token) {
        return getClaims(token).getSubject();
    }

    public String extractRole(String token) {
        return getClaims(token).get("role", String.class);
    }

    // Checks if the token represents an incomplete 2FA login state.
    public boolean isPreAuthToken(String token) {
        try {
            Claims claims = getClaims(token);
            Boolean preAuth = claims.get("preAuth", Boolean.class);
            String role = claims.get("role", String.class);
            return Boolean.TRUE.equals(preAuth) || "ROLE_PRE_AUTH".equals(role);
        } catch (JwtException | IllegalArgumentException ex) {
            return false;
        }
    }

    // Revokes token in RAM + MongoDB (stored as SHA-256 hash, auto-cleaned on expiry).
    public void invalidateToken(String token) {
        if (token == null || token.isBlank()) {
            return;
        }
        String hash = sha256(token.trim());
        revokedCache.add(hash);

        Instant expiresAt = Instant.now().plusMillis(expirationMs);
        try {
            Date exp = getClaims(token.trim()).getExpiration();
            if (exp != null) {
                expiresAt = exp.toInstant();
            }
        } catch (JwtException | IllegalArgumentException ignored) {
            // Token already invalid/expired; default TTL still cleans it up
        }
        revokedTokenRepository.save(new RevokedToken(hash, expiresAt));
    }

    // Verifies signature, expiration, and persistent MongoDB revocation list.
    public boolean validateToken(String token) {
        if (token == null || token.isBlank()) {
            return false;
        }
        String clean = token.trim();
        String hash = sha256(clean);
        if (revokedCache.contains(hash) || revokedTokenRepository.existsById(hash)) {
            revokedCache.add(hash);
            return false;
        }
        try {
            Claims claims = getClaims(clean);
            return !claims.getExpiration().before(new Date());
        } catch (JwtException | IllegalArgumentException ex) {
            return false;
        }
    }

    private String sha256(String value) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    private Claims getClaims(String token) {
        return Jwts.parser()
                .verifyWith(key)
                .build()
                .parseSignedClaims(token)
                .getPayload();
    }
}
