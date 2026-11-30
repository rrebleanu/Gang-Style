package ro.gangstyle.api.service;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import ro.gangstyle.api.dto.AvailabilityResponseDto;
import ro.gangstyle.api.dto.TimeSlotDto;
import ro.gangstyle.api.exception.AppointmentConflictException;
import ro.gangstyle.api.model.Appointment;
import ro.gangstyle.api.model.Barber;
import ro.gangstyle.api.model.ServicePackage;
import ro.gangstyle.api.repository.AppointmentRepository;
import ro.gangstyle.api.repository.BarberRepository;
import ro.gangstyle.api.repository.ServicePackageRepository;

import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.TemporalAdjusters;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.when;

/**
 * Unit tests verifying the core time-slot generation algorithm, half-open interval overlap detection,
 * blocked break handling, and self-excluding reschedule validation in AvailabilityService.
 */
@ExtendWith(MockitoExtension.class)
class AvailabilityServiceTest {

    @Mock
    private AppointmentRepository appointmentRepository;

    @Mock
    private BarberRepository barberRepository;

    @Mock
    private ServicePackageRepository servicePackageRepository;

    private AvailabilityService availabilityService;
    private Barber sampleBarber;
    private LocalDate nextWednesday;

    @BeforeEach
    void setUp() {
        availabilityService = new AvailabilityService(
                appointmentRepository,
                barberRepository,
                servicePackageRepository
        );
        sampleBarber = new Barber(
                "filip",
                "Filip",
                "Specialist in modern cuts",
                "0736 409 449",
                List.of("Skin Fade"),
                List.of("images/salon.jpg")
        );
        // Always select a guaranteed future working day (Wednesday) so tests remain deterministic
        nextWednesday = LocalDate.now().with(TemporalAdjusters.next(DayOfWeek.WEDNESDAY));
    }

    @Test
    void intervalsOverlap_shouldAllowBackToBackTouchingSlots() {
        // [10:00, 10:30) and [10:30, 11:00) touch at 10:30 and must NOT overlap
        assertFalse(availabilityService.intervalsOverlap(600, 630, 630, 660));
        // [10:00, 10:45) and [10:30, 11:00) share 15 minutes and MUST overlap
        assertTrue(availabilityService.intervalsOverlap(600, 645, 630, 660));
    }

    @Test
    void getDailyAvailability_shouldGenerateAllFreeSlotsOnEmptyWorkingDay() {
        String dateIso = nextWednesday.toString();
        ServicePackage haircut = new ServicePackage("filip", "Tuns", 30, 30, 70.0);

        when(barberRepository.findBySlug("filip")).thenReturn(Optional.of(sampleBarber));
        when(servicePackageRepository.findById("srv-1")).thenReturn(Optional.of(haircut));
        when(appointmentRepository.findByBarberSlugAndDateIso("filip", dateIso)).thenReturn(List.of());

        AvailabilityResponseDto result = availabilityService.getDailyAvailability(
                "filip", dateIso, "srv-1", null, null, null
        );

        // 10:00 - 18:00 = 480 minutes / 30 minutes = 16 available slots
        assertTrue(result.isWorkingDay());
        assertEquals(16, result.getAvailableCount());
        assertEquals("10:00", result.getSlots().get(0).getStartTime());
        assertEquals("17:30", result.getSlots().get(15).getStartTime());
    }

    @Test
    void getDailyAvailability_shouldMarkConfirmedBookingOccupiedAndPackNextSlotTightly() {
        String dateIso = nextWednesday.toString();
        Appointment existing = buildAppointment("apt-1", dateIso, "10:30", "11:15", 630, 675, "ONLINE", "CONFIRMED");

        when(barberRepository.findBySlug("filip")).thenReturn(Optional.of(sampleBarber));
        when(appointmentRepository.findByBarberSlugAndDateIso("filip", dateIso)).thenReturn(List.of(existing));

        AvailabilityResponseDto result = availabilityService.getDailyAvailability(
                "filip", dateIso, null, 30, "10:00", "13:00"
        );

        // Expect: 10:00-10:30 (free), 10:30-11:15 (occupied), 11:15-11:45 (free), 11:45-12:15 (free), 12:15-12:45 (free)
        List<TimeSlotDto> slots = result.getSlots();
        assertEquals(4, result.getAvailableCount());
        assertTrue(slots.stream().anyMatch(s -> "10:00".equals(s.getStartTime()) && s.isAvailable()));
        assertTrue(slots.stream().anyMatch(s -> "10:30".equals(s.getStartTime()) && !s.isAvailable()));
        assertTrue(slots.stream().anyMatch(s -> "11:15".equals(s.getStartTime()) && s.isAvailable()));
    }

    @Test
    void getDailyAvailability_shouldReturnClosedOnSundayWithoutCustomHours() {
        LocalDate nextSunday = LocalDate.now().with(TemporalAdjusters.next(DayOfWeek.SUNDAY));
        when(barberRepository.findBySlug("filip")).thenReturn(Optional.of(sampleBarber));

        AvailabilityResponseDto result = availabilityService.getDailyAvailability(
                "filip", nextSunday.toString(), null, 30, null, null
        );

        assertFalse(result.isWorkingDay());
        assertEquals(0, result.getAvailableCount());
        assertTrue(result.getSlots().isEmpty());
    }

    @Test
    void assertSlotAvailable_shouldThrowConflictWhenOverlappingActiveAppointment() {
        String dateIso = nextWednesday.toString();
        Appointment existing = buildAppointment("apt-1", dateIso, "14:00", "14:45", 840, 885, "ONLINE", "CONFIRMED");

        when(appointmentRepository.findByBarberSlugAndDateIso("filip", dateIso)).thenReturn(List.of(existing));

        // Attempt to book 14:30 - 15:00 overlapping [14:00, 14:45)
        assertThrows(AppointmentConflictException.class, () ->
                availabilityService.assertSlotAvailable("filip", dateIso, 870, 900, "Filip")
        );
    }

    @Test
    void assertSlotAvailable_shouldIgnoreCancelledAppointmentAndSelfIdDuringReschedule() {
        String dateIso = nextWednesday.toString();
        Appointment cancelled = buildAppointment("apt-cancelled", dateIso, "14:00", "14:30", 840, 870, "ONLINE", "CANCELLED");
        Appointment self = buildAppointment("apt-self", dateIso, "15:00", "15:30", 900, 930, "ONLINE", "CONFIRMED");

        when(appointmentRepository.findByBarberSlugAndDateIso("filip", dateIso)).thenReturn(List.of(cancelled, self));

        // Cancelled slot is free
        assertDoesNotThrow(() ->
                availabilityService.assertSlotAvailable("filip", dateIso, 840, 870, "Filip")
        );
        // Rescheduling self slightly (15:15 - 15:45) does not conflict with its own previous slot
        assertDoesNotThrow(() ->
                availabilityService.assertSlotAvailable("filip", dateIso, 915, 945, "Filip", "apt-self")
        );
    }

    private Appointment buildAppointment(
            String id,
            String dateIso,
            String startTime,
            String endTime,
            int startMinutes,
            int endMinutes,
            String source,
            String status) {
        Appointment apt = new Appointment(
                "filip",
                "Filip",
                "srv-1",
                "Tuns",
                endMinutes - startMinutes,
                endMinutes - startMinutes,
                70.0,
                dateIso,
                "Miercuri",
                startTime,
                endTime,
                startMinutes,
                endMinutes,
                "Alex",
                "Popescu",
                "alex@test.ro",
                "0722000111",
                "",
                source,
                status,
                Instant.now()
        );
        apt.setId(id);
        return apt;
    }
}
