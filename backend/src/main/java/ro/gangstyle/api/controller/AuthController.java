package ro.gangstyle.api.controller;

import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import ro.gangstyle.api.dto.AuthResponseDto;
import ro.gangstyle.api.dto.LoginRequestDto;
import ro.gangstyle.api.dto.RegisterRequestDto;
import ro.gangstyle.api.dto.TwoFactorSetupResponseDto;
import ro.gangstyle.api.dto.TwoFactorVerifyRequestDto;
import ro.gangstyle.api.security.ApiRateLimiter;
import ro.gangstyle.api.security.JwtUtil;
import ro.gangstyle.api.service.AuthService;

import java.util.Map;

// Controller handling user authentication, registration, logout, and TOTP 2FA endpoints.
@RestController
@RequestMapping({"/api/auth", "/auth"})
public class AuthController {

    private static final String AUTH_COOKIE_NAME = "gangstyle_auth";

    private final AuthService authService;
    private final ApiRateLimiter apiRateLimiter;
    private final JwtUtil jwtUtil;

    public AuthController(AuthService authService, ApiRateLimiter apiRateLimiter, JwtUtil jwtUtil) {
        this.authService = authService;
        this.apiRateLimiter = apiRateLimiter;
        this.jwtUtil = jwtUtil;
    }

    // Login: rate-limited (5 fails -> 5 min lockout); sets HttpOnly cookie on full auth.
    @PostMapping("/login")
    public ResponseEntity<AuthResponseDto> login(
            @Valid @RequestBody LoginRequestDto request,
            HttpServletRequest httpRequest,
            HttpServletResponse httpResponse) {

        String clientIp = apiRateLimiter.extractClientIp(httpRequest);
        apiRateLimiter.checkLoginAllowed(clientIp, request.getEmail());

        try {
            AuthResponseDto response = authService.login(request);
            apiRateLimiter.resetLoginAttempts(clientIp, request.getEmail());
            if (!response.isRequiresTwoFactor() && response.getToken() != null) {
                attachAuthCookie(httpRequest, httpResponse, response.getToken());
            }
            return ResponseEntity.ok(response);
        } catch (BadCredentialsException ex) {
            apiRateLimiter.recordLoginFailure(clientIp, request.getEmail());
            throw ex;
        }
    }

    // Register: IP rate-limited; issues HttpOnly session cookie.
    @PostMapping("/register")
    public ResponseEntity<AuthResponseDto> register(
            @Valid @RequestBody RegisterRequestDto request,
            HttpServletRequest httpRequest,
            HttpServletResponse httpResponse) {

        String clientIp = apiRateLimiter.extractClientIp(httpRequest);
        apiRateLimiter.checkAndRecordRegistration(clientIp);
        AuthResponseDto response = authService.register(request);
        if (response.getToken() != null) {
            attachAuthCookie(httpRequest, httpResponse, response.getToken());
        }
        return ResponseEntity.status(HttpStatus.CREATED).body(response);
    }

    // Logout: revokes token in MongoDB + clears HttpOnly cookie.
    @PostMapping("/logout")
    public ResponseEntity<Map<String, String>> logout(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            HttpServletRequest httpRequest,
            HttpServletResponse httpResponse) {

        String effectiveHeader = authHeader;
        if ((effectiveHeader == null || effectiveHeader.isBlank()) && httpRequest.getCookies() != null) {
            for (Cookie c : httpRequest.getCookies()) {
                if (AUTH_COOKIE_NAME.equals(c.getName()) && c.getValue() != null && !c.getValue().isBlank()) {
                    effectiveHeader = "Bearer " + c.getValue().trim();
                    break;
                }
            }
        }
        authService.logout(effectiveHeader);
        clearAuthCookie(httpRequest, httpResponse);
        return ResponseEntity.ok(Map.of("message", "Te-ai deconectat cu succes."));
    }

    @PostMapping("/2fa/setup")
    public ResponseEntity<TwoFactorSetupResponseDto> setupTwoFactor(Authentication authentication) {
        TwoFactorSetupResponseDto response = authService.setupTwoFactor(authentication.getName());
        return ResponseEntity.ok(response);
    }

    @PostMapping("/2fa/enable")
    public ResponseEntity<Map<String, Object>> enableTwoFactor(
            Authentication authentication,
            @Valid @RequestBody TwoFactorVerifyRequestDto request) {
        Map<String, Object> response = authService.enableTwoFactor(authentication.getName(), request.getCode());
        return ResponseEntity.ok(response);
    }

    @PostMapping("/2fa/verify")
    public ResponseEntity<AuthResponseDto> verifyTwoFactor(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @Valid @RequestBody TwoFactorVerifyRequestDto request,
            HttpServletRequest httpRequest,
            HttpServletResponse httpResponse) {
        AuthResponseDto response = authService.verifyTwoFactor(authHeader, request);
        if (response.getToken() != null) {
            attachAuthCookie(httpRequest, httpResponse, response.getToken());
        }
        return ResponseEntity.ok(response);
    }

    @PostMapping("/2fa/disable")
    public ResponseEntity<Map<String, Object>> disableTwoFactor(
            Authentication authentication,
            @Valid @RequestBody TwoFactorVerifyRequestDto request) {
        Map<String, Object> response = authService.disableTwoFactor(authentication.getName(), request.getCode());
        return ResponseEntity.ok(response);
    }

    @GetMapping("/2fa/status")
    public ResponseEntity<Map<String, Object>> getTwoFactorStatus(Authentication authentication) {
        Map<String, Object> response = authService.getTwoFactorStatus(authentication.getName());
        return ResponseEntity.ok(response);
    }

    // Sets HttpOnly + SameSite=Lax cookie (blocks JS/XSS theft; Secure auto-enabled on HTTPS).
    private void attachAuthCookie(HttpServletRequest req, HttpServletResponse res, String token) {
        boolean isHttps = req.isSecure() || "https".equalsIgnoreCase(req.getHeader("X-Forwarded-Proto"));
        ResponseCookie cookie = ResponseCookie.from(AUTH_COOKIE_NAME, token)
                .httpOnly(true)
                .secure(isHttps)
                .sameSite("Lax")
                .path("/")
                .maxAge(jwtUtil.getExpirationSeconds())
                .build();
        res.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
    }

    // Expires auth cookie immediately on logout.
    private void clearAuthCookie(HttpServletRequest req, HttpServletResponse res) {
        boolean isHttps = req.isSecure() || "https".equalsIgnoreCase(req.getHeader("X-Forwarded-Proto"));
        ResponseCookie cookie = ResponseCookie.from(AUTH_COOKIE_NAME, "")
                .httpOnly(true)
                .secure(isHttps)
                .sameSite("Lax")
                .path("/")
                .maxAge(0)
                .build();
        res.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
    }
}
