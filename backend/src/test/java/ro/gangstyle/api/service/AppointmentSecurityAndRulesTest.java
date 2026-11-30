package ro.gangstyle.api.service;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import ro.gangstyle.api.dto.AppointmentRequestDto;
import ro.gangstyle.api.dto.AppointmentResponseDto;
import ro.gangstyle.api.dto.BarberResponseDto;
import ro.gangstyle.api.exception.ResourceNotFoundException;
import ro.gangstyle.api.model.Appointment;
import ro.gangstyle.api.model.Barber;
import ro.gangstyle.api.model.ServicePackage;
import ro.gangstyle.api.repository.AppointmentRepository;
import ro.gangstyle.api.repository.BarberRepository;
import ro.gangstyle.api.repository.ServicePackageRepository;
import ro.gangstyle.api.repository.UserRepository;

import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/**
 * Security and business-rule unit tests verifying:
 * 1. Server-side authoritative pricing (client cannot tamper priceRon).
 * 2. Prevention of source spoofing (non-staff cannot send source="PHONE" to bypass blacklist).
 * 3. Anti-spam cap (maximum 2 active upcoming online bookings per client phone number).
 * 4. Dynamic unlimited portfolio persistence in BarberService.
 */
@ExtendWith(MockitoExtension.class)
class AppointmentSecurityAndRulesTest {

    @Mock
    private AppointmentRepository appointmentRepository;

    @Mock
    private BarberRepository barberRepository;

    @Mock
    private ServicePackageRepository servicePackageRepository;

    @Mock
    private UserRepository userRepository;

    private AppointmentService appointmentService;
    private BarberService barberService;
    private AtomicInteger dispatchedEmailCount;
    private Barber filip;
    private ServicePackage haircutService;
    private LocalDate nextThursday;

    @BeforeEach
    void setUp() {
        // Use real AvailabilityService backed by mocked repository interfaces (fully compatible with JDK 21/25)
        AvailabilityService realAvailabilityService = new AvailabilityService(
                appointmentRepository,
                barberRepository,
                servicePackageRepository
        );

        // Lightweight in-memory stub for EmailService to count confirmation dispatches without SMTP I/O
        dispatchedEmailCount = new AtomicInteger(0);
        EmailService stubEmailService = new EmailService(null) {
            @Override
            public void sendAppointmentConfirmationAsync(Appointment appointment) {
                dispatchedEmailCount.incrementAndGet();
            }
        };

        appointmentService = new AppointmentService(
                appointmentRepository,
                barberRepository,
                servicePackageRepository,
                userRepository,
                realAvailabilityService,
                stubEmailService
        );
        barberService = new BarberService(barberRepository);

        filip = new Barber("filip", "Filip", "Modern cuts", "0736 409 449", List.of("Fade"), List.of());
        haircutService = new ServicePackage("filip", "Tuns", 30, 30, 75.0);
        nextThursday = LocalDate.now().with(TemporalAdjusters.next(DayOfWeek.THURSDAY));
    }

    @Test
    void createAppointment_nonStaffCannotTamperPriceOrSpoofPhoneSource() {
        AppointmentRequestDto tamperedRequest = buildValidRequest("srv-haircut", 0.0, "PHONE", "0722123456");

        when(barberRepository.findBySlug("filip")).thenReturn(Optional.of(filip));
        when(servicePackageRepository.findById("srv-haircut")).thenReturn(Optional.of(haircutService));
        when(appointmentRepository.findAll()).thenReturn(List.of());
        when(appointmentRepository.findByBarberSlugAndDateIso("filip", nextThursday.toString())).thenReturn(List.of());
        when(appointmentRepository.save(any(Appointment.class))).thenAnswer(inv -> inv.getArgument(0));

        AppointmentResponseDto response = appointmentService.createAppointment(tamperedRequest, null, false);

        // Price must come strictly from MongoDB (75.0 RON), and source must be forced to ONLINE
        assertEquals(75.0, response.getPriceRon());
        assertEquals("ONLINE", response.getSource());
        assertEquals(1, dispatchedEmailCount.get());
    }

    @Test
    void createAppointment_nonStaffWithUnknownServiceIdIsRejected() {
        AppointmentRequestDto spoofedServiceReq = buildValidRequest("fake-id-999", 0.0, "ONLINE", "0722123456");

        when(barberRepository.findBySlug("filip")).thenReturn(Optional.of(filip));
        when(servicePackageRepository.findById("fake-id-999")).thenReturn(Optional.empty());

        // Prevents unauthenticated clients from injecting arbitrary custom service names/prices
        assertThrows(ResourceNotFoundException.class, () ->
                appointmentService.createAppointment(spoofedServiceReq, null, false)
        );
    }

    @Test
    void createAppointment_nonStaffExceedingMaxTwoActiveBookingsIsBlocked() {
        AppointmentRequestDto thirdBooking = buildValidRequest("srv-haircut", 75.0, "ONLINE", "0733111222");

        // Simulate 2 existing future CONFIRMED appointments for the same phone number
        Appointment active1 = buildExistingBooking(nextThursday.toString(), "11:00", "0733111222", "ONLINE", "CONFIRMED");
        Appointment active2 = buildExistingBooking(nextThursday.plusDays(1).toString(), "12:00", "+40 733 111 222", "ONLINE", "CONFIRMED");

        when(barberRepository.findBySlug("filip")).thenReturn(Optional.of(filip));
        when(servicePackageRepository.findById("srv-haircut")).thenReturn(Optional.of(haircutService));
        when(appointmentRepository.findAll()).thenReturn(List.of(active1, active2));

        IllegalArgumentException ex = assertThrows(IllegalArgumentException.class, () ->
                appointmentService.createAppointment(thirdBooking, null, false)
        );
        assertTrue(ex.getMessage().contains("2 programări active viitoare"));
    }

    @Test
    void createAppointment_staffCanBypassOnlineBookingCapForManualPhoneEntry() {
        AppointmentRequestDto staffPhoneBooking = buildValidRequest("srv-haircut", 75.0, "PHONE", "0733111222");

        when(barberRepository.findBySlug("filip")).thenReturn(Optional.of(filip));
        when(servicePackageRepository.findById("srv-haircut")).thenReturn(Optional.of(haircutService));
        when(appointmentRepository.findByBarberSlugAndDateIso("filip", nextThursday.toString())).thenReturn(List.of());
        when(appointmentRepository.save(any(Appointment.class))).thenAnswer(inv -> inv.getArgument(0));

        AppointmentResponseDto created = appointmentService.createAppointment(staffPhoneBooking, "filip@gangstyle.ro", true);

        assertEquals("PHONE", created.getSource());
        assertEquals(75.0, created.getPriceRon());
    }

    @Test
    void updatePortfolio_shouldPersistUnlimitedPhotosDynamically() {
        List<String> dynamicPhotos = new ArrayList<>();
        for (int i = 1; i <= 25; i++) {
            dynamicPhotos.add("data:image/jpeg;base64,photo_" + i);
        }

        when(barberRepository.findBySlug("filip")).thenReturn(Optional.of(filip));
        when(barberRepository.save(any(Barber.class))).thenAnswer(inv -> inv.getArgument(0));

        BarberResponseDto updated = barberService.updatePortfolio("filip", dynamicPhotos);

        ArgumentCaptor<Barber> captor = ArgumentCaptor.forClass(Barber.class);
        verify(barberRepository).save(captor.capture());
        assertEquals(25, captor.getValue().getPortfolio().size());
        assertEquals(25, updated.getPortfolio().size());
    }

    private AppointmentRequestDto buildValidRequest(String serviceId, double priceRon, String source, String phone) {
        AppointmentRequestDto req = new AppointmentRequestDto();
        req.setBarberSlug("filip");
        req.setServiceId(serviceId);
        req.setServiceName("Tuns");
        req.setDurationMinutes(30);
        req.setPriceRon(priceRon);
        req.setDateIso(nextThursday.toString());
        req.setStartTime("14:00");
        req.setClientFirstName("Ion");
        req.setClientLastName("Test");
        req.setClientEmail("ion@test.ro");
        req.setClientPhone(phone);
        req.setSource(source);
        return req;
    }

    private Appointment buildExistingBooking(String dateIso, String startTime, String phone, String source, String status) {
        return new Appointment(
                "filip",
                "Filip",
                "srv-haircut",
                "Tuns",
                30,
                30,
                75.0,
                dateIso,
                "Joi",
                startTime,
                "11:30",
                660,
                690,
                "Ion",
                "Test",
                "ion@test.ro",
                phone,
                "",
                source,
                status,
                Instant.now()
        );
    }
}
