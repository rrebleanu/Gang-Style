import { Component, computed, ElementRef, inject, input, signal, ViewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../../core/services/auth.service';
import { BarberService } from '../../../core/services/barber.service';
import { Barber } from '../../models/barber.model';

// Barber card with hover animation, portfolio lightbox, and self-service gallery manager for logged-in barbers.
@Component({
  selector: 'app-barber-card',
  imports: [RouterLink],
  templateUrl: './barber-card.html',
  styleUrl: './barber-card.scss',
  host: {
    '(document:keydown.escape)': 'onEscapeKey()',
    '(document:keydown.arrowleft)': 'onArrowKey(-1)',
    '(document:keydown.arrowright)': 'onArrowKey(1)',
    '(window:popstate)': 'onPopState()',
  },
})
export class BarberCard {
  private readonly authService = inject(AuthService);
  private readonly barberService = inject(BarberService);

  readonly barber = input.required<Barber>();
  readonly isLastVisit = input(false);
  readonly showBooking = input(true);

  readonly barberPhone = computed<string>(() => this.barber().phone || '0770 426 308');

  // True when the logged-in user is a staff member (barber or admin)
  readonly isStaffUser = computed<boolean>(() => {
    const user = this.authService.currentUser();
    return this.authService.isBarber(user) || this.authService.isAdmin(user);
  });

  // Live drag-to-reorder working state (persists once on drop so backend isn't spammed while dragging)
  readonly dragPreviewPhotos = signal<string[] | null>(null);
  readonly draggingThumbIndex = signal<number | null>(null);
  readonly draggingCardThumbIndex = signal<number | null>(null);
  readonly dragOffsetX = signal<number>(0);

  // Reactive portfolio list (reflects live drag reorder, uploads, replacements & deletions)
  readonly portfolioPhotos = computed<string[]>(() => {
    const preview = this.dragPreviewPhotos();
    if (preview !== null) {
      return preview;
    }
    const slug = (this.barber().slug || '').trim().toLowerCase();
    const custom = this.barberService.customPortfolios()[slug];
    if (custom !== undefined) {
      return custom;
    }
    return this.barber().portfolio || [];
  });

  // True when the logged-in user is this card's barber (or an admin)
  readonly canEditGallery = computed<boolean>(() => {
    const user = this.authService.currentUser();
    if (!user || !this.authService.isLoggedIn()) {
      return false;
    }
    if (this.authService.isAdmin(user)) {
      return true;
    }
    if (this.authService.isBarber(user)) {
      const userSlug = this.authService.getCurrentBarberSlug(user);
      const cardSlug = (this.barber().slug || '').trim().toLowerCase();
      return (
        !!userSlug &&
        !!cardSlug &&
        (userSlug === cardSlug || userSlug.startsWith(cardSlug) || cardSlug.startsWith(userSlug))
      );
    }
    return false;
  });

  // null = modal closed; number = active photo index (0 even if empty when in edit mode)
  readonly activePhotoIndex = signal<number | null>(null);
  readonly isEditingGallery = signal<boolean>(false);
  readonly isUploading = signal<boolean>(false);
  readonly galleryFeedback = signal<string | null>(null);
  readonly isActionSheetOpen = signal<boolean>(false);

  // Interactive Telegram-style 3:4 crop box editor state
  readonly isCropping = signal<boolean>(false);
  readonly isDraggingCrop = signal<boolean>(false);
  readonly cropBoxStyle = signal<Record<string, string>>({});

  private cropNatW = 0;
  private cropNatH = 0;
  private cropImgX = 0;
  private cropImgY = 0;
  private cropImgW = 0;
  private cropImgH = 0;
  private cropFitScale = 1;
  private cropBoxX = 0;
  private cropBoxY = 0;
  private cropBoxW = 0;
  private cropBoxH = 0;
  private cropDragMode: 'move' | 'nw' | 'ne' | 'sw' | 'se' | null = null;
  private cropPointerStartX = 0;
  private cropPointerStartY = 0;
  private cropStartBoxX = 0;
  private cropStartBoxY = 0;
  private cropStartBoxW = 0;
  private cropStartBoxH = 0;
  private cropLoadedImg: HTMLImageElement | null = null;
  private readonly cropAspectRatio = 3 / 4;

  readonly nextCardSlot = signal<number>(0);
  private feedbackTimer: ReturnType<typeof setTimeout> | null = null;

  // Instant touch/mouse drag-to-reorder state for gallery & card thumbnails
  private thumbHoldTimer: ReturnType<typeof setTimeout> | null = null;
  private thumbDragStartX = 0;
  private thumbDragStartY = 0;
  private thumbSlotCenterX = 0;
  private thumbSlotRects: { left: number; right: number; width: number; centerX: number }[] = [];
  private thumbDragIsCard = false;
  private thumbDragDidReorder = false;
  private suppressNextThumbClick = false;
  private boundMouseMove: ((e: MouseEvent) => void) | null = null;
  private boundMouseUp: (() => void) | null = null;

  @ViewChild('thumbsTrack') thumbsTrack?: ElementRef<HTMLDivElement>;
  @ViewChild('cardPortfolioRef') cardPortfolioRef?: ElementRef<HTMLDivElement>;
  @ViewChild('cropStageRef') cropStageRef?: ElementRef<HTMLDivElement>;

  openGallery(index = 0, event?: Event): void {
    event?.stopPropagation();
    const wasClosed = this.activePhotoIndex() === null;
    const total = this.portfolioPhotos().length;
    if (total > 0) {
      this.activePhotoIndex.set(Math.min(Math.max(0, index), total - 1));
      this.isEditingGallery.set(this.canEditGallery());
    } else if (this.canEditGallery()) {
      this.activePhotoIndex.set(0);
      this.isEditingGallery.set(true);
    }
    if (wasClosed) {
      this.nextCardSlot.set(0);
    }
    if (wasClosed && this.activePhotoIndex() !== null && typeof window !== 'undefined') {
      window.history.pushState({ gangGallery: this.barber().slug }, '');
    }
    this.scrollActiveThumbIntoView();
  }

  toggleEditGallery(event?: Event): void {
    event?.stopPropagation();
    this.isEditingGallery.update((v) => !v);
  }

  closeGallery(): void {
    this.cleanupThumbDrag();
    this.cancelCropMode();
    this.closeActionSheet();
    this.activePhotoIndex.set(null);
    this.galleryFeedback.set(null);
    this.isEditingGallery.set(false);
  }

  onEscapeKey(): void {
    if (this.isCropping()) {
      this.cancelCropMode();
      return;
    }
    this.closeGallery();
  }

  // Intercepts phone / browser Back button so user exits the gallery without leaving the site
  onPopState(): void {
    if (this.activePhotoIndex() !== null) {
      this.cleanupThumbDrag();
      this.cancelCropMode();
      this.activePhotoIndex.set(null);
      this.galleryFeedback.set(null);
      this.isEditingGallery.set(false);
    }
  }

  stepPhoto(delta: number): void {
    if (this.isCropping()) return;
    const current = this.activePhotoIndex();
    const total = this.portfolioPhotos().length;
    if (current === null || total === 0) {
      return;
    }
    this.activePhotoIndex.set((current + delta + total) % total);
    this.scrollActiveThumbIntoView();
  }

  onCardThumbClick(index: number, event: Event): void {
    if (this.suppressNextThumbClick) {
      event.stopPropagation();
      event.preventDefault();
      this.suppressNextThumbClick = false;
      return;
    }
    this.openGallery(index, event);
  }

  onThumbClick(index: number): void {
    if (this.isCropping()) return;
    if (this.suppressNextThumbClick) {
      this.suppressNextThumbClick = false;
      return;
    }
    this.activePhotoIndex.set(index);
    this.scrollActiveThumbIntoView();
  }

  // Native Touch + Mouse instant drag-to-switch for both Lightbox thumbnails and Barber Card thumbnails
  private thumbPendingIndex: number | null = null;

  onThumbTouchStart(index: number, event: TouchEvent, isCardThumb = false): void {
    if (
      !this.canEditGallery() ||
      (!isCardThumb && !this.isEditingGallery()) ||
      this.isCropping() ||
      this.isUploading() ||
      this.portfolioPhotos().length <= 1 ||
      event.touches.length !== 1
    ) {
      return;
    }

    event.stopPropagation();
    this.cleanupThumbDrag();

    const touch = event.touches[0];
    this.thumbPendingIndex = index;
    this.thumbDragIsCard = isCardThumb;
    this.thumbDragStartX = touch.clientX;
    this.thumbDragStartY = touch.clientY;
    this.thumbDragDidReorder = false;

    if (!isCardThumb) {
      // Inside Lightbox thumbnail strip: activate drag mode ultra-fast (65ms hold or 3px slide)
      this.thumbHoldTimer = setTimeout(() => {
        this.activateThumbDrag(index, touch.clientX);
      }, 65);
    }
  }

  onThumbTouchMove(event: TouchEvent): void {
    if (this.thumbPendingIndex === null && this.ActiveDragIndex() === null) {
      return;
    }
    if (event.touches.length !== 1) return;

    const touch = event.touches[0];
    const dx = touch.clientX - this.thumbDragStartX;
    const dy = touch.clientY - this.thumbDragStartY;

    if (this.ActiveDragIndex() === null) {
      if (this.thumbDragIsCard) {
        // On card: if user scrolls vertically down the page, cancel drag so page scrolls normally
        if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 7) {
          this.cleanupThumbDrag();
          return;
        }
        if (Math.abs(dx) > 5 && this.thumbPendingIndex !== null) {
          this.activateThumbDrag(this.thumbPendingIndex, touch.clientX);
        } else {
          return;
        }
      } else {
        // In Lightbox strip: start dragging the instant finger moves > 3px
        if (Math.hypot(dx, dy) > 3 && this.thumbPendingIndex !== null) {
          this.activateThumbDrag(this.thumbPendingIndex, touch.clientX);
        } else {
          return;
        }
      }
    }

    if (event.cancelable) {
      event.preventDefault();
    }
    event.stopPropagation();
    this.updateThumbDragPosition(touch.clientX);
  }

  onThumbTouchEnd(event: TouchEvent): void {
    if (this.thumbPendingIndex === null && this.ActiveDragIndex() === null) {
      return;
    }
    event.stopPropagation();
    this.finishThumbDrag();
  }

  onThumbMouseDown(index: number, event: MouseEvent, isCardThumb = false): void {
    if (
      event.button !== 0 ||
      !this.canEditGallery() ||
      (!isCardThumb && !this.isEditingGallery()) ||
      this.isCropping() ||
      this.isUploading() ||
      this.portfolioPhotos().length <= 1
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.cleanupThumbDrag();

    this.thumbPendingIndex = index;
    this.thumbDragIsCard = isCardThumb;
    this.thumbDragStartX = event.clientX;
    this.thumbDragStartY = event.clientY;
    this.thumbDragDidReorder = false;

    this.boundMouseMove = (moveEvent: MouseEvent) => {
      const dist = Math.hypot(moveEvent.clientX - this.thumbDragStartX, moveEvent.clientY - this.thumbDragStartY);
      if (this.ActiveDragIndex() === null) {
        if (dist > 4 && this.thumbPendingIndex !== null) {
          this.activateThumbDrag(this.thumbPendingIndex, moveEvent.clientX);
        } else {
          return;
        }
      }
      moveEvent.preventDefault();
      this.updateThumbDragPosition(moveEvent.clientX);
    };

    this.boundMouseUp = () => {
      this.finishThumbDrag();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('mousemove', this.boundMouseMove);
      window.addEventListener('mouseup', this.boundMouseUp);
    }
  }

  private ActiveDragIndex(): number | null {
    return this.thumbDragIsCard ? this.draggingCardThumbIndex() : this.draggingThumbIndex();
  }

  private setActiveDragIndex(idx: number | null): void {
    if (this.thumbDragIsCard) {
      this.draggingCardThumbIndex.set(idx);
    } else {
      this.draggingThumbIndex.set(idx);
    }
  }

  private captureSlotRects(): void {
    const container = this.thumbDragIsCard
      ? this.cardPortfolioRef?.nativeElement
      : this.thumbsTrack?.nativeElement;
    if (!container) {
      this.thumbSlotRects = [];
      return;
    }
    const selector = this.thumbDragIsCard ? '.card__thumb' : '.lightbox__thumb';
    const els = Array.from(container.querySelectorAll<HTMLElement>(selector));
    this.thumbSlotRects = els.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        left: r.left,
        right: r.right,
        width: r.width,
        centerX: r.left + r.width / 2,
      };
    });
  }

  private activateThumbDrag(index: number, currentClientX: number): void {
    if (this.ActiveDragIndex() !== null) return;
    if (this.thumbHoldTimer) {
      clearTimeout(this.thumbHoldTimer);
      this.thumbHoldTimer = null;
    }

    // Measure untransformed slot rectangles BEFORE applying drag transform
    this.captureSlotRects();
    const slot = this.thumbSlotRects[index];
    this.thumbSlotCenterX = slot ? slot.centerX : currentClientX;

    this.dragPreviewPhotos.set([...this.portfolioPhotos()]);
    this.setActiveDragIndex(index);
    if (!this.thumbDragIsCard) {
      this.activePhotoIndex.set(index);
    }
    this.dragOffsetX.set(currentClientX - this.thumbSlotCenterX);
    this.suppressNextThumbClick = true;

    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(14);
    }
  }

  private updateThumbDragPosition(clientX: number): void {
    const dragIdx = this.ActiveDragIndex();
    if (dragIdx === null) return;

    // Gentle edge auto-scroll inside Lightbox thumbnail strip when > 5 photos
    if (!this.thumbDragIsCard) {
      const track = this.thumbsTrack?.nativeElement;
      if (track) {
        const trackRect = track.getBoundingClientRect();
        if (clientX < trackRect.left + 30) {
          track.scrollLeft -= 10;
        } else if (clientX > trackRect.right - 30) {
          track.scrollLeft += 10;
        }
      }
    }

    if (this.thumbSlotRects.length === 0) return;

    let targetIdx = dragIdx;
    for (let i = 0; i < this.thumbSlotRects.length; i++) {
      const slot = this.thumbSlotRects[i];
      if (i < dragIdx && clientX < slot.right - slot.width * 0.25) {
        targetIdx = i;
        break;
      }
      if (i > dragIdx && clientX > slot.left + slot.width * 0.25) {
        targetIdx = i;
      }
    }

    if (targetIdx !== dragIdx) {
      const currentList = this.dragPreviewPhotos();
      if (
        currentList &&
        dragIdx >= 0 &&
        dragIdx < currentList.length &&
        targetIdx >= 0 &&
        targetIdx < currentList.length
      ) {
        const nextList = [...currentList];
        const [moved] = nextList.splice(dragIdx, 1);
        nextList.splice(targetIdx, 0, moved);
        this.dragPreviewPhotos.set(nextList);
        this.setActiveDragIndex(targetIdx);
        if (!this.thumbDragIsCard) {
          this.activePhotoIndex.set(targetIdx);
        }
        const newSlot = this.thumbSlotRects[targetIdx];
        if (newSlot) {
          this.thumbSlotCenterX = newSlot.centerX;
        }
        this.thumbDragDidReorder = true;
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(10);
        }
      }
    }

    this.dragOffsetX.set(clientX - this.thumbSlotCenterX);
  }

  private finishThumbDrag(): void {
    const finalList = this.dragPreviewPhotos();
    const didReorder = this.thumbDragDidReorder;
    const wasDragging = this.ActiveDragIndex() !== null;
    const pendingIdx = this.thumbPendingIndex;
    const wasCard = this.thumbDragIsCard;

    this.cleanupThumbDrag();

    if (wasDragging && didReorder && finalList) {
      this.barberService.updatePortfolio(this.barber().slug, finalList);
      this.showGalleryFeedback('✓ Ordinea pozelor a fost salvată');
    } else if (!wasDragging && !wasCard && pendingIdx !== null) {
      // Quick tap inside Lightbox -> select that thumbnail
      this.activePhotoIndex.set(pendingIdx);
      this.scrollActiveThumbIntoView();
    }

    if (wasDragging) {
      setTimeout(() => {
        this.suppressNextThumbClick = false;
      }, 140);
    } else {
      this.suppressNextThumbClick = false;
    }
  }

  private cleanupThumbDrag(): void {
    if (this.thumbHoldTimer) {
      clearTimeout(this.thumbHoldTimer);
      this.thumbHoldTimer = null;
    }
    if (typeof window !== 'undefined') {
      if (this.boundMouseMove) {
        window.removeEventListener('mousemove', this.boundMouseMove);
        this.boundMouseMove = null;
      }
      if (this.boundMouseUp) {
        window.removeEventListener('mouseup', this.boundMouseUp);
        this.boundMouseUp = null;
      }
    }
    this.thumbPendingIndex = null;
    this.draggingThumbIndex.set(null);
    this.draggingCardThumbIndex.set(null);
    this.dragPreviewPhotos.set(null);
    this.dragOffsetX.set(0);
    this.thumbSlotRects = [];
    this.thumbDragDidReorder = false;
  }

  scrollThumbsTrack(direction: number): void {
    const track = this.thumbsTrack?.nativeElement;
    if (!track) return;
    track.scrollBy({ left: direction * 240, behavior: 'smooth' });
  }

  scrollActiveThumbIntoView(): void {
    if (typeof window === 'undefined') return;
    setTimeout(() => {
      const track = this.thumbsTrack?.nativeElement;
      if (!track) return;
      const activeThumb = track.querySelector<HTMLElement>('.lightbox__thumb--active');
      activeThumb?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }, 60);
  }

  onArrowKey(delta: number): void {
    if (this.activePhotoIndex() !== null) {
      this.stepPhoto(delta);
    }
  }

  openActionSheet(event?: Event): void {
    event?.stopPropagation();
    this.isActionSheetOpen.set(true);
  }

  closeActionSheet(): void {
    this.isActionSheetOpen.set(false);
  }

  // Sequentially assigns ANY active photo (#1, #2, #3, #4+) to the 3 card showcase slots:
  // 1st Star tap -> Slot #1, 2nd Star tap -> Slot #2, 3rd Star tap -> Slot #3, then cycles back to #1
  setAsMainImage(): void {
    const currentIndex = this.activePhotoIndex();
    const list = [...this.portfolioPhotos()];
    if (currentIndex === null || currentIndex < 0 || currentIndex >= list.length || list.length <= 1) {
      return;
    }

    const maxSlots = Math.min(3, list.length);
    let targetSlot = this.nextCardSlot();
    if (targetSlot < 0 || targetSlot >= maxSlots) {
      targetSlot = 0;
    }

    // Move current photo into targetSlot (0 = #1, 1 = #2, 2 = #3)
    const [selected] = list.splice(currentIndex, 1);
    const safeSlot = Math.min(targetSlot, list.length);
    list.splice(safeSlot, 0, selected);

    this.barberService.updatePortfolio(this.barber().slug, list);
    this.activePhotoIndex.set(safeSlot);
    this.nextCardSlot.set((safeSlot + 1) % maxSlots);
    this.scrollActiveThumbIntoView();

    const slotMessages = [
      'Afișată prima pe card',
      'Afișată a doua pe card',
      'Afișată a treia pe card',
    ];
    this.showGalleryFeedback(`✓ ${slotMessages[safeSlot]}`);
  }

  // Sets the current photo into an explicit slot
  setPhotoCardSlot(targetSlot: number): void {
    const currentIndex = this.activePhotoIndex();
    const list = [...this.portfolioPhotos()];
    if (currentIndex === null || currentIndex < 0 || currentIndex >= list.length) {
      return;
    }
    if (targetSlot < 0 || targetSlot > 2) {
      return;
    }
    if (currentIndex === targetSlot) {
      return;
    }

    const [selected] = list.splice(currentIndex, 1);
    const safeSlot = Math.min(targetSlot, list.length);
    list.splice(safeSlot, 0, selected);

    this.barberService.updatePortfolio(this.barber().slug, list);
    this.activePhotoIndex.set(safeSlot);
    this.nextCardSlot.set((safeSlot + 1) % 3);
    this.scrollActiveThumbIntoView();

    const slotMessages = [
      'Afișată prima pe card',
      'Afișată a doua pe card',
      'Afișată a treia pe card',
    ];
    this.showGalleryFeedback(`✓ ${slotMessages[safeSlot]}`);
  }

  // Opens the interactive Telegram-style 3:4 crop frame over the full photo
  startCropMode(): void {
    const currentIndex = this.activePhotoIndex();
    const list = this.portfolioPhotos();
    if (currentIndex === null || currentIndex < 0 || currentIndex >= list.length) {
      return;
    }
    this.isCropping.set(true);
    this.loadImageIntoCropper(list[currentIndex]);
  }

  private loadImageIntoCropper(src: string): void {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      this.cropLoadedImg = img;
      this.cropNatW = img.naturalWidth || img.width;
      this.cropNatH = img.naturalHeight || img.height;
      setTimeout(() => {
        this.initCropBox();
      }, 25);
    };
    img.src = src;
  }

  cancelCropMode(): void {
    this.isCropping.set(false);
    this.isDraggingCrop.set(false);
    this.cropDragMode = null;
    this.cropBoxStyle.set({});
    this.cropLoadedImg = null;
  }

  resetCropPosition(): void {
    this.initCropBox();
  }

  // Rotates the active photo 90 degrees directly while staying inside the crop studio
  async rotateInsideCropper(): Promise<void> {
    const currentIndex = this.activePhotoIndex();
    const list = [...this.portfolioPhotos()];
    if (currentIndex === null || currentIndex < 0 || currentIndex >= list.length) {
      return;
    }
    this.isUploading.set(true);
    try {
      const rotated = await this.rotateImage90(list[currentIndex]);
      list[currentIndex] = rotated;
      this.barberService.updatePortfolio(this.barber().slug, list);
      this.loadImageIntoCropper(rotated);
    } catch {
      this.showGalleryFeedback('Eroare la rotirea pozei.');
    } finally {
      this.isUploading.set(false);
    }
  }

  onCropBoxPointerDown(event: PointerEvent, mode: 'move' | 'nw' | 'ne' | 'sw' | 'se'): void {
    if (!this.isCropping()) return;
    event.preventDefault();
    event.stopPropagation();
    this.cropDragMode = mode;
    this.isDraggingCrop.set(true);
    this.cropPointerStartX = event.clientX;
    this.cropPointerStartY = event.clientY;
    this.cropStartBoxX = this.cropBoxX;
    this.cropStartBoxY = this.cropBoxY;
    this.cropStartBoxW = this.cropBoxW;
    this.cropStartBoxH = this.cropBoxH;
    (event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId);
  }

  onCropStagePointerMove(event: PointerEvent): void {
    if (!this.isDraggingCrop() || !this.cropDragMode) return;
    event.preventDefault();
    const dx = event.clientX - this.cropPointerStartX;
    const dy = event.clientY - this.cropPointerStartY;
    const minW = Math.min(84, this.cropImgW);
    const ratio = this.cropAspectRatio;
    const maxRight = this.cropImgX + this.cropImgW;
    const maxBottom = this.cropImgY + this.cropImgH;

    if (this.cropDragMode === 'move') {
      this.cropBoxX = Math.min(maxRight - this.cropBoxW, Math.max(this.cropImgX, this.cropStartBoxX + dx));
      this.cropBoxY = Math.min(maxBottom - this.cropBoxH, Math.max(this.cropImgY, this.cropStartBoxY + dy));
      this.syncCropBoxStyle();
      return;
    }

    // Corner resize: keep opposite corner anchored while preserving exact 3:4 aspect ratio
    if (this.cropDragMode === 'se') {
      const anchorX = this.cropStartBoxX;
      const anchorY = this.cropStartBoxY;
      const maxW = Math.min(maxRight - anchorX, (maxBottom - anchorY) * ratio);
      const deltaW = Math.abs(dx) >= Math.abs(dy) ? dx : dy * ratio;
      const newW = Math.min(maxW, Math.max(minW, this.cropStartBoxW + deltaW));
      this.cropBoxW = newW;
      this.cropBoxH = newW / ratio;
      this.cropBoxX = anchorX;
      this.cropBoxY = anchorY;
    } else if (this.cropDragMode === 'sw') {
      const anchorRight = this.cropStartBoxX + this.cropStartBoxW;
      const anchorY = this.cropStartBoxY;
      const maxW = Math.min(anchorRight - this.cropImgX, (maxBottom - anchorY) * ratio);
      const deltaW = Math.abs(dx) >= Math.abs(dy) ? -dx : dy * ratio;
      const newW = Math.min(maxW, Math.max(minW, this.cropStartBoxW + deltaW));
      this.cropBoxW = newW;
      this.cropBoxH = newW / ratio;
      this.cropBoxX = anchorRight - newW;
      this.cropBoxY = anchorY;
    } else if (this.cropDragMode === 'ne') {
      const anchorX = this.cropStartBoxX;
      const anchorBottom = this.cropStartBoxY + this.cropStartBoxH;
      const maxW = Math.min(maxRight - anchorX, (anchorBottom - this.cropImgY) * ratio);
      const deltaW = Math.abs(dx) >= Math.abs(dy) ? dx : -dy * ratio;
      const newW = Math.min(maxW, Math.max(minW, this.cropStartBoxW + deltaW));
      this.cropBoxW = newW;
      this.cropBoxH = newW / ratio;
      this.cropBoxX = anchorX;
      this.cropBoxY = anchorBottom - this.cropBoxH;
    } else if (this.cropDragMode === 'nw') {
      const anchorRight = this.cropStartBoxX + this.cropStartBoxW;
      const anchorBottom = this.cropStartBoxY + this.cropStartBoxH;
      const maxW = Math.min(anchorRight - this.cropImgX, (anchorBottom - this.cropImgY) * ratio);
      const deltaW = Math.abs(dx) >= Math.abs(dy) ? -dx : -dy * ratio;
      const newW = Math.min(maxW, Math.max(minW, this.cropStartBoxW + deltaW));
      this.cropBoxW = newW;
      this.cropBoxH = newW / ratio;
      this.cropBoxX = anchorRight - newW;
      this.cropBoxY = anchorBottom - this.cropBoxH;
    }

    this.syncCropBoxStyle();
  }

  onCropStagePointerUp(event: PointerEvent): void {
    if (!this.isDraggingCrop()) return;
    this.isDraggingCrop.set(false);
    this.cropDragMode = null;
    (event.target as HTMLElement)?.releasePointerCapture?.(event.pointerId);
  }

  // Renders the exact bright 3:4 crop frame onto a 1200x1600 HD canvas and saves to MongoDB
  async saveCroppedPhoto(): Promise<void> {
    const currentIndex = this.activePhotoIndex();
    const list = [...this.portfolioPhotos()];
    if (
      currentIndex === null ||
      currentIndex < 0 ||
      currentIndex >= list.length ||
      !this.cropLoadedImg ||
      !this.cropFitScale
    ) {
      this.cancelCropMode();
      return;
    }

    this.isUploading.set(true);
    try {
      const srcX = Math.max(0, (this.cropBoxX - this.cropImgX) / this.cropFitScale);
      const srcY = Math.max(0, (this.cropBoxY - this.cropImgY) / this.cropFitScale);
      const srcW = Math.min(this.cropNatW - srcX, this.cropBoxW / this.cropFitScale);
      const srcH = Math.min(this.cropNatH - srcY, this.cropBoxH / this.cropFitScale);

      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 1600;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        this.cancelCropMode();
        return;
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.cropLoadedImg, srcX, srcY, srcW, srcH, 0, 0, 1200, 1600);

      list[currentIndex] = canvas.toDataURL('image/jpeg', 0.9);
      this.barberService.updatePortfolio(this.barber().slug, list);
      this.cancelCropMode();
      this.showGalleryFeedback('✓ Încadrarea a fost salvată');
    } catch {
      this.showGalleryFeedback('Eroare la salvarea încadrării.');
    } finally {
      this.isUploading.set(false);
    }
  }

  // Computes the rendered contain-image bounds inside the stage and centers the initial 3:4 box
  private initCropBox(): void {
    const el = this.cropStageRef?.nativeElement;
    if (!el || !this.cropNatW || !this.cropNatH) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    this.cropFitScale = Math.min(rect.width / this.cropNatW, rect.height / this.cropNatH);
    this.cropImgW = this.cropNatW * this.cropFitScale;
    this.cropImgH = this.cropNatH * this.cropFitScale;
    this.cropImgX = (rect.width - this.cropImgW) / 2;
    this.cropImgY = (rect.height - this.cropImgH) / 2;

    const ratio = this.cropAspectRatio;
    if (this.cropImgW / this.cropImgH > ratio) {
      this.cropBoxH = this.cropImgH;
      this.cropBoxW = this.cropBoxH * ratio;
    } else {
      this.cropBoxW = this.cropImgW;
      this.cropBoxH = this.cropBoxW / ratio;
    }
    this.cropBoxX = this.cropImgX + (this.cropImgW - this.cropBoxW) / 2;
    this.cropBoxY = this.cropImgY + (this.cropImgH - this.cropBoxH) * 0.42;
    this.syncCropBoxStyle();
  }

  private syncCropBoxStyle(): void {
    this.cropBoxStyle.set({
      left: `${this.cropBoxX}px`,
      top: `${this.cropBoxY}px`,
      width: `${this.cropBoxW}px`,
      height: `${this.cropBoxH}px`,
    });
  }

  // Rotates the active photo 90 degrees clockwise
  async rotateActivePhoto(): Promise<void> {
    const currentIndex = this.activePhotoIndex();
    const list = [...this.portfolioPhotos()];
    if (currentIndex === null || currentIndex < 0 || currentIndex >= list.length) {
      return;
    }

    this.isUploading.set(true);
    try {
      const rotated = await this.rotateImage90(list[currentIndex]);
      list[currentIndex] = rotated;
      this.barberService.updatePortfolio(this.barber().slug, list);
      this.showGalleryFeedback('✓ Poza a fost rotită');
    } catch {
      this.showGalleryFeedback('Eroare la rotirea pozei.');
    } finally {
      this.isUploading.set(false);
    }
  }

  private rotateImage90(src: string): Promise<string> {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.height;
        canvas.height = img.width;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(src);
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate((90 * Math.PI) / 180);
        ctx.drawImage(img, -img.width / 2, -img.height / 2);
        resolve(canvas.toDataURL('image/jpeg', 0.92));
      };
      img.onerror = () => resolve(src);
      img.src = src;
    });
  }

  // Handles adding 1 or multiple new photos from phone gallery/camera
  async onAddPhotosSelected(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    const files = inputEl.files;
    if (!files || files.length === 0) return;

    const currentList = [...this.portfolioPhotos()];
    this.isUploading.set(true);
    try {
      const compressedUrls: string[] = [];
      for (const file of Array.from(files)) {
        if (!file.type.startsWith('image/')) continue;
        const dataUrl = await this.barberService.compressImageFile(file);
        compressedUrls.push(dataUrl);
      }

      if (compressedUrls.length > 0) {
        const updated = [...currentList, ...compressedUrls];
        this.barberService.updatePortfolio(this.barber().slug, updated);
        const firstNewIndex = currentList.length;
        this.activePhotoIndex.set(firstNewIndex);
        this.showGalleryFeedback(
          compressedUrls.length === 1
            ? '✓ Poza a fost adăugată'
            : `✓ ${compressedUrls.length} poze adăugate în galerie`
        );
      }
    } catch {
      this.showGalleryFeedback('Eroare la încărcarea imaginii. Încearcă o altă poză.');
    } finally {
      this.isUploading.set(false);
      inputEl.value = '';
    }
  }

  // Handles replacing the currently active photo with a new one from phone
  async onReplacePhotoSelected(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    const currentIndex = this.activePhotoIndex();
    if (!file || currentIndex === null) return;

    this.isUploading.set(true);
    try {
      const dataUrl = await this.barberService.compressImageFile(file);
      const updated = [...this.portfolioPhotos()];
      if (currentIndex >= 0 && currentIndex < updated.length) {
        updated[currentIndex] = dataUrl;
      } else {
        updated.push(dataUrl);
      }
      this.barberService.updatePortfolio(this.barber().slug, updated);
      this.showGalleryFeedback('✓ Poza a fost înlocuită');
    } catch {
      this.showGalleryFeedback('Eroare la înlocuirea imaginii.');
    } finally {
      this.isUploading.set(false);
      inputEl.value = '';
    }
  }

  // Deletes the currently active photo from the gallery
  deleteActivePhoto(): void {
    const currentIndex = this.activePhotoIndex();
    const list = [...this.portfolioPhotos()];
    if (currentIndex === null || currentIndex < 0 || currentIndex >= list.length) {
      return;
    }

    list.splice(currentIndex, 1);
    this.barberService.updatePortfolio(this.barber().slug, list);

    if (list.length === 0) {
      this.activePhotoIndex.set(0);
    } else if (currentIndex >= list.length) {
      this.activePhotoIndex.set(list.length - 1);
    }
    this.showGalleryFeedback('✓ Poza a fost ștearsă');
  }

  private showGalleryFeedback(msg: string): void {
    this.galleryFeedback.set(msg);
    if (this.feedbackTimer) {
      clearTimeout(this.feedbackTimer);
    }
    this.feedbackTimer = setTimeout(() => {
      this.galleryFeedback.set(null);
    }, 3500);
  }

  // Mobile touch gesture tracking for swipe navigation
  private touchStartX = 0;
  private touchStartY = 0;

  onTouchStart(event: TouchEvent): void {
    if (event.touches.length > 0) {
      this.touchStartX = event.touches[0].clientX;
      this.touchStartY = event.touches[0].clientY;
    }
  }

  onTouchEnd(event: TouchEvent): void {
    if (event.changedTouches.length > 0) {
      const deltaX = event.changedTouches[0].clientX - this.touchStartX;
      const deltaY = event.changedTouches[0].clientY - this.touchStartY;
      if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 30) {
        if (deltaX < 0) {
          this.stepPhoto(1);
        } else {
          this.stepPhoto(-1);
        }
      }
    }
  }

  onPhotoError(event: Event): void {
    const img = event.target as HTMLImageElement;
    if (img && !img.src.includes('gangstyle.jpg')) {
      img.src = '/images/gangstyle.jpg';
    }
  }

  onThumbError(event: Event): void {
    const img = event.target as HTMLImageElement;
    if (img && !img.src.includes('salon.jpg')) {
      img.src = '/images/salon.jpg';
    }
  }
}
