import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { AuthService } from '../../../core/services/auth.service';

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [RouterLink, RouterLinkActive],
  templateUrl: './header.html',
  styleUrl: './header.scss',
  host: {
    // close the mobile menu with the Escape key
    '(document:keydown.escape)': 'closeMenu()',
  },
})
export class HeaderComponent {
  readonly authService = inject(AuthService);
  private readonly router = inject(Router);

  // mobile menu state (only visible below 700px)
  readonly menuOpen = signal(false);

  readonly isBarber = computed(() => {
    return this.authService.isBarber() || this.authService.isAdmin();
  });

  toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }

  // called on every link click, so the menu closes after navigation
  closeMenu(): void {
    this.menuOpen.set(false);
  }

  getAccountLabel(role?: string): string {
    if (role === 'ADMIN' || role === 'ROLE_ADMIN') return 'Admin';
    if (role === 'BARBER' || role === 'ROLE_BARBER') return 'Agenda Mea';
    return 'Contul Meu';
  }

  getShortAccountLabel(role?: string): string {
    if (role === 'ADMIN' || role === 'ROLE_ADMIN') return 'Admin';
    if (role === 'BARBER' || role === 'ROLE_BARBER') return 'Agendă';
    return 'Cont';
  }

  logout(): void {
    this.authService.logout();
    this.closeMenu();
    this.router.navigate(['/']);
  }

  // Closes mobile menu and smoothly scrolls to the very top of the home page
  scrollToTop(event?: Event): void {
    this.closeMenu();
    if (typeof window === 'undefined') return;

    const onHome = this.router.url === '/' || this.router.url.startsWith('/#') || this.router.url.startsWith('/?');
    if (onHome) {
      event?.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      event?.preventDefault();
      this.router.navigate(['/']).then(() => {
        setTimeout(() => window.scrollTo({ top: 0, behavior: 'smooth' }), 40);
      });
    }
  }

  // Closes mobile menu and smoothly scrolls to the exact top of a section with clean spacing below the fixed navbar
  scrollTo(sectionId: string, event?: Event): void {
    this.closeMenu();
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    event?.preventDefault();

    const performScroll = (attemptsLeft = 12): void => {
      const target = document.getElementById(sectionId);
      if (!target) {
        if (attemptsLeft > 0) {
          setTimeout(() => performScroll(attemptsLeft - 1), 40);
        }
        return;
      }

      const navbar = document.querySelector('.navbar') as HTMLElement | null;
      const navbarHeight = navbar ? navbar.getBoundingClientRect().height : 72;
      const breathingOffset = 22;
      const targetTop = Math.max(
        0,
        target.getBoundingClientRect().top + window.scrollY - navbarHeight - breathingOffset
      );

      window.scrollTo({ top: targetTop, behavior: 'smooth' });
    };

    const onHome = this.router.url === '/' || this.router.url.startsWith('/#') || this.router.url.startsWith('/?');
    if (onHome) {
      performScroll(4);
    } else {
      this.router.navigate(['/']).then(() => {
        setTimeout(() => performScroll(12), 40);
      });
    }
  }
}
