import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { catchError, map, Observable, of, throwError, timeout } from 'rxjs';
import { Barber } from '../../shared/models/barber.model';
import { buildApiUrl } from '../config/api-url.util';
import { formatRomanianPhone, normalizePhoneNumber } from './service-catalog.service';

// Barber data service connected to the Spring Boot REST API (/api/barbers).
@Injectable({ providedIn: 'root' })
export class BarberService {
  private readonly http = inject(HttpClient);
  // Resolved centrally via environment.ts (dev) / environment.prod.ts (prod)
  private readonly apiUrl = buildApiUrl('/api/barbers');
  private readonly portfolioStorageKey = 'gangstyle_barber_portfolios_v1';
  private readonly phoneStorageKey = 'gangstyle_barber_phones_v1';

  // Reactive map of custom/edited barber portfolios (slug -> array of image URLs / compressed data URLs)
  readonly customPortfolios = signal<Record<string, string[]>>(this.loadCustomPortfolios());

  // Reactive map of custom/edited barber phone numbers (slug -> formatted phone number)
  readonly customPhones = signal<Record<string, string>>(this.loadCustomPhones());

  private readonly fallbackBarbers: Barber[] = [
    {
      id: 'b-filip',
      name: 'Filip',
      slug: 'filip',
      phone: '0736 409 449',
      bio: 'Fondator Gang Style cu peste 5 ani experiență în frizerie modernă.',
      specialties: ['Skin Fade', 'Contur Barbă cu Briciul', 'Styling Texturat'],
      portfolio: [
        '/images/salon.jpg',
        '/images/salon2.jpg',
        '/images/salon3.jpg',
        '/images/about.jpg',
      ],
    },
    {
      id: 'b-sebi',
      name: 'Sebi',
      slug: 'sebi',
      phone: '0771 377 643',
      bio: 'Specialist în tunsori clasice și îngrijirea bărbii cu prosop cald.',
      specialties: ['Tuns Clasic', 'Tratament Barbă cu Prosop Cald', 'Modern Crop'],
      portfolio: [
        '/images/salon2.jpg',
        '/images/salon3.jpg',
        '/images/salon.jpg',
        '/images/about.jpg',
      ],
    },
  ];

  private loadCustomPhones(): Record<string, string> {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {};
    }
    try {
      const raw = window.localStorage.getItem(this.phoneStorageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private saveCustomPhones(mapData: Record<string, string>): void {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(this.phoneStorageKey, JSON.stringify(mapData));
      } catch {
        // Ignore storage errors
      }
    }
  }

  // Updates a barber's public phone number reactively and persists it to MongoDB via PUT /api/barbers/{slug}/phone
  updateBarberPhone(slug: string, phone: string): void {
    const cleanSlug = (slug || '').trim().toLowerCase();
    if (!cleanSlug) return;
    const cleanPhone = normalizePhoneNumber(phone);
    const formatted = formatRomanianPhone(cleanPhone) || phone.trim();
    const updated = {
      ...this.customPhones(),
      [cleanSlug]: formatted,
    };
    this.customPhones.set(updated);
    this.saveCustomPhones(updated);

    // Persist directly to MongoDB backend
    this.http
      .put<Barber>(`${this.apiUrl}/${cleanSlug}/phone`, { phone: formatted })
      .pipe(
        timeout(3500),
        catchError(() => of(null))
      )
      .subscribe();
  }

  // Retrieves the current phone number for any barber (custom override or fallback)
  getBarberPhone(slug: string): string {
    const cleanSlug = (slug || '').trim().toLowerCase();
    const custom = this.customPhones()[cleanSlug];
    if (custom) return custom;
    const found = this.fallbackBarbers.find((b) => b.slug.toLowerCase() === cleanSlug);
    return found?.phone || (cleanSlug === 'sebi' ? '0771 377 643' : '0736 409 449');
  }

  private loadCustomPortfolios(): Record<string, string[]> {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {};
    }
    try {
      const raw = window.localStorage.getItem(this.portfolioStorageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private saveCustomPortfolios(mapData: Record<string, string[]>): void {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(this.portfolioStorageKey, JSON.stringify(mapData));
      } catch {
        // Ignore storage quota errors
      }
    }
  }

  // Updates a barber's portfolio reactively, saves to localStorage, and syncs to Spring Boot backend
  updatePortfolio(slug: string, portfolio: string[]): void {
    const cleanSlug = (slug || '').trim().toLowerCase();
    if (!cleanSlug) return;
    const cleanList = (portfolio || []);
    const updatedMap = {
      ...this.customPortfolios(),
      [cleanSlug]: cleanList,
    };
    this.customPortfolios.set(updatedMap);
    this.saveCustomPortfolios(updatedMap);

    // Sync asynchronously with backend MongoDB (extended timeout for multi-photo HD uploads on 4G/ngrok)
    this.http
      .put<Barber>(`${this.apiUrl}/${cleanSlug}/portfolio`, cleanList)
      .pipe(
        timeout(30000),
        catchError(() => of(null))
      )
      .subscribe();
  }

  // Compresses an uploaded image file at high HD clarity while preserving exact original aspect ratio
  compressImageFile(file: File, maxDimension = 1600, quality = 0.9): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Nu s-a putut citi fișierul imagine.'));
      reader.onload = () => {
        const dataUrl = reader.result as string;
        if (typeof document === 'undefined') {
          resolve(dataUrl);
          return;
        }
        const img = new Image();
        img.onerror = () => resolve(dataUrl);
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDimension || height > maxDimension) {
            if (width >= height) {
              height = Math.round((height * maxDimension) / width);
              width = maxDimension;
            } else {
              width = Math.round((width * maxDimension) / height);
              height = maxDimension;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(dataUrl);
            return;
          }
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  private normalizeBarber(barber: Barber, fromBackend = false): Barber {
    const normalizeUrl = (url: string | undefined): string => {
      if (!url) return '/images/gangstyle.jpg';
      if (
        url.startsWith('data:') ||
        url.startsWith('http://') ||
        url.startsWith('https://') ||
        url.startsWith('/')
      ) {
        return url;
      }
      return '/' + url;
    };

    const slugKey = (barber.slug || '').trim().toLowerCase();
    const customList = this.customPortfolios()[slugKey];

    // Prefer authoritative MongoDB portfolio when response comes from backend; sync into local cache
    let rawPortfolio: string[];
    if (fromBackend && Array.isArray(barber.portfolio)) {
      rawPortfolio = barber.portfolio;
      const normalizedBackendPortfolio = rawPortfolio.map((p) => normalizeUrl(p));
      if (JSON.stringify(customList) !== JSON.stringify(normalizedBackendPortfolio)) {
        const syncedPortfolios = { ...this.customPortfolios(), [slugKey]: normalizedBackendPortfolio };
        this.customPortfolios.set(syncedPortfolios);
        this.saveCustomPortfolios(syncedPortfolios);
      }
    } else {
      rawPortfolio = customList !== undefined ? customList : barber.portfolio || [];
    }

    const customPhone = this.customPhones()[slugKey];

    // Prefer authoritative backend MongoDB phone when returned, syncing it into reactive state
    const resolvedPhone = barber.phone?.trim() || customPhone;
    if (barber.phone?.trim() && barber.phone.trim() !== customPhone) {
      const synced = { ...this.customPhones(), [slugKey]: barber.phone.trim() };
      this.customPhones.set(synced);
      this.saveCustomPhones(synced);
    }

    return {
      ...barber,
      phone: resolvedPhone,
      portfolio: rawPortfolio.map((p) => normalizeUrl(p)),
    };
  }

  // In-memory cache populated by getAll()/getBySlug() so navigating to /:slug renders instantly with zero spinner flash
  private readonly barberCache = new Map<string, Barber>();

  getInitialBarbers(): Barber[] {
    return this.fallbackBarbers.map((b) => this.normalizeBarber(b, false));
  }

  // Returns an immediately available barber profile (cached backend record or known fallback) for instant route hydration
  getInstantBySlug(slug: string): Barber | null {
    const key = (slug || '').trim().toLowerCase();
    if (!key) return null;
    const cached = this.barberCache.get(key);
    if (cached) {
      return this.normalizeBarber(cached, false);
    }
    const fallback = this.fallbackBarbers.find((b) => b.slug.toLowerCase() === key);
    return fallback ? this.normalizeBarber(fallback, false) : null;
  }

  getAll(): Observable<Barber[]> {
    return this.http.get<Barber[]>(this.apiUrl).pipe(
      timeout(15000),
      map((barbers) =>
        barbers.map((b) => {
          const normalized = this.normalizeBarber(b, true);
          if (normalized.slug) {
            this.barberCache.set(normalized.slug.toLowerCase(), normalized);
          }
          return normalized;
        })
      ),
      catchError(() => of(this.getInitialBarbers()))
    );
  }

  getBySlug(slug: string): Observable<Barber> {
    return this.http.get<Barber>(`${this.apiUrl}/${slug.toLowerCase()}`).pipe(
      timeout(15000),
      map((barber) => {
        const normalized = this.normalizeBarber(barber, true);
        if (normalized.slug) {
          this.barberCache.set(normalized.slug.toLowerCase(), normalized);
        }
        return normalized;
      }),
      catchError(() => {
        const found = this.fallbackBarbers.find(
          (b) => b.slug.toLowerCase() === slug.toLowerCase()
        );
        return found
          ? of(this.normalizeBarber(found, false))
          : throwError(() => new Error('Frizer negăsit'));
      })
    );
  }
}
