// Footer component
import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-footer',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './footer.component.html',
  styleUrls: ['./footer.component.css']
})
export class FooterComponent {
  // current year
  currentYear: number = new Date().getFullYear();

  scrollTo(sectionId: string): void {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    setTimeout(() => {
      const target = document.getElementById(sectionId);
      if (!target) return;
      const navbar = document.querySelector('.navbar') as HTMLElement | null;
      const navbarHeight = navbar ? navbar.getBoundingClientRect().height : 72;
      const targetTop = Math.max(
        0,
        target.getBoundingClientRect().top + window.scrollY - navbarHeight - 22
      );
      window.scrollTo({ top: targetTop, behavior: 'smooth' });
    }, 60);
  }
}
