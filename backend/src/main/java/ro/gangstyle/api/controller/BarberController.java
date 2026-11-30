package ro.gangstyle.api.controller;

import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import ro.gangstyle.api.dto.BarberResponseDto;
import ro.gangstyle.api.exception.ResourceNotFoundException;
import ro.gangstyle.api.service.BarberService;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/barbers")
public class BarberController {

    private final BarberService barberService;

    public BarberController(BarberService barberService) {
        this.barberService = barberService;
    }

    @GetMapping
    public ResponseEntity<List<BarberResponseDto>> getAllBarbers() {
        return ResponseEntity.ok(barberService.getAllBarbers());
    }

    @GetMapping("/{slug}")
    public ResponseEntity<BarberResponseDto> getBarberBySlug(@PathVariable String slug) {
        BarberResponseDto barber = barberService.getBarberBySlug(slug)
                .orElseThrow(() -> new ResourceNotFoundException("Frizerul selectat nu a fost găsit."));
        return ResponseEntity.ok(barber);
    }

    /**
     * PUT /api/barbers/{slug}/portfolio
     * Updates a barber's portfolio photos.
     *
     * Security (Anti-IDOR & Barber Isolation): Enforces strict ownership so a logged-in barber
     * can ONLY modify their own portfolio. Only ROLE_ADMIN can manage portfolios for all barbers.
     */
    @PutMapping("/{slug}/portfolio")
    @PreAuthorize("hasAnyRole('BARBER', 'ADMIN')")
    public ResponseEntity<BarberResponseDto> updateBarberPortfolio(
            @PathVariable String slug,
            @RequestBody List<String> portfolio,
            Authentication authentication
    ) {
        if (!isAdmin(authentication)) {
            String requesterSlug = resolveBarberSlug(authentication);
            String targetSlug = slug != null ? slug.trim().toLowerCase() : "";
            if (requesterSlug.isEmpty() || !requesterSlug.equals(targetSlug)) {
                throw new AccessDeniedException("Nu ai permisiunea să modifici portofoliul altui frizer.");
            }
        }
        return ResponseEntity.ok(barberService.updatePortfolio(slug, portfolio));
    }

    @PutMapping("/{slug}/phone")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<BarberResponseDto> updateBarberPhone(
            @PathVariable String slug,
            @RequestBody Map<String, String> payload
    ) {
        String phone = payload != null ? payload.get("phone") : null;
        return ResponseEntity.ok(barberService.updatePhone(slug, phone));
    }

    // Checks whether the verified JWT principal has the ADMIN role.
    private boolean isAdmin(Authentication authentication) {
        if (authentication == null || authentication.getAuthorities() == null) {
            return false;
        }
        return authentication.getAuthorities().stream()
                .anyMatch(a -> "ROLE_ADMIN".equalsIgnoreCase(a.getAuthority())
                        || "ADMIN".equalsIgnoreCase(a.getAuthority()));
    }

    // Derives the barber slug from the authenticated email prefix (e.g. "filip@gangstyle.ro" -> "filip").
    private String resolveBarberSlug(Authentication authentication) {
        if (authentication == null || authentication.getName() == null) {
            return "";
        }
        String email = authentication.getName().trim().toLowerCase();
        int atIdx = email.indexOf('@');
        return atIdx > 0 ? email.substring(0, atIdx).trim() : email;
    }
}
