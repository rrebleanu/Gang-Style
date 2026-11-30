import { Component, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LEGAL_COMPANY_INFO } from '../../../core/config/legal-company.config';

@Component({
  selector: 'app-privacy',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './privacy.html',
  styleUrl: '../legal-page.scss',
})
export class PrivacyComponent implements OnInit {
  readonly company = LEGAL_COMPANY_INFO;

  ngOnInit(): void {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }
}
