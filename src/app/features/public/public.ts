import { Component, computed, effect, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { BarberService } from '../../core/services/barber.service';
import { ClientStorageService } from '../../core/services/client-storage.service';
import { ServiceCatalogService } from '../../core/services/service-catalog.service';
import { BarberCard } from '../../shared/components/barber-card/barber-card';
import { Barber } from '../../shared/models/barber.model';

interface HeroSlide {
  src: string;
  alt: string;
  position: string;
}

@Component({
  selector: 'app-public',
  imports: [BarberCard],
  templateUrl: './public.html',
  styleUrl: './public.scss',
})
export class Public implements OnInit, OnDestroy {
  private readonly router = inject(Router);
  private readonly barberService = inject(BarberService);
  private readonly clientStorage = inject(ClientStorageService);
  private readonly serviceCatalog = inject(ServiceCatalogService);
  readonly authService = inject(AuthService);

  readonly heroSlides: HeroSlide[] = [
    {
      src: '/images/salon-2.jpg',
      alt: 'Interior Gang Style Barber Shop Giurgiu - scaune și oglinzi',
      position: 'center 48%',
    },
    {
      src: '/images/salon-3.jpg',
      alt: 'Gang Style Barber Shop Giurgiu - perete cărămidă și semn luminos',
      position: 'center 42%',
    },
  ];
  readonly activeSlideIndex = signal(0);
  private slideTimer: ReturnType<typeof setInterval> | null = null;
  private touchStartX: number | null = null;

  readonly isBarber = computed(() => {
    return this.authService.isBarber();
  });

  readonly isAdmin = computed(() => {
    return this.authService.isAdmin();
  });

  readonly isStaff = computed(() => {
    return this.authService.isBarber() || this.authService.isAdmin();
  });

  readonly barbers = signal<Barber[]>(this.barberService.getInitialBarbers());
  readonly isLoadingBarbers = signal(false);
  readonly barbersError = signal<string | null>(null);

  // Barber id/slug from the client's actual last visit
  readonly lastVisitBarberId = signal<string | null>(null);

  constructor() {
    effect(() => {
      const user = this.authService.currentUser();
      const loggedIn = this.authService.isLoggedIn();
      const staff = this.isStaff();

      if (loggedIn && staff) {
        this.lastVisitBarberId.set(null);
        return;
      }

      if (loggedIn && user?.email) {
        // For authenticated clients, always resolve "Ultima vizită" from their real backend appointments
        // so stale localStorage from another account never leaks onto a new or different user.
        this.lastVisitBarberId.set(null);
        this.serviceCatalog.fetchMyAppointmentsApi(user.email, user.phone).subscribe({
          next: (records) => {
            const valid = (records || [])
              .filter((apt) => apt.status !== 'CANCELLED' && apt.status !== 'NO_SHOW')
              .sort((a, b) => b.dateIso.localeCompare(a.dateIso) || b.startMinutes - a.startMinutes);

            this.lastVisitBarberId.set(valid.length > 0 ? valid[0].barberSlug : null);
          },
          error: () => {
            this.lastVisitBarberId.set(null);
          },
        });
        return;
      }

      // Guest visitor (not logged in): fall back to localStorage returning-client hint
      this.lastVisitBarberId.set(this.clientStorage.getLastBarberId());
    });
  }

  ngOnInit(): void {
    this.loadBarbers();
    this.startAutoSlide();
  }

  ngOnDestroy(): void {
    this.stopAutoSlide();
  }

  startAutoSlide(): void {
    if (typeof window === 'undefined') return;
    this.stopAutoSlide();
    this.slideTimer = setInterval(() => {
      this.activeSlideIndex.update((i) => (i + 1) % this.heroSlides.length);
    }, 2750);
  }

  stopAutoSlide(): void {
    if (this.slideTimer) {
      clearInterval(this.slideTimer);
      this.slideTimer = null;
    }
  }

  goToSlide(index: number): void {
    this.activeSlideIndex.set(index);
    this.startAutoSlide();
  }

  stepSlide(delta: number): void {
    const total = this.heroSlides.length;
    this.activeSlideIndex.update((i) => (i + delta + total) % total);
    this.startAutoSlide();
  }

  onHeroTouchStart(event: TouchEvent): void {
    if (event.touches.length === 1) {
      this.touchStartX = event.touches[0].clientX;
    }
  }

  onHeroTouchEnd(event: TouchEvent): void {
    if (this.touchStartX === null || event.changedTouches.length !== 1) return;
    const dx = event.changedTouches[0].clientX - this.touchStartX;
    this.touchStartX = null;
    if (Math.abs(dx) >= 36) {
      this.stepSlide(dx < 0 ? 1 : -1);
    }
  }

  // Allows guest visitors to clear their saved preferred barber from this device at any time
  forgetLastBarber(): void {
    this.clientStorage.clearProfile();
    this.lastVisitBarberId.set(null);
  }

  loadBarbers(): void {
    if (this.barbers().length === 0) {
      this.isLoadingBarbers.set(true);
    }
    this.barbersError.set(null);

    this.barberService.getAll().subscribe({
      next: (data) => {
        if (data && data.length > 0) {
          this.barbers.set(data);
        }
        this.isLoadingBarbers.set(false);
      },
      error: () => {
        if (this.barbers().length === 0) {
          this.barbersError.set(
            'Nu am putut încărca lista de frizeri. Verifică dacă serverul backend este pornit.'
          );
        }
        this.isLoadingBarbers.set(false);
      },
    });
  }
}
