import { Component, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LEGAL_COMPANY_INFO } from '../../../core/config/legal-company.config';

@Component({
  selector: 'app-terms',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './terms.html',
  styleUrl: '../legal-page.scss',
})
export class TermsComponent implements OnInit {
  readonly company = LEGAL_COMPANY_INFO;

  ngOnInit(): void {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }
}
