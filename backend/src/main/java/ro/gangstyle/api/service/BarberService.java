package ro.gangstyle.api.service;

import org.springframework.stereotype.Service;
import ro.gangstyle.api.dto.BarberResponseDto;
import ro.gangstyle.api.exception.ResourceNotFoundException;
import ro.gangstyle.api.model.Barber;
import ro.gangstyle.api.repository.BarberRepository;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.stream.Collectors;

@Service
public class BarberService {

    private final BarberRepository barberRepository;

    public BarberService(BarberRepository barberRepository) {
        this.barberRepository = barberRepository;
    }

    public List<BarberResponseDto> getAllBarbers() {
        return barberRepository.findAll().stream()
                .map(this::mapToDto)
                .collect(Collectors.toList());
    }

    public Optional<BarberResponseDto> getBarberBySlug(String slug) {
        return barberRepository.findBySlug(slug)
                .map(this::mapToDto);
    }

    // Security bounds to prevent MongoDB 16MB document overflow or abusive base64 payloads
    private static final int MAX_PORTFOLIO_ITEMS = 30;
    private static final int MAX_IMAGE_PAYLOAD_CHARS = 5 * 1024 * 1024; // ~5 MB max per image entry

    /**
     * Persists a barber's portfolio list after enforcing item count, payload size, and URI safety checks.
     */
    public BarberResponseDto updatePortfolio(String slug, List<String> portfolio) {
        Barber barber = barberRepository.findBySlug(slug.toLowerCase())
                .orElseThrow(() -> new ResourceNotFoundException("Frizerul selectat nu a fost găsit."));

        List<String> cleanPortfolio = portfolio != null
                ? portfolio.stream()
                        .filter(item -> item != null && !item.isBlank())
                        .map(String::trim)
                        .collect(Collectors.toCollection(ArrayList::new))
                : new ArrayList<>();

        if (cleanPortfolio.size() > MAX_PORTFOLIO_ITEMS) {
            throw new IllegalArgumentException(
                    "Portofoliul poate conține cel mult " + MAX_PORTFOLIO_ITEMS + " fotografii."
            );
        }

        for (String item : cleanPortfolio) {
            if (item.length() > MAX_IMAGE_PAYLOAD_CHARS) {
                throw new IllegalArgumentException(
                        "Una dintre fotografii depășește dimensiunea maximă permisă."
                );
            }
            // Allow only safe image data URIs or relative/HTTPS image paths (blocks javascript: or SVG script URIs)
            String lower = item.toLowerCase();
            boolean isSafeDataImage = lower.startsWith("data:image/jpeg;")
                    || lower.startsWith("data:image/jpg;")
                    || lower.startsWith("data:image/png;")
                    || lower.startsWith("data:image/webp;")
                    || lower.startsWith("data:image/avif;");
            boolean isSafePath = lower.startsWith("/images/")
                    || lower.startsWith("images/")
                    || lower.startsWith("https://");

            if (!isSafeDataImage && !isSafePath) {
                throw new IllegalArgumentException(
                        "Format de imagine neacceptat în portofoliu."
                );
            }
        }

        barber.setPortfolio(cleanPortfolio);
        Barber saved = barberRepository.save(barber);
        return mapToDto(saved);
    }

    // Updates a barber's public contact phone number in MongoDB.
    public BarberResponseDto updatePhone(String slug, String phone) {
        Barber barber = barberRepository.findBySlug(slug.toLowerCase())
                .orElseThrow(() -> new ResourceNotFoundException("Frizerul selectat nu a fost găsit."));
        String cleanPhone = phone != null ? phone.trim() : "";
        if (cleanPhone.isEmpty()) {
            throw new IllegalArgumentException("Numărul de telefon nu poate fi gol.");
        }
        barber.setPhone(cleanPhone);
        Barber saved = barberRepository.save(barber);
        return mapToDto(saved);
    }

    private BarberResponseDto mapToDto(Barber barber) {
        return new BarberResponseDto(
                barber.getId(),
                barber.getSlug(),
                barber.getName(),
                barber.getBio(),
                barber.getPhone(),
                barber.getSpecialties(),
                barber.getPortfolio()
        );
    }
}
