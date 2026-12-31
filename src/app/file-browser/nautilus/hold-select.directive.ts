import { Directive, ElementRef, inject, input, OnDestroy, output } from '@angular/core';

@Directive({
  selector: '[appHoldSelect]',
  host: {
    '(pointerdown)': 'start($event)',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'cancel()',
    '(pointercancel)': 'cancel()',
  },
})
export class HoldSelectDirective implements OnDestroy {
  readonly appHoldSelect = input.required<boolean>();
  readonly held = output<void>();
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private timer?: ReturnType<typeof setTimeout>;
  private origin?: PointerEvent;
  private suppress = false;

  // Stop Android's native menu and synthesized click before CDK opens the file menu.
  private readonly intercept = (event: MouseEvent): void => {
    if (!this.appHoldSelect() || (!this.suppress && !(this.origin && event.type === 'contextmenu')))
      return;
    if (event.type === 'click' && !event.detail) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'click') this.suppress = false;
  };

  constructor() {
    this.element.addEventListener('contextmenu', this.intercept, true);
    this.element.addEventListener('click', this.intercept, true);
  }

  start(event: PointerEvent): void {
    this.cancel();
    this.suppress = false;
    if (!this.appHoldSelect() || !event.isPrimary || event.pointerType !== 'touch') return;
    const button =
      event.target instanceof Element && event.target.closest('a,button,[role="button"]');
    if (button && button !== this.element) return;
    this.origin = event;
    this.timer = setTimeout(() => {
      if (!this.appHoldSelect()) return;
      this.suppress = true;
      this.held.emit();
    }, 450);
  }

  move(event: PointerEvent): void {
    const start = this.origin;
    if (start && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 8)
      this.cancel();
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.origin = undefined;
  }

  ngOnDestroy(): void {
    this.cancel();
    this.element.removeEventListener('contextmenu', this.intercept, true);
    this.element.removeEventListener('click', this.intercept, true);
  }
}
