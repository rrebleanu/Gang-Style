import { Component, ElementRef, inject, signal, ViewChild } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService, UserRole } from '../../core/services/auth.service';
import { ErrorHandlerService } from '../../core/services/error-handler.service';

// Login and registration component connected to the JWT authentication service.
@Component({
  selector: 'app-auth',
  imports: [ReactiveFormsModule],
  templateUrl: './auth.html',
  styleUrl: './auth.scss',
})
export class Auth {
  private readonly fb = inject(FormBuilder);
  private readonly router = inject(Router);
  readonly authService = inject(AuthService);
  private readonly errorHandler = inject(ErrorHandlerService);

  @ViewChild('registerEmailInput') registerEmailInput?: ElementRef<HTMLInputElement>;
  @ViewChild('registerSection') registerSection?: ElementRef<HTMLElement>;

  readonly showRegister = signal(false);
  readonly showLoginPassword = signal(false);
  readonly showRegisterPassword = signal(false);

  readonly loginSubmitted = signal(false);
  readonly registerSubmitted = signal(false);
  readonly resetSubmitted = signal(false);
  readonly isSubmitting = signal(false);

  readonly forgotPasswordOpen = signal(false);
  readonly resetSuccessEmail = signal<string | null>(null);
  readonly authSuccessMessage = signal<string | null>(null);
  readonly authErrorMessage = signal<string | null>(null);

  readonly loginForm = this.fb.nonNullable.group({
    identifier: ['', [Validators.required, Validators.minLength(3)]],
    password: ['', [Validators.required, Validators.minLength(6)]],
    rememberMe: [true],
  });

  readonly registerForm = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(6)]],
  });

  readonly resetForm = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
  });

  toggleLoginPassword(): void {
    this.showLoginPassword.update((v) => !v);
  }

  toggleRegisterPassword(): void {
    this.showRegisterPassword.update((v) => !v);
  }

  // Switches cleanly to Registration view and resets stale validation states.
  openRegisterSection(): void {
    this.showRegister.set(true);
    this.registerSubmitted.set(false);
    this.registerForm.markAsUntouched();
    this.authErrorMessage.set(null);
    this.authSuccessMessage.set(null);
    this.forgotPasswordOpen.set(false);
  }

  // Switches cleanly back to Login view and resets stale validation states.
  openLoginSection(): void {
    this.showRegister.set(false);
    this.loginSubmitted.set(false);
    this.loginForm.markAsUntouched();
    this.authErrorMessage.set(null);
    this.authSuccessMessage.set(null);
  }

  // Submits login credentials and stores the received JWT token.
  onLoginSubmit(): void {
    this.loginSubmitted.set(true);
    this.authErrorMessage.set(null);

    if (this.loginForm.invalid) {
      this.loginForm.markAllAsTouched();
      return;
    }

    this.isSubmitting.set(true);
    const { identifier, password } = this.loginForm.getRawValue();

    this.authService.loginApi(identifier, password).subscribe({
      next: (user) => {
        this.isSubmitting.set(false);
        if (user.requiresTwoFactor || user.role === 'ROLE_PRE_AUTH' || user.role === 'PRE_AUTH') {
          this.router.navigate(['/verify-2fa']);
          return;
        }
        const cleanName = this.authService.sanitizeDisplayName(user.displayName);
        this.authSuccessMessage.set(`Autentificare reușită! Bine ai revenit, ${cleanName}.`);
        this.redirectAfterAuth(user.role);
      },
      error: (err) => {
        this.isSubmitting.set(false);
        const appError = this.errorHandler.handleAuthError(err);
        this.authErrorMessage.set(appError.message);
      },
    });
  }

  // Registers a new client account and logs the user in automatically.
  onRegisterSubmit(): void {
    this.registerSubmitted.set(true);
    this.authErrorMessage.set(null);

    if (this.registerForm.invalid) {
      this.registerForm.markAllAsTouched();
      return;
    }

    this.isSubmitting.set(true);
    const { email, password } = this.registerForm.getRawValue();

    this.authService.registerApi({ email, password }).subscribe({
      next: (user) => {
        this.isSubmitting.set(false);
        this.authSuccessMessage.set(
          `Cont creat cu succes! Ești conectat automat ca ${user.email}.`
        );
        this.redirectAfterAuth(user.role);
      },
      error: (err) => {
        this.isSubmitting.set(false);
        const appError = this.errorHandler.handleAuthError(err);
        this.authErrorMessage.set(appError.message);
      },
    });
  }

  toggleForgotPassword(): void {
    this.forgotPasswordOpen.update((v) => !v);
    this.resetSuccessEmail.set(null);
    this.resetSubmitted.set(false);
  }

  onResetSubmit(): void {
    this.resetSubmitted.set(true);
    if (this.resetForm.invalid) {
      this.resetForm.markAllAsTouched();
      return;
    }

    this.resetSuccessEmail.set(this.resetForm.controls.email.value.trim());
    this.resetForm.reset();
    this.resetSubmitted.set(false);
  }

  hasLoginError(controlName: 'identifier' | 'password'): boolean {
    const control = this.loginForm.controls[controlName];
    return control.invalid && (control.touched || this.loginSubmitted());
  }

  hasRegisterError(controlName: 'email' | 'password'): boolean {
    const control = this.registerForm.controls[controlName];
    return control.invalid && (control.touched || this.registerSubmitted());
  }

  hasResetError(): boolean {
    const control = this.resetForm.controls.email;
    return control.invalid && (control.touched || this.resetSubmitted());
  }

  private redirectAfterAuth(role: UserRole): void {
    setTimeout(() => {
      const isBarber = role === 'BARBER' || role === 'ROLE_BARBER';
      const isAdmin = role === 'ADMIN' || role === 'ROLE_ADMIN';
      const target = isBarber ? '/dashboard' : isAdmin ? '/admin' : '/';
      this.router.navigate([target]);
    }, 500);
  }
}
