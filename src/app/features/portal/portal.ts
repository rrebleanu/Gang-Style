import { Component, computed, effect, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { BarberService } from '../../core/services/barber.service';
import { NotificationService } from '../../core/services/notification.service';
import { ServiceCatalogService, normalizePhoneNumber } from '../../core/services/service-catalog.service';
import { ErrorHandlerService } from '../../core/services/error-handler.service';
import { TwoFactorModal } from '../../shared/components/two-factor-modal/two-factor-modal';
import { Barber } from '../../shared/models/barber.model';
import {
  AppointmentRecord,
  BarberBlockSummary,
  BarberDaySchedule,
  BarberExtraAvailability,
  BarberScheduleConfig,
  BlacklistEntry,
  ServiceItem,
  TimeSlot,
} from '../../shared/models/service-item.model';

export type PortalFilterTab = 'UPCOMING' | 'HISTORY' | 'ALL';
export type DashboardViewMode = 'CLIENT' | 'BARBER';
export type BarberTimeFilter = 'TODAY' | 'TOMORROW' | 'WEEK' | 'ALL';

export interface WorkingDayOption {
  iso: string;
  shortLabel: string;
  fullLabel: string;
}

// Unified Dashboard (/dashboard):
// 1. Client Account Panel (upcoming/past bookings, 3h cancel rule, 1-click reschedule)
// 2. Barber Dashboard for Filip & Sebi (table with day filter & search, add phone booking, block interval/day off, status actions)
@Component({
  selector: 'app-portal',
  imports: [RouterLink, ReactiveFormsModule, TwoFactorModal],
  templateUrl: './portal.html',
  styleUrl: './portal.scss',
  host: {
    '(document:keydown.escape)': 'closeAllModals()',
  },
})
export class Portal implements OnInit, OnDestroy {
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder);
  private readonly catalogService = inject(ServiceCatalogService);
  private readonly barberService = inject(BarberService);
  private readonly errorHandler = inject(ErrorHandlerService);
  readonly notificationService = inject(NotificationService);
  readonly authService = inject(AuthService);

  // Background poller interval and known appointment IDs for instant real-time alerts
  private pollIntervalId: ReturnType<typeof setInterval> | null = null;
  private readonly knownAppointmentIds = new Set<string>();
  readonly currentTimestamp = signal<number>(Date.now());

  constructor() {
    // Automatically re-sync appointment data when a new booking notification arrives
    effect(() => {
      const toast = this.notificationService.activeToast();
      if (toast && toast.barberSlug === this.selectedBarberSlug()) {
        this.refreshAllData();
      }
    });
  }

  // Active dashboard view mode: 'CLIENT' or 'BARBER'
  readonly viewMode = signal<DashboardViewMode>('CLIENT');

  // Shared feedback banner message
  readonly feedbackMessage = signal<string | null>(null);
  readonly twoFactorModalOpen = signal(false);

  // Client dashboard state and computed signals
  readonly appointments = signal<AppointmentRecord[]>([]);
  readonly activeTab = signal<PortalFilterTab>('UPCOMING');
  readonly showHistory = signal<boolean>(false);
  readonly appointmentToCancel = signal<AppointmentRecord | null>(null);
  readonly appointmentToDelete = signal<AppointmentRecord | null>(null);

  toggleHistory(): void {
    this.showHistory.update((open) => !open);
  }

  readonly upcomingAppointments = computed<AppointmentRecord[]>(() =>
    this.appointments()
      .filter((apt) => apt.status === 'CONFIRMED' && !this.isPast(apt))
      .sort((a, b) => a.dateIso.localeCompare(b.dateIso) || a.startMinutes - b.startMinutes)
  );

  readonly historyAppointments = computed<AppointmentRecord[]>(() =>
    this.appointments()
      .filter((apt) => apt.status !== 'CONFIRMED' || this.isPast(apt))
      .sort((a, b) => b.dateIso.localeCompare(a.dateIso) || b.startMinutes - a.startMinutes)
  );

  readonly visibleAppointments = computed<AppointmentRecord[]>(() => {
    const tab = this.activeTab();
    if (tab === 'UPCOMING') {
      return this.upcomingAppointments();
    }
    if (tab === 'HISTORY') {
      return this.historyAppointments();
    }
    return this.appointments();
  });

  readonly completedCount = computed<number>(
    () =>
      this.appointments().filter(
        (apt) => apt.status === 'COMPLETED' || (apt.status === 'CONFIRMED' && this.isPast(apt))
      ).length
  );

  readonly favoriteBarber = computed<{ name: string; slug: string }>(() => {
    const list = this.appointments();
    if (list.length > 0) {
      return { name: list[0].barberName, slug: list[0].barberSlug };
    }
    const first = this.barbers()[0];
    return first ? { name: first.name, slug: first.slug } : { name: 'Salon', slug: '' };
  });

  // Barber dashboard state and computed signals
  readonly barbers = signal<Barber[]>(this.barberService.getInitialBarbers());
  readonly selectedBarberSlug = signal<string>('filip');
  readonly barberAppointments = signal<AppointmentRecord[]>([]);
  readonly workingDays = signal<WorkingDayOption[]>([]);
  readonly blacklist = signal<BlacklistEntry[]>([]);

  // Blocked clients with 2+ no-shows
  readonly blockedClients = computed<BlacklistEntry[]>(() =>
    this.blacklist().filter((b) => b.noShowCount >= 2)
  );

  // Barber table time filters
  readonly barberTimeFilter = signal<BarberTimeFilter>('TODAY');
  readonly barberDateFilter = signal<string>('ALL'); // 'ALL' or YYYY-MM-DD
  readonly barberSourceFilter = signal<'ALL' | 'ONLINE' | 'PHONE'>('ALL');
  readonly barberSearchQuery = signal<string>('');

  readonly todayIso = computed<string>(() => {
    this.currentTimestamp();
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  });

  readonly tomorrowIso = computed<string>(() => {
    this.currentTimestamp();
    const d = new Date();
    d.setDate(d.getDate() + 1);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  });

  // End of current calendar week (Sunday) in YYYY-MM-DD
  readonly currentWeekEndIso = computed<string>(() => {
    this.currentTimestamp();
    const now = new Date();
    const dayOfWeek = now.getDay();
    const daysUntilSunday = dayOfWeek === 0 ? 0 : 7 - dayOfWeek;
    const endOfWeek = new Date(now);
    endOfWeek.setDate(now.getDate() + daysUntilSunday);
    const yyyy = endOfWeek.getFullYear();
    const mm = String(endOfWeek.getMonth() + 1).padStart(2, '0');
    const dd = String(endOfWeek.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  });

  // Barber modals state
  readonly phoneModalOpen = signal(false);
  readonly phoneFormSubmitted = signal(false);
  readonly blockModalOpen = signal(false);
  readonly blockFormSubmitted = signal(false);
  readonly blockConflicts = signal<AppointmentRecord[]>([]);
  readonly extraAvailModalOpen = signal(false);
  readonly extraAvailFormSubmitted = signal(false);
  readonly editAppointmentModalOpen = signal(false);
  readonly editingAppointment = signal<AppointmentRecord | null>(null);
  readonly editAppointmentSlots = signal<TimeSlot[]>([]);
  readonly manualBlockClientModalOpen = signal(false);
  readonly manualBlockClientSubmitted = signal(false);
  readonly serviceModalOpen = signal(false);
  readonly editingServiceId = signal<string | null>(null);
  readonly serviceFormSubmitted = signal(false);
  readonly serviceToDelete = signal<ServiceItem | null>(null);

  // Active barber profile object (robust matching, never returns null in barber mode)
  readonly currentBarber = computed<Barber | null>(() => {
    const slug = (this.selectedBarberSlug() || '').trim().toLowerCase();
    const list = this.barbers();
    const found = list.find((b) => b.slug.toLowerCase() === slug);
    if (found) {
      return found;
    }
    // Fallback: match by partial slug or name
    const byPrefix = list.find((b) => slug.startsWith(b.slug) || b.slug.startsWith(slug));
    if (byPrefix) {
      return byPrefix;
    }
    // Synthesize profile for any dynamically registered barber
    const user = this.authService.currentUser();
    if (user && this.authService.isBarber(user)) {
      return {
        id: 'b-' + slug,
        slug: slug,
        name: this.authService.sanitizeDisplayName(user.displayName) || (slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : 'Frizer'),
        bio: 'Frizer profesionist Gang Style',
        phone: user.phone || '0770 426 308',
        specialties: ['Tuns Modern', 'Aranjat Barbă'],
        portfolio: [],
      };
    }
    return list[0] ?? null;
  });

  // Services for the currently selected barber (CRUD-enabled)
  readonly barberServices = signal<ServiceItem[]>([]);

  // Barber working schedule (STANDARD vs CUSTOM), active blocks/vacations, and extra availability days
  readonly barberScheduleMode = signal<'STANDARD' | 'CUSTOM'>('STANDARD');
  readonly barberCustomDays = signal<BarberDaySchedule[]>([]);
  readonly barberActiveBlocks = signal<BarberBlockSummary[]>([]);
  readonly barberExtraAvailabilities = signal<BarberExtraAvailability[]>([]);
  readonly scheduleHourOptions: string[] = [
    '08:00',
    '08:30',
    '09:00',
    '09:30',
    '10:00',
    '10:30',
    '11:00',
    '11:30',
    '12:00',
    '12:30',
    '13:00',
    '13:30',
    '14:00',
    '14:30',
    '15:00',
    '15:30',
    '16:00',
    '16:30',
    '17:00',
    '17:30',
    '18:00',
    '18:30',
    '19:00',
    '19:30',
    '20:00',
    '20:30',
    '21:00',
  ];

  // Reactive computed list for the barber table: filters by period, search query, and sorts chronologically
  readonly filteredBarberAppointments = computed<AppointmentRecord[]>(() => {
    // Step 1: Subscribe to live timestamp signal for automatic real-time past-appointment pruning
    this.currentTimestamp();
    const timeFilter = this.barberTimeFilter();
    const today = this.todayIso();
    const tomorrow = this.tomorrowIso();
    const weekEnd = this.currentWeekEndIso();
    const query = this.barberSearchQuery().trim().toLowerCase();

    return this.barberAppointments()
      .filter((apt) => {
        // Step 2: Filter out non-client entries (blocked breaks) and cancelled bookings
        if (apt.source === 'BLOCKED' || apt.status === 'CANCELLED') {
          return false;
        }

        // Step 3: Filter out expired past appointments (keep strictly active and upcoming clients)
        if (this.isPast(apt)) {
          return false;
        }

        // Step 4: Apply period tab filter (Azi / Mâine / Săptămână / Toate)
        if (timeFilter === 'TODAY' && apt.dateIso !== today) {
          return false;
        }
        if (timeFilter === 'TOMORROW' && apt.dateIso !== tomorrow) {
          return false;
        }
        if (timeFilter === 'WEEK' && (apt.dateIso < today || apt.dateIso > weekEnd)) {
          return false;
        }
        // 'ALL' tab includes all upcoming appointments

        // Step 5: Multi-attribute live search (matches client name, normalized phone, or service title)
        if (query) {
          const fullName = `${apt.clientLastName} ${apt.clientFirstName}`.toLowerCase();
          const phone = apt.clientPhone.replace(/\s+/g, '').toLowerCase();
          const cleanQuery = query.replace(/\s+/g, '');
          const service = apt.serviceName.toLowerCase();
          return (
            fullName.includes(query) ||
            phone.includes(cleanQuery) ||
            service.includes(query)
          );
        }
        return true;
      })
      // Step 6: Sort chronologically by ISO date first, then by minute-of-day start time
      .sort((a, b) => a.dateIso.localeCompare(b.dateIso) || a.startMinutes - b.startMinutes);
  });

  // Compact multi-day schedule grouped by day (short info: interval, client name, chosen package)
  readonly barberMultiDayGroups = computed<
    { dateIso: string; dateLabel: string; items: AppointmentRecord[] }[]
  >(() => {
    this.currentTimestamp();
    const sourceFilter = this.barberSourceFilter();
    const activeList = this.barberAppointments()
      .filter((apt) => {
        if (apt.source === 'BLOCKED' || apt.status === 'CANCELLED') {
          return false;
        }
        if (this.isPast(apt)) {
          return false;
        }
        if (sourceFilter === 'ONLINE' && (apt.source ?? 'ONLINE') !== 'ONLINE') {
          return false;
        }
        if (sourceFilter === 'PHONE' && apt.source !== 'PHONE') {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.dateIso.localeCompare(b.dateIso) || a.startMinutes - b.startMinutes);

    const groupsMap = new Map<
      string,
      { dateIso: string; dateLabel: string; items: AppointmentRecord[] }
    >();

    for (const apt of activeList) {
      const existing = groupsMap.get(apt.dateIso);
      if (existing) {
        existing.items.push(apt);
      } else {
        groupsMap.set(apt.dateIso, {
          dateIso: apt.dateIso,
          dateLabel: apt.dateLabel,
          items: [apt],
        });
      }
    }

    return Array.from(groupsMap.values());
  });

  // Total upcoming future appointments across the entire agenda strictly starting after current time
  // Excludes ongoing haircut ("clientul care il tunde acum") and past appointments.
  // Constant / fixed total across all day filter tabs.
  readonly totalFutureBarberAppointmentsCount = computed<number>(() => {
    this.currentTimestamp();
    return this.barberAppointments().filter(
      (apt) => apt.source !== 'BLOCKED' && apt.status !== 'CANCELLED' && this.isFutureAppointment(apt)
    ).length;
  });

  // Barber stats for the current filter
  readonly barberActiveBookingsCount = computed<number>(
    () =>
      this.filteredBarberAppointments().filter(
        (a) =>
          a.source !== 'BLOCKED' &&
          (a.status === 'CONFIRMED' || a.status === 'COMPLETED')
      ).length
  );

  readonly barberPhoneBookingsCount = computed<number>(
    () =>
      this.filteredBarberAppointments().filter(
        (a) => a.source === 'PHONE' && a.status !== 'CANCELLED'
      ).length
  );

  readonly barberBlockedCount = computed<number>(
    () =>
      this.filteredBarberAppointments().filter(
        (a) => a.source === 'BLOCKED' && a.status === 'CONFIRMED'
      ).length
  );

  // Reactive form for manual/phone bookings
  readonly phoneBookingForm = this.fb.nonNullable.group({
    serviceId: ['', [Validators.required]],
    dateIso: ['', [Validators.required]],
    startTime: ['', [Validators.required]],
    clientName: ['', [Validators.required, Validators.minLength(2)]],
    clientPhone: [''],
    notes: [''],
  });

  // Available slots for the selected service and date inside the phone booking modal
  readonly phoneModalSlots = signal<TimeSlot[]>([]);

  // Reactive form for blocking an interval, full day off, or multi-day vacation
  readonly blockIntervalForm = this.fb.nonNullable.group({
    blockType: ['INTERVAL' as 'INTERVAL' | 'FULL_DAY' | 'VACATION'],
    dateIso: ['', [Validators.required]],
    endDateIso: [''],
    startTime: ['13:00', [Validators.required]],
    endTime: ['14:00', [Validators.required]],
    reason: ['Pauză de masă / Indisponibil', [Validators.required]],
  });

  // Reactive form for Barber Services & Prices CRUD
  readonly barberServiceForm = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.minLength(2)]],
    durationMinutes: [45, [Validators.required, Validators.min(5)]],
    priceRon: [60, [Validators.required, Validators.min(5)]],
  });

  // Reactive form for adding a date-specific extra available day or extended hours
  readonly extraAvailabilityForm = this.fb.nonNullable.group({
    dateIso: ['', [Validators.required]],
    startTime: ['10:00', [Validators.required]],
    endTime: ['16:00', [Validators.required]],
    note: ['Program suplimentar / Zi deschisă', [Validators.required]],
  });

  // Reactive form for editing/rescheduling an existing client appointment from the card
  readonly editAppointmentForm = this.fb.nonNullable.group({
    serviceId: ['', [Validators.required]],
    dateIso: ['', [Validators.required]],
    startTime: ['', [Validators.required]],
    notes: [''],
  });

  // Reactive form for manually blocking a rare no-show client from online bookings
  readonly manualBlockClientForm = this.fb.nonNullable.group({
    clientName: ['', [Validators.required, Validators.minLength(2)]],
    clientPhone: ['', [Validators.required, Validators.pattern(/^[0-9\s+()-]{9,16}$/)]],
    reason: ['Neprezentare la programare', [Validators.required]],
  });

  ngOnInit(): void {
    const user = this.authService.currentUser();
    if (!user && typeof window !== 'undefined') {
      this.router.navigate(['/login']);
      return;
    }

    this.barberService.getAll().subscribe({
      next: (list) => {
        this.barbers.set(list);
        if (this.authService.isBarber(user)) {
          const userSlug = this.authService.getCurrentBarberSlug(user);
          const matched = list.find((b) => b.slug.toLowerCase() === userSlug.toLowerCase() || userSlug.startsWith(b.slug));
          if (matched && matched.slug !== this.selectedBarberSlug()) {
            this.selectedBarberSlug.set(matched.slug);
            this.refreshAllData();
          }
        }
      },
    });
    const days = this.generateWorkingDays(7);
    this.workingDays.set(days);

    // Set view strictly based on logged-in user's role
    if (this.authService.isBarber(user)) {
      this.viewMode.set('BARBER');
      this.notificationService.requestNotificationPermission();
      // Scalable barber resolution: automatically maps to the logged-in barber's slug (generic, zero hardcoding)
      const userBarberSlug = this.authService.getCurrentBarberSlug(user) || 'filip';
      this.selectedBarberSlug.set(userBarberSlug);
    } else if (this.authService.isAdmin(user)) {
      this.viewMode.set('BARBER');
      this.notificationService.requestNotificationPermission();
      const defaultSlug = this.barbers()[0]?.slug || 'filip';
      this.selectedBarberSlug.set(defaultSlug);
    } else {
      this.viewMode.set('CLIENT');
    }

    // Seed known appointment IDs to prevent false alarms on page load
    this.catalogService.getAllAppointments().forEach((apt) => this.knownAppointmentIds.add(apt.id));

    this.refreshAllData();

    // Start background poller so real client online bookings trigger instant alerts on barber dashboard & phone
    this.startAppointmentPoller();
  }

  ngOnDestroy(): void {
    this.stopAppointmentPoller();
  }

  private startAppointmentPoller(): void {
    if (typeof window === 'undefined') return;
    this.stopAppointmentPoller();

    // Poll every 6 seconds against the Spring Boot API for newly arrived client online bookings
    this.pollIntervalId = setInterval(() => {
      this.currentTimestamp.set(Date.now());
      if (this.viewMode() !== 'BARBER') return;
      const slug = this.selectedBarberSlug();
      if (!slug) return;

      this.catalogService.fetchBarberAppointmentsApi(slug).subscribe({
        next: (currentList) => {
          let hasNewBooking = false;
          for (const apt of currentList) {
            if (!this.knownAppointmentIds.has(apt.id)) {
              this.knownAppointmentIds.add(apt.id);
              // Strictly trigger notifications ONLY for ONLINE bookings from clients, NEVER for manual PHONE entries
              if (!apt.source || apt.source === 'ONLINE') {
                this.notificationService.broadcastNewAppointment(apt);
                hasNewBooking = true;
              }
            }
          }
          this.barberAppointments.set(currentList);
          if (hasNewBooking) {
            this.barberActiveBlocks.set(this.catalogService.getActiveBlocksForBarber(slug));
          }
        },
      });
    }, 6000);
  }

  private stopAppointmentPoller(): void {
    if (this.pollIntervalId) {
      clearInterval(this.pollIntervalId);
      this.pollIntervalId = null;
    }
  }

  refreshAllData(): void {
    const user = this.authService.currentUser();
    const email = user?.email ?? '';
    const phone = user?.phone ?? '';
    const slug = this.selectedBarberSlug();
    if (this.viewMode() === 'BARBER') {
      this.notificationService.setMonitoredBarber(slug);
    } else {
      this.notificationService.clearMonitoredBarber();
    }

    // Immediate local cache render followed by live MongoDB synchronization from Spring Boot API
    this.appointments.set(this.catalogService.getAppointmentsByEmail(email, phone));
    this.barberAppointments.set(slug ? this.catalogService.getAppointmentsByBarber(slug) : []);
    this.barberActiveBlocks.set(this.catalogService.getActiveBlocksForBarber(slug));
    this.barberExtraAvailabilities.set(this.catalogService.getExtraAvailabilityForBarber(slug));

    if (this.viewMode() === 'BARBER' && slug) {
      this.catalogService.fetchBarberAppointmentsApi(slug).subscribe({
        next: (liveList) => {
          liveList.forEach((apt) => this.knownAppointmentIds.add(apt.id));
          this.barberAppointments.set(liveList);
          this.barberActiveBlocks.set(this.catalogService.getActiveBlocksForBarber(slug));
        },
      });
    } else if (email) {
      this.catalogService.fetchMyAppointmentsApi(email, phone).subscribe({
        next: (liveClientList) => {
          this.appointments.set(liveClientList);
        },
      });
    }

    const schedule = this.catalogService.getBarberSchedule(slug);
    this.barberScheduleMode.set(schedule.mode);
    this.barberCustomDays.set(schedule.days.map((d) => ({ ...d })));
    this.blacklist.set(this.catalogService.getBlacklist());

    this.catalogService.fetchServicesByBarber(slug).subscribe({
      next: (services) => this.barberServices.set(services),
    });
  }

  // Switches between Client view and Barber view (allowed only for ADMIN)
  setViewMode(mode: DashboardViewMode, barberSlug?: string): void {
    if (!this.authService.isAdmin()) {
      return;
    }
    this.viewMode.set(mode);
    if (barberSlug) {
      this.selectedBarberSlug.set(barberSlug);
    }
    this.refreshAllData();
  }

  selectBarberTab(slug: string): void {
    this.selectedBarberSlug.set(slug);
    this.refreshAllData();
  }

  // Client actions
  setTab(tab: PortalFilterTab): void {
    this.activeTab.set(tab);
  }

  isPast(apt: AppointmentRecord): boolean {
    this.currentTimestamp();
    return this.catalogService.isPastAppointment(apt);
  }

  isFutureAppointment(apt: AppointmentRecord): boolean {
    this.currentTimestamp();
    if (!apt || !apt.dateIso || !apt.startTime) return false;
    const [yyyy, mm, dd] = apt.dateIso.split('-').map(Number);
    const [hh, min] = apt.startTime.split(':').map(Number);
    const aptStart = new Date(yyyy, mm - 1, dd, hh, min, 0);
    return !isNaN(aptStart.getTime()) && aptStart.getTime() > Date.now();
  }

  canCancel(apt: AppointmentRecord): boolean {
    return this.catalogService.canCancelAppointment(apt);
  }

  getBarberPhone(barberSlug?: string): string {
    const slug = (barberSlug || '').toLowerCase();
    const found = this.barbers().find((b) => b.slug.toLowerCase() === slug);
    return found?.phone || '0770 426 308';
  }

  /**
   * Returns true only when the appointment has an actual phone number entered
   * (excluding empty strings or the 'Fără număr' placeholder).
   */
  hasValidPhone(phone: string | null | undefined): boolean {
    if (!phone) return false;
    const trimmed = phone.trim();
    if (!trimmed || trimmed === 'Fără număr') return false;
    const digits = trimmed.replace(/[^0-9]/g, '');
    return digits.length > 0;
  }

  /**
   * Formats a client's phone number cleanly with a single leading 0 (e.g. "0770 426 308"),
   * eliminating redundant "+40 0..." double-zero artifacts.
   */
  formatDisplayPhone(phone: string | null | undefined): string {
    if (!phone || phone.trim() === 'Fără număr') return 'Fără număr';
    const norm = normalizePhoneNumber(phone);
    // Format Romanian standard 10-digit mobile number: 07XX XXX XXX
    if (norm.length === 10 && norm.startsWith('0')) {
      return `${norm.substring(0, 4)} ${norm.substring(4, 7)} ${norm.substring(7)}`;
    }
    return norm || phone;
  }

  /**
   * Generates a clean tel: link with proper country code, avoiding "+400" double-zero.
   */
  getTelHref(phone: string | null | undefined): string {
    if (!phone) return 'tel:';
    const norm = normalizePhoneNumber(phone);
    if (norm.length === 10 && norm.startsWith('0')) {
      return 'tel:+40' + norm.substring(1);
    }
    return 'tel:' + (norm ? '+40' + norm : '');
  }

  getStatusLabel(apt: AppointmentRecord): string {
    if (apt.status === 'CANCELLED') {
      return 'Anulată';
    }
    if (apt.status === 'NO_SHOW') {
      return 'Neprezentare';
    }
    if (apt.source === 'BLOCKED') {
      return 'Interval Blocat';
    }
    if (apt.status === 'COMPLETED') {
      return 'Finalizată';
    }
    // Automatic completion when appointment time has passed
    if (apt.status === 'CONFIRMED' && this.isPast(apt)) {
      return 'Finalizată';
    }
    return 'Confirmată';
  }

  getStatusModifier(
    apt: AppointmentRecord
  ): 'confirmed' | 'cancelled' | 'completed' | 'noshow' | 'blocked' {
    if (apt.status === 'CANCELLED') {
      return 'cancelled';
    }
    if (apt.status === 'NO_SHOW') {
      return 'noshow';
    }
    if (apt.source === 'BLOCKED') {
      return 'blocked';
    }
    if (apt.status === 'COMPLETED' || this.isPast(apt)) {
      return 'completed';
    }
    return 'confirmed';
  }

  openCancelModal(apt: AppointmentRecord): void {
    if (!this.canCancel(apt)) {
      return;
    }
    this.appointmentToCancel.set(apt);
  }

  closeCancelModal(): void {
    this.appointmentToCancel.set(null);
  }

  confirmCancel(): void {
    const target = this.appointmentToCancel();
    if (!target) {
      return;
    }

    // Guard: Prevent online cancellation if less than 3 hours remain
    if (!this.canCancel(target)) {
      this.closeCancelModal();
      this.showFeedback(
        `Pentru anulări cu mai puțin de 3 ore înainte, te rugăm să apelezi frizerul la ${this.getBarberPhone(target.barberSlug)}.`
      );
      return;
    }

    this.appointmentToCancel.set(null);
    this.catalogService.cancelAppointmentApi(target.id).subscribe({
      next: (ok) => {
        if (ok) {
          this.refreshAllData();
          this.showFeedback(
            `Programarea la ${target.barberName} din ${target.dateLabel}, ora ${target.startTime}, a fost anulată.`
          );
        }
      },
      error: (err) => {
        const appError = this.errorHandler.handleBarberPortalError(err);
        this.showFeedback(appError.message);
      },
    });
  }

  rescheduleOneClick(apt: AppointmentRecord): void {
    this.router.navigate(['/', apt.barberSlug], {
      queryParams: { serviceId: apt.serviceId, rescheduleId: apt.id },
    });
  }

  // Barber dashboard actions
  setBarberTimeFilter(filter: BarberTimeFilter): void {
    this.barberTimeFilter.set(filter);
  }

  setBarberDateFilter(dateIso: string): void {
    this.barberDateFilter.set(dateIso);
  }

  setBarberSourceFilter(source: 'ALL' | 'ONLINE' | 'PHONE'): void {
    this.barberSourceFilter.set(source);
  }

  onBarberDateInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.barberDateFilter.set(input.value || 'ALL');
  }

  onBarberSearchInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.barberSearchQuery.set(input.value);
  }

  // Updates appointment status from Barber table (Completed, No-Show, Cancelled, or Reset)
  setBarberAppointmentStatus(
    apt: AppointmentRecord,
    status: AppointmentRecord['status']
  ): void {
    const ok = this.catalogService.updateAppointmentStatus(apt.id, status);
    if (!ok) {
      return;
    }

    let isNowBlocked = false;
    let currentNoShows = 0;

    // If marked as NO_SHOW, also record client in the Blacklist
    if (status === 'NO_SHOW' && apt.source !== 'BLOCKED') {
      const entry = this.catalogService.addToBlacklist({
        clientName: `${apt.clientLastName} ${apt.clientFirstName}`.trim(),
        clientPhone: apt.clientPhone,
        clientEmail: apt.clientEmail,
        reason: `Neprezentare la ${apt.barberName} pe ${apt.dateLabel} la ${apt.startTime}`,
        addedBy: apt.barberName,
      });
      currentNoShows = entry.noShowCount;
      if (currentNoShows >= 2) {
        isNowBlocked = true;
      }
    }

    this.refreshAllData();

    if (isNowBlocked) {
      this.showFeedback(
        `Clientul ${apt.clientLastName} are ${currentNoShows} neprezentări. Programările online au fost blocate automat.`
      );
      return;
    }

    const labels: Record<AppointmentRecord['status'], string> = {
      COMPLETED: 'marcată ca finalizată',
      NO_SHOW: `marcată ca neprezentare · ${currentNoShows} din 2`,
      CANCELLED:
        apt.source === 'BLOCKED'
          ? 'deblocată, iar intervalul este din nou liber'
          : 'anulată, iar locul a fost eliberat',
      CONFIRMED: 'reconfirmată',
    };

    this.showFeedback(
      `Programarea de la ${apt.startTime} – ${apt.endTime} a fost ${labels[status]}.`
    );
  }

  // Unblocks a client who was restricted due to 2+ no-shows (e.g., after clarifying by phone)
  unblockClient(entry: BlacklistEntry): void {
    const ok = this.catalogService.unblockClient(entry.clientPhone || entry.id);
    if (ok) {
      this.refreshAllData();
      this.showFeedback(
        `Accesul online pentru ${entry.clientName} a fost deblocat.`
      );
    }
  }

  unblockClientByPhone(phone: string, clientName?: string): void {
    const ok = this.catalogService.unblockClient(phone);
    if (ok) {
      this.refreshAllData();
      this.showFeedback(
        `Accesul online pentru ${clientName || phone} a fost deblocat cu succes. Clientul se poate reprograma.`
      );
    }
  }

  isAppointmentClientBlocked(phone: string): boolean {
    return this.catalogService.isClientBlocked(phone).blocked;
  }

  getClientNoShows(phone: string): number {
    return this.catalogService.isClientBlocked(phone).noShowCount;
  }

  // Opens the manual/phone booking modal
  openPhoneBookingModal(): void {
    const services = this.barberServices();
    const defaultServiceId = services[0]?.id ?? '';
    const now = new Date();
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const defaultDateIso =
      this.barberDateFilter() !== 'ALL'
        ? this.barberDateFilter()
        : todayIso;

    this.phoneBookingForm.reset({
      serviceId: defaultServiceId,
      dateIso: defaultDateIso,
      startTime: '',
      clientName: '',
      clientPhone: '',
      notes: '',
    });
    this.phoneFormSubmitted.set(false);
    this.recomputePhoneModalSlots();
    this.phoneModalOpen.set(true);
  }

  closePhoneBookingModal(): void {
    this.phoneModalOpen.set(false);
  }

  onPhoneFormSelectionChange(): void {
    this.phoneBookingForm.controls.startTime.setValue('');
    this.recomputePhoneModalSlots();
  }

  selectPhoneSlot(slot: TimeSlot): void {
    if (!slot.available) {
      return;
    }
    this.phoneBookingForm.controls.startTime.setValue(slot.startTime);
  }

  private generateBarberManualSlots(
    dateIso: string,
    service?: ServiceItem,
    excludeAppointmentId?: string
  ): TimeSlot[] {
    const barberSlug = this.selectedBarberSlug();
    const duration = Math.max(10, service?.durationMinutes ?? 30);
    const dayHours = this.catalogService.getEffectiveDayHours(barberSlug, dateIso);

    // Opening time: use barber's schedule start time (default 10:00 or 09:00)
    let openMinutes = dayHours.working
      ? this.catalogService.parseMinutes(dayHours.startTime)
      : 10 * 60;
    if (isNaN(openMinutes) || openMinutes <= 0) {
      openMinutes = 10 * 60;
    }

    // Extended evening limit for barber manual bookings: up to 22:00 (1320 minutes)
    const barberMaxEveningMinutes = 22 * 60; // 22:00
    const scheduledCloseMinutes = dayHours.working
      ? this.catalogService.parseMinutes(dayHours.endTime)
      : 18 * 60;
    const closeMinutes = Math.max(scheduledCloseMinutes, barberMaxEveningMinutes);

    const occupied = this.catalogService
      .getOccupiedForDay(barberSlug, dateIso)
      .filter((o) => o.id !== excludeAppointmentId);

    // If day is covered by a full-day off or vacation block, no slots appear
    const isFullDayBlocked = occupied.some(
      (b) =>
        b.source === 'BLOCKED' &&
        (b.blockType === 'FULL_DAY' ||
          b.blockType === 'VACATION' ||
          (b.startMinutes <= openMinutes && b.endMinutes >= closeMinutes))
    );
    if (isFullDayBlocked) {
      return [];
    }

    const slots: TimeSlot[] = [];
    let cursor = openMinutes;
    while (cursor + duration <= closeMinutes) {
      const end = cursor + duration;

      // If an interval overlaps with a barber blocked break or vacation, omit it completely so it never appears in the modal
      const overlappingBlock = occupied.find(
        (o) => o.source === 'BLOCKED' && cursor < o.endMinutes && end > o.startMinutes
      );
      if (overlappingBlock) {
        cursor = Math.max(cursor + 5, overlappingBlock.endMinutes);
        continue;
      }

      const isTaken = occupied.some((o) => cursor < o.endMinutes && end > o.startMinutes);
      const start = this.catalogService.formatMinutes(cursor);
      const finish = this.catalogService.formatMinutes(end);

      slots.push({
        startTime: start,
        endTime: finish,
        label: `${start} - ${finish}`,
        available: !isTaken,
      });

      cursor += duration;
    }

    // Dynamic filtering for current day: strictly exclude all slots that have already passed in real-time
    const now = new Date();
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (dateIso === todayIso) {
      const currentMinutes = now.getHours() * 60 + now.getMinutes();
      return slots.filter(
        (s) => this.catalogService.parseMinutes(s.startTime) >= currentMinutes
      );
    }

    return slots;
  }

  private recomputePhoneModalSlots(): void {
    const { serviceId, dateIso } = this.phoneBookingForm.getRawValue();
    let service = this.barberServices().find((s) => s.id === serviceId);
    if (!service) {
      const fallbackServices = this.catalogService.getByBarberSlug(this.selectedBarberSlug());
      service = fallbackServices[0];
      if (service) {
        this.phoneBookingForm.controls.serviceId.setValue(service.id);
      }
    }

    if (!dateIso || !service) {
      this.phoneModalSlots.set([]);
      this.phoneBookingForm.controls.startTime.setValue('');
      return;
    }

    // Generate manual slots for barber: starts from opening and allows evening bookings up to 22:00,
    // with automatic removal of past hours for today.
    const slots = this.generateBarberManualSlots(dateIso, service);
    this.phoneModalSlots.set(slots);

    // Pre-select first available slot for speed
    const firstFree = slots.find((s) => s.available);
    if (firstFree && !this.phoneBookingForm.controls.startTime.value) {
      this.phoneBookingForm.controls.startTime.setValue(firstFree.startTime);
    } else if (!firstFree) {
      this.phoneBookingForm.controls.startTime.setValue('');
    }
  }

  submitPhoneBooking(): void {
    this.phoneFormSubmitted.set(true);
    if (this.phoneBookingForm.invalid) {
      this.phoneBookingForm.markAllAsTouched();
      return;
    }

    const barber = this.currentBarber();
    const val = this.phoneBookingForm.getRawValue();
    let service = this.barberServices().find((s) => s.id === val.serviceId);
    if (!service) {
      const fallbackServices = this.catalogService.getByBarberSlug(this.selectedBarberSlug());
      service = fallbackServices[0];
    }
    const slot = this.phoneModalSlots().find((s) => s.startTime === val.startTime);

    if (!barber || !service || !slot) {
      return;
    }

    const nameParts = val.clientName.trim().split(/\s+/);
    const lastName = nameParts[0] ?? 'Client';
    const firstName = nameParts.slice(1).join(' ') || '';
    const rawPhone = val.clientPhone ? val.clientPhone.trim() : '';
    const cleanPhone = rawPhone.length > 0 ? (normalizePhoneNumber(rawPhone) || rawPhone) : 'Fără număr';

    this.catalogService
      .createAppointmentApi({
        barberSlug: barber.slug,
        barberName: barber.name,
        serviceId: service.id,
        serviceName: service.name,
        durationMinutes: service.durationMinutes,
        slotMinutes: service.slotMinutes,
        priceRon: service.priceRon,
        dateIso: val.dateIso,
        dateLabel: this.formatIsoToRoLabel(val.dateIso),
        startTime: slot.startTime,
        endTime: slot.endTime,
        clientFirstName: firstName,
        clientLastName: lastName,
        clientEmail: 'manual@gangstyle.ro',
        clientPhone: cleanPhone,
        notes: val.notes.trim(),
        source: 'PHONE',
      })
      .subscribe({
        next: (created) => {
          if (created && created.id) {
            this.knownAppointmentIds.add(created.id);
          }
          this.phoneModalOpen.set(false);
          this.refreshAllData();
          this.showFeedback(
            `Programarea manuală pentru ${val.clientName} (${slot.label}) a fost salvată în baza de date!`
          );
        },
        error: (err) => {
          const appError = this.errorHandler.handleBarberPortalError(err);
          this.showFeedback(appError.message);
        },
      });
  }

  // Finds the next actual working day (YYYY-MM-DD) based on the barber's real active schedule
  private findNextRealWorkingDateIso(barberSlug: string, startOffsetDays = 0): string {
    const cursor = new Date();
    cursor.setDate(cursor.getDate() + startOffsetDays);
    for (let i = 0; i < 30; i++) {
      const yyyy = cursor.getFullYear();
      const mm = String(cursor.getMonth() + 1).padStart(2, '0');
      const dd = String(cursor.getDate()).padStart(2, '0');
      const iso = `${yyyy}-${mm}-${dd}`;
      if (this.catalogService.getEffectiveDayHours(barberSlug, iso).working) {
        return iso;
      }
      cursor.setDate(cursor.getDate() + 1);
    }
    return this.workingDays()[0]?.iso ?? '';
  }

  // Opens the block interval / day off / vacation modal defaulting to a real working day
  openBlockModal(): void {
    const barber = this.currentBarber();
    const slug = barber?.slug ?? '';
    const filterIso = this.barberDateFilter();
    const isFilterWorking =
      filterIso !== 'ALL' &&
      slug &&
      this.catalogService.getEffectiveDayHours(slug, filterIso).working;

    const defaultDateIso = isFilterWorking
      ? filterIso
      : slug
        ? this.findNextRealWorkingDateIso(slug, 0)
        : (this.workingDays()[0]?.iso ?? '');

    const defaultEndIso = slug
      ? this.findNextRealWorkingDateIso(slug, 3)
      : (this.workingDays()[2]?.iso ?? defaultDateIso);

    this.blockIntervalForm.reset({
      blockType: 'INTERVAL',
      dateIso: defaultDateIso,
      endDateIso: defaultEndIso >= defaultDateIso ? defaultEndIso : defaultDateIso,
      startTime: '13:00',
      endTime: '14:00',
      reason: 'Pauză de masă',
    });
    this.blockConflicts.set([]);
    this.blockFormSubmitted.set(false);
    this.blockModalOpen.set(true);
  }

  closeBlockModal(): void {
    this.blockConflicts.set([]);
    this.blockModalOpen.set(false);
  }

  clearBlockConflicts(): void {
    if (this.blockConflicts().length > 0) {
      this.blockConflicts.set([]);
    }
  }

  setBlockType(type: 'INTERVAL' | 'FULL_DAY' | 'VACATION'): void {
    this.blockIntervalForm.controls.blockType.setValue(type);
    this.blockConflicts.set([]);
    const currentStartIso = this.blockIntervalForm.controls.dateIso.value;
    if (type === 'FULL_DAY') {
      this.blockIntervalForm.controls.startTime.setValue('10:00');
      this.blockIntervalForm.controls.endTime.setValue('18:00');
      this.blockIntervalForm.controls.reason.setValue('Zi liberă');
    } else if (type === 'VACATION') {
      this.blockIntervalForm.controls.startTime.setValue('00:00');
      this.blockIntervalForm.controls.endTime.setValue('23:59');
      if (!this.blockIntervalForm.controls.endDateIso.value) {
        this.blockIntervalForm.controls.endDateIso.setValue(currentStartIso);
      }
      this.blockIntervalForm.controls.reason.setValue('Concediu');
    } else {
      this.blockIntervalForm.controls.startTime.setValue('13:00');
      this.blockIntervalForm.controls.endTime.setValue('14:00');
      this.blockIntervalForm.controls.reason.setValue('Pauză de masă');
    }
  }

  // Validates and submits a time block; if existing client appointments overlap, pauses and shows a warning with direct call action
  submitBlockInterval(forceConfirm = false): void {
    this.blockFormSubmitted.set(true);
    if (this.blockIntervalForm.invalid) {
      this.blockIntervalForm.markAllAsTouched();
      return;
    }

    const barber = this.currentBarber();
    if (!barber) {
      return;
    }

    const val = this.blockIntervalForm.getRawValue();
    const dayHours = this.catalogService.getEffectiveDayHours(barber.slug, val.dateIso);
    const startTime = val.blockType === 'FULL_DAY' ? dayHours.startTime : val.startTime;
    const endTime = val.blockType === 'FULL_DAY' ? dayHours.endTime : val.endTime;

    if (val.blockType === 'VACATION') {
      const endIso = val.endDateIso || val.dateIso;
      if (endIso < val.dateIso) {
        this.showFeedback('Data de sfârșit trebuie să fie după data de început.');
        return;
      }
      // Verify at least one day in the vacation range is an actual working day
      const [sy, sm, sd] = val.dateIso.split('-').map(Number);
      const [ey, em, ed] = endIso.split('-').map(Number);
      const cursor = new Date(sy, sm - 1, sd);
      const endDate = new Date(ey, em - 1, ed);
      let hasWorkingDay = false;
      let guard = 0;
      while (cursor.getTime() <= endDate.getTime() && guard < 60) {
        const iso = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
        if (this.catalogService.getEffectiveDayHours(barber.slug, iso).working) {
          hasWorkingDay = true;
          break;
        }
        cursor.setDate(cursor.getDate() + 1);
        guard++;
      }
      if (!hasWorkingDay) {
        this.showFeedback('Perioada aleasă conține doar zile deja libere în programul tău.');
        return;
      }
    } else {
      // Prevent blocking a day that is already non-working in the barber's real active schedule
      if (!dayHours.working) {
        this.showFeedback(
          `${this.formatIsoToRoLabel(val.dateIso)} este deja zi liberă în programul tău.`
        );
        return;
      }
      if (val.blockType === 'INTERVAL') {
        if (startTime >= endTime) {
          this.showFeedback('Ora de sfârșit trebuie să fie după ora de început.');
          return;
        }
        if (endTime <= dayHours.startTime || startTime >= dayHours.endTime) {
          this.showFeedback(
            `Intervalul este în afara programului tău de lucru: ${dayHours.startTime} – ${dayHours.endTime}.`
          );
          return;
        }
      }
    }

    // Check if there are already scheduled clients in this interval before applying the block
    if (!forceConfirm) {
      const conflicts = this.catalogService.findConflictingAppointmentsForBlock({
        barberSlug: barber.slug,
        blockType: val.blockType,
        dateIso: val.dateIso,
        endDateIso: val.endDateIso || val.dateIso,
        startTime,
        endTime,
      });

      if (conflicts.length > 0) {
        this.blockConflicts.set(conflicts);
        return;
      }
    }

    if (val.blockType === 'VACATION') {
      const endIso = val.endDateIso || val.dateIso;
      this.catalogService.blockVacationRange({
        barberSlug: barber.slug,
        barberName: barber.name,
        startDateIso: val.dateIso,
        endDateIso: endIso,
        reason: val.reason.trim() || 'Concediu',
      });

      this.blockConflicts.set([]);
      this.blockModalOpen.set(false);
      this.refreshAllData();
      this.showFeedback(
        `Concediu blocat: ${this.formatIsoToRoLabel(val.dateIso)} – ${this.formatIsoToRoLabel(endIso)}`
      );
      return;
    }

    this.catalogService.blockTimeInterval({
      barberSlug: barber.slug,
      barberName: barber.name,
      dateIso: val.dateIso,
      dateLabel: this.formatIsoToRoLabel(val.dateIso),
      startTime,
      endTime,
      reason: val.reason.trim(),
      blockType: val.blockType,
    });

    this.blockConflicts.set([]);
    this.blockModalOpen.set(false);
    this.refreshAllData();
    this.showFeedback(
      val.blockType === 'FULL_DAY'
        ? `Zi blocată: ${this.formatIsoToRoLabel(val.dateIso)}`
        : `Interval blocat: ${startTime} – ${endTime}, ${this.formatIsoToRoLabel(val.dateIso)}`
    );
  }

  // Confirms the block for new public visitors while preserving already scheduled client appointments
  confirmBlockIntervalAnyway(): void {
    this.submitBlockInterval(true);
  }

  removeBarberBlock(block: BarberBlockSummary): void {
    const ok = this.catalogService.removeBarberBlock(block.id);
    if (ok) {
      this.refreshAllData();
      this.showFeedback(`Interval deblocat: ${block.label}`);
    }
  }

  // Opens modal to add a one-off working day (e.g. Sunday/Saturday) or extended hours without changing the recurring schedule
  openExtraAvailabilityModal(): void {
    const now = new Date();
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const defaultDateIso = `${yyyy}-${mm}-${dd}`;

    this.extraAvailabilityForm.reset({
      dateIso: defaultDateIso,
      startTime: '10:00',
      endTime: '16:00',
      note: 'Program suplimentar / Zi deschisă',
    });
    this.extraAvailFormSubmitted.set(false);
    this.extraAvailModalOpen.set(true);
  }

  closeExtraAvailabilityModal(): void {
    this.extraAvailModalOpen.set(false);
  }

  submitExtraAvailability(): void {
    this.extraAvailFormSubmitted.set(true);
    if (this.extraAvailabilityForm.invalid) {
      this.extraAvailabilityForm.markAllAsTouched();
      return;
    }

    const barber = this.currentBarber();
    if (!barber) {
      return;
    }

    const val = this.extraAvailabilityForm.getRawValue();
    if (val.startTime >= val.endTime) {
      this.showFeedback('Ora de sfârșit trebuie să fie după ora de început.');
      return;
    }

    const created = this.catalogService.addExtraAvailability({
      barberSlug: barber.slug,
      dateIso: val.dateIso,
      dateLabel: this.formatIsoToRoLabel(val.dateIso),
      startTime: val.startTime,
      endTime: val.endTime,
      note: val.note.trim(),
    });

    this.extraAvailModalOpen.set(false);
    this.refreshAllData();
    this.showFeedback(
      `Program extra adăugat: ${created.dateLabel}, ${created.startTime} – ${created.endTime}`
    );
  }

  removeExtraAvailability(item: BarberExtraAvailability): void {
    const ok = this.catalogService.removeExtraAvailability(item.id);
    if (ok) {
      this.refreshAllData();
      this.showFeedback(`Program extra eliminat: ${item.dateLabel}`);
    }
  }

  // Opens modal to edit/reschedule an appointment directly from the client card
  openEditAppointmentModal(apt: AppointmentRecord): void {
    this.editingAppointment.set(apt);
    this.editAppointmentForm.reset({
      serviceId: apt.serviceId,
      dateIso: apt.dateIso,
      startTime: apt.startTime,
      notes: apt.notes ?? '',
    });
    this.recomputeEditAppointmentSlots();
    this.editAppointmentModalOpen.set(true);
  }

  closeEditAppointmentModal(): void {
    this.editAppointmentModalOpen.set(false);
    this.editingAppointment.set(null);
  }

  onEditAppointmentChange(): void {
    this.recomputeEditAppointmentSlots();
  }

  selectEditAppointmentSlot(slot: TimeSlot): void {
    if (!slot.available) {
      return;
    }
    this.editAppointmentForm.controls.startTime.setValue(slot.startTime);
  }

  private recomputeEditAppointmentSlots(): void {
    const currentApt = this.editingAppointment();
    if (!currentApt) {
      this.editAppointmentSlots.set([]);
      return;
    }

    const { serviceId, dateIso } = this.editAppointmentForm.getRawValue();
    const service =
      this.barberServices().find((s) => s.id === serviceId) ?? {
        id: currentApt.serviceId,
        barberSlug: currentApt.barberSlug,
        name: currentApt.serviceName,
        durationMinutes: currentApt.durationMinutes,
        slotMinutes: currentApt.slotMinutes,
        priceRon: currentApt.priceRon,
      };

    if (!dateIso) {
      this.editAppointmentSlots.set([]);
      return;
    }

    // Attempt to get standard schedule slots; if empty (weekend, custom hours, or outside schedule),
    // always fall back to full working slots so the barber can edit and reschedule without any restrictions!
    const rawSlots = this.generateBarberManualSlots(dateIso, service, currentApt.id);

    const adjustedSlots = rawSlots.map((slot) => {
      if (dateIso === currentApt.dateIso && slot.startTime === currentApt.startTime) {
        return { ...slot, available: true };
      }
      return slot;
    });

    this.editAppointmentSlots.set(adjustedSlots);
    const currentSelectedStart = this.editAppointmentForm.controls.startTime.value;
    const stillValid = adjustedSlots.some(
      (s) => s.available && s.startTime === currentSelectedStart
    );
    if (!stillValid) {
      const firstFree = adjustedSlots.find((s) => s.available);
      this.editAppointmentForm.controls.startTime.setValue(firstFree?.startTime ?? '');
    }
  }

  submitEditAppointment(): void {
    const currentApt = this.editingAppointment();
    if (!currentApt || this.editAppointmentForm.invalid) {
      this.editAppointmentForm.markAllAsTouched();
      return;
    }

    const val = this.editAppointmentForm.getRawValue();
    const selectedSrv = this.barberServices().find((s) => s.id === val.serviceId);
    const changes = {
      dateIso: val.dateIso,
      dateLabel: this.formatIsoToRoLabel(val.dateIso),
      startTime: val.startTime,
      serviceId: val.serviceId,
      serviceName: selectedSrv?.name,
      durationMinutes: selectedSrv?.durationMinutes,
      priceRon: selectedSrv?.priceRon,
      notes: val.notes,
    };

    this.catalogService.updateAppointmentApi(currentApt.id, changes).subscribe({
      next: (updated) => {
        this.closeEditAppointmentModal();
        if (updated) {
          this.refreshAllData();
          this.showFeedback(
            `Programarea pentru ${updated.clientLastName} ${updated.clientFirstName} a fost mutată pe ${updated.dateLabel} (${updated.startTime} – ${updated.endTime}).`
          );
        }
      },
      error: (err) => {
        const appError = this.errorHandler.handleBarberPortalError(err);
        this.showFeedback(appError.message);
      },
    });
  }

  // Opens modal to manually block an unreliable client who failed to show up (rare 1% case)
  openManualBlockClientModal(): void {
    this.manualBlockClientForm.reset({
      clientName: '',
      clientPhone: '',
      reason: 'Neprezentare la programare',
    });
    this.manualBlockClientSubmitted.set(false);
    this.manualBlockClientModalOpen.set(true);
  }

  closeManualBlockClientModal(): void {
    this.manualBlockClientModalOpen.set(false);
  }

  submitManualBlockClient(): void {
    this.manualBlockClientSubmitted.set(true);
    if (this.manualBlockClientForm.invalid) {
      this.manualBlockClientForm.markAllAsTouched();
      return;
    }

    const val = this.manualBlockClientForm.getRawValue();
    const entry = this.catalogService.addToBlacklist({
      clientName: val.clientName.trim(),
      clientPhone: val.clientPhone.trim(),
      reason: val.reason.trim() || 'Neprezentare la programare',
      noShowCount: 2,
      addedBy: this.currentBarber()?.name || 'Frizer',
    });

    this.closeManualBlockClientModal();
    this.refreshAllData();
    this.showFeedback(
      `Clientul ${entry.clientName} (${entry.clientPhone}) a fost restricționat de la programările online.`
    );
  }

  // Switches between STANDARD salon schedule and CUSTOM weekly schedule
  selectScheduleMode(mode: 'STANDARD' | 'CUSTOM'): void {
    this.barberScheduleMode.set(mode);
    const slug = this.selectedBarberSlug();
    const barberName = this.currentBarber()?.name ?? slug;

    const currentDays =
      this.barberCustomDays().length === 7
        ? this.barberCustomDays()
        : this.catalogService.getDefaultDaysSchedule();

    const config: BarberScheduleConfig = {
      barberSlug: slug,
      mode,
      days: currentDays,
      updatedAt: new Date().toISOString(),
    };

    this.catalogService.saveBarberSchedule(config);
    if (this.phoneModalOpen()) {
      this.recomputePhoneModalSlots();
    }

    if (mode === 'STANDARD') {
      this.showFeedback(
        'Programul standard (Luni–Vineri, 10:00–18:00) a fost activat.'
      );
    } else {
      this.showFeedback(
        'Program personalizat selectat. Configurează zilele și apasă Salvează.'
      );
    }
  }

  toggleDayWorking(dayOfWeek: number): void {
    this.barberCustomDays.update((days) =>
      days.map((d) => (d.dayOfWeek === dayOfWeek ? { ...d, working: !d.working } : d))
    );
  }

  updateDayStartTime(dayOfWeek: number, event: Event): void {
    const select = event.target as HTMLSelectElement;
    const value = select.value;
    this.barberCustomDays.update((days) =>
      days.map((d) => (d.dayOfWeek === dayOfWeek ? { ...d, startTime: value } : d))
    );
  }

  updateDayEndTime(dayOfWeek: number, event: Event): void {
    const select = event.target as HTMLSelectElement;
    const value = select.value;
    this.barberCustomDays.update((days) =>
      days.map((d) => (d.dayOfWeek === dayOfWeek ? { ...d, endTime: value } : d))
    );
  }

  saveCustomSchedule(): void {
    const slug = this.selectedBarberSlug();
    const barberName = this.currentBarber()?.name ?? slug;
    const days = this.barberCustomDays();

    for (const day of days) {
      if (day.working && day.startTime >= day.endTime) {
        this.showFeedback(
          `Pentru ${day.dayName}, ora de sfârșit (${day.endTime}) trebuie să fie după ora de început (${day.startTime}).`
        );
        return;
      }
    }

    this.catalogService.saveBarberSchedule({
      barberSlug: slug,
      mode: 'CUSTOM',
      days,
      updatedAt: new Date().toISOString(),
    });
    this.barberScheduleMode.set('CUSTOM');
    if (this.phoneModalOpen()) {
      this.recomputePhoneModalSlots();
    }
    this.showFeedback('Programul personalizat a fost salvat.');
  }

  // Opens modal for Barber to Add or Edit a Service & Price
  openBarberServiceModal(service?: ServiceItem): void {
    this.serviceFormSubmitted.set(false);
    if (service) {
      this.editingServiceId.set(service.id);
      this.barberServiceForm.reset({
        name: service.name,
        durationMinutes: service.durationMinutes,
        priceRon: service.priceRon,
      });
    } else {
      this.editingServiceId.set(null);
      this.barberServiceForm.reset({
        name: '',
        durationMinutes: 45,
        priceRon: 60,
      });
    }
    this.serviceModalOpen.set(true);
  }

  closeBarberServiceModal(): void {
    this.serviceModalOpen.set(false);
    this.editingServiceId.set(null);
  }

  submitBarberService(): void {
    this.serviceFormSubmitted.set(true);
    if (this.barberServiceForm.invalid) {
      this.barberServiceForm.markAllAsTouched();
      return;
    }

    const val = this.barberServiceForm.getRawValue();
    const editId = this.editingServiceId();

    if (editId) {
      this.catalogService
        .updateServiceApi(editId, {
          barberSlug: this.selectedBarberSlug(),
          name: val.name,
          durationMinutes: Number(val.durationMinutes),
          priceRon: Number(val.priceRon),
        })
        .subscribe({
          next: () => {
            this.closeBarberServiceModal();
            this.refreshAllData();
            this.showFeedback(
              `Serviciul „${val.name}” (${val.priceRon} RON) a fost actualizat în baza de date!`
            );
          },
          error: (err) => {
            const appError = this.errorHandler.handleBarberPortalError(err);
            this.showFeedback(appError.message);
          },
        });
    } else {
      this.catalogService
        .createServiceApi({
          barberTarget: this.selectedBarberSlug(),
          name: val.name,
          durationMinutes: Number(val.durationMinutes),
          priceRon: Number(val.priceRon),
        })
        .subscribe({
          next: () => {
            this.closeBarberServiceModal();
            this.refreshAllData();
            this.showFeedback(
              `Pachetul nou „${val.name}” (${val.priceRon} RON) a fost salvat pentru ${this.currentBarber()?.name}!`
            );
          },
          error: (err) => {
            const appError = this.errorHandler.handleBarberPortalError(err);
            this.showFeedback(appError.message);
          },
        });
    }
  }

  // Opens confirmation modal before deleting a barber service package.
  openDeleteBarberServiceModal(service: ServiceItem): void {
    this.serviceToDelete.set(service);
  }

  closeDeleteBarberServiceModal(): void {
    this.serviceToDelete.set(null);
  }

  // Deletes the selected service package after modal confirmation.
  confirmDeleteBarberService(): void {
    const target = this.serviceToDelete();
    if (!target) {
      return;
    }

    this.catalogService.deleteServiceApi(target.id).subscribe({
      next: () => {
        this.serviceToDelete.set(null);
        this.refreshAllData();
        this.showFeedback(`Serviciul „${target.name}” a fost șters din baza de date.`);
      },
      error: (err) => {
        this.serviceToDelete.set(null);
        const appError = this.errorHandler.handleBarberPortalError(err);
        this.showFeedback(appError.message);
      },
    });
  }

  // Opens confirmation modal to delete/cancel appointment from Barber view
  openDeleteModalForBarber(apt: AppointmentRecord): void {
    this.appointmentToDelete.set(apt);
  }

  closeDeleteModal(): void {
    this.appointmentToDelete.set(null);
  }

  confirmDeleteAppointment(): void {
    const target = this.appointmentToDelete();
    if (!target) {
      return;
    }

    this.appointmentToDelete.set(null);
    this.catalogService.cancelAppointmentApi(target.id).subscribe({
      next: (ok) => {
        if (ok) {
          this.refreshAllData();
          this.showFeedback(
            `Programarea pentru ${target.clientLastName} ${target.clientFirstName} (${target.startTime} - ${target.endTime}) a fost ștearsă, iar intervalul a fost eliberat.`
          );
        }
      },
      error: (err) => {
        const appError = this.errorHandler.handleBarberPortalError(err);
        this.showFeedback(appError.message);
      },
    });
  }

  closeAllModals(): void {
    this.closeCancelModal();
    this.closeDeleteModal();
    this.closePhoneBookingModal();
    this.closeBlockModal();
    this.closeExtraAvailabilityModal();
    this.closeEditAppointmentModal();
    this.closeManualBlockClientModal();
    this.closeBarberServiceModal();
    this.closeDeleteBarberServiceModal();
    this.twoFactorModalOpen.set(false);
  }

  openTwoFactorModal(): void {
    this.twoFactorModalOpen.set(true);
  }

  closeTwoFactorModal(): void {
    this.twoFactorModalOpen.set(false);
  }

  onTwoFactorStatusChanged(msg: string): void {
    this.showFeedback(msg);
  }

  logout(): void {
    this.authService.logout();
    this.router.navigate(['/']);
  }

  private feedbackTimer: ReturnType<typeof setTimeout> | null = null;

  private showFeedback(msg: string): void {
    this.feedbackMessage.set(msg);
    if (this.feedbackTimer) {
      clearTimeout(this.feedbackTimer);
    }
    this.feedbackTimer = setTimeout(() => {
      this.feedbackMessage.set(null);
      this.feedbackTimer = null;
    }, 3500);
  }

  private formatIsoToRoLabel(iso: string): string {
    const found = this.workingDays().find((d) => d.iso === iso);
    if (found) {
      return found.fullLabel;
    }
    const [yyyy, mm, dd] = iso.split('-').map(Number);
    if (!yyyy || !mm || !dd) {
      return iso;
    }
    const d = new Date(yyyy, mm - 1, dd);
    const days = ['Duminică', 'Luni', 'Marți', 'Miercuri', 'Joi', 'Vineri', 'Sâmbătă'];
    const months = [
      'Ianuarie',
      'Februarie',
      'Martie',
      'Aprilie',
      'Mai',
      'Iunie',
      'Iulie',
      'August',
      'Septembrie',
      'Octombrie',
      'Noiembrie',
      'Decembrie',
    ];
    return `${days[d.getDay()]}, ${d.getDate()} ${months[d.getMonth()]}`;
  }

  private generateWorkingDays(count: number): WorkingDayOption[] {
    const dayNamesShort = ['Dum', 'Lun', 'Mar', 'Mie', 'Joi', 'Vin', 'Sâm'];
    const dayNamesFull = [
      'Duminică',
      'Luni',
      'Marți',
      'Miercuri',
      'Joi',
      'Vineri',
      'Sâmbătă',
    ];
    const monthsShort = [
      'Ian',
      'Feb',
      'Mar',
      'Apr',
      'Mai',
      'Iun',
      'Iul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];
    const monthsFull = [
      'Ianuarie',
      'Februarie',
      'Martie',
      'Aprilie',
      'Mai',
      'Iunie',
      'Iulie',
      'August',
      'Septembrie',
      'Octombrie',
      'Noiembrie',
      'Decembrie',
    ];

    const result: WorkingDayOption[] = [];
    const cursor = new Date();

    for (let i = 0; i < count; i++) {
      const dayOfWeek = cursor.getDay();
      const yyyy = cursor.getFullYear();
      const mm = String(cursor.getMonth() + 1).padStart(2, '0');
      const dd = String(cursor.getDate()).padStart(2, '0');
      const iso = `${yyyy}-${mm}-${dd}`;

      result.push({
        iso,
        shortLabel: `${dayNamesShort[dayOfWeek]}, ${cursor.getDate()} ${monthsShort[cursor.getMonth()]}`,
        fullLabel: `${dayNamesFull[dayOfWeek]}, ${cursor.getDate()} ${monthsFull[cursor.getMonth()]}`,
      });
      cursor.setDate(cursor.getDate() + 1);
    }

    return result;
  }
}
