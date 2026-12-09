import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, ElementRef, input, output, signal, viewChild, viewChildren } from '@angular/core';

interface SearchableSelectOption {
  ref: string;
  label: string;
  situationCount: number;
}

@Component({
  selector: 'app-searchable-select',
  templateUrl: './searchable-select.component.html',
  styleUrl: './searchable-select.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(focusout)': 'closeWhenFocusLeaves($event)',
    '(window:resize)': 'updatePopupMaxSize()'
  }
})
export class SearchableSelectComponent {
  public readonly controlId = input.required<string>();
  public readonly optionName = input.required<string>();
  public readonly options = input.required<readonly SearchableSelectOption[]>();
  public readonly value = input.required<string>();
  public readonly valueChange = output<string>();

  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('search');
  private readonly optionList = viewChild<ElementRef<HTMLUListElement>>('optionList');
  private readonly optionElements = viewChildren<ElementRef<HTMLElement>>('optionElement');
  private readonly query = signal('');
  private readonly activeRef = signal<string | undefined>(undefined);

  protected readonly open = signal(false);
  protected readonly hasMoreRowsBelow = signal(false);
  protected readonly popupMaxSize = signal<{ width: number; height: number } | undefined>(undefined);
  protected readonly selectedOption = computed(() =>
    this.options().find((option) => option.ref === this.value()) ?? this.options()[0]
  );
  protected readonly visibleOptions = computed(() => {
    const query = this.query().trim().toLowerCase();
    return this.options().filter((option) =>
      option.label.toLowerCase().includes(query) || option.ref.toLowerCase().includes(query)
    );
  });
  protected readonly activeIndex = computed(() =>
    this.visibleOptions().findIndex((option) => option.ref === this.activeRef())
  );

  public constructor(private readonly host: ElementRef<HTMLElement>) {
    afterRenderEffect(() => this.searchInput()?.nativeElement.focus());
    afterRenderEffect(() => {
      this.optionElements()[this.activeIndex()]?.nativeElement.scrollIntoView({ block: 'nearest' });
    });
    afterRenderEffect({
      read: () => {
        this.visibleOptions();
        this.popupMaxSize();
        this.updateScrollHint(this.optionList()?.nativeElement);
      }
    });
  }

  protected toggle(): void {
    if (this.open()) {
      this.close();
    } else {
      this.openMenu();
    }
  }

  protected openFromKeyboard(event: Event): void {
    event.preventDefault();
    this.openMenu();
  }

  protected updateQuery(query: string): void {
    this.query.set(query);
    this.activeRef.set(this.visibleOptions()[0]?.ref);
  }

  protected updateScrollHint(list?: HTMLUListElement): void {
    this.hasMoreRowsBelow.set(!!list && list.scrollHeight - list.clientHeight - list.scrollTop > 1);
  }

  protected handleSearchKey(event: KeyboardEvent): void {
    const options = this.visibleOptions();
    const active = this.activeIndex();
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.activeRef.set(options[Math.min(active + 1, options.length - 1)]?.ref);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.activeRef.set(options[active === -1 ? options.length - 1 : Math.max(active - 1, 0)]?.ref);
        break;
      case 'Enter':
        event.preventDefault();
        if (options[active]) this.select(options[active].ref);
        break;
      case 'Escape':
        event.preventDefault();
        this.close();
        break;
    }
  }

  protected select(ref: string): void {
    this.valueChange.emit(ref);
    this.close();
  }

  protected closeWhenFocusLeaves(event: FocusEvent): void {
    if (!this.host.nativeElement.contains(event.relatedTarget as Node | null)) {
      this.open.set(false);
    }
  }

  protected updatePopupMaxSize(): void {
    if (!this.open()) return;

    const trigger = this.trigger().nativeElement;
    const bounds = trigger.getBoundingClientRect();
    const viewport = trigger.ownerDocument.documentElement;
    this.popupMaxSize.set({
      width: Math.max(bounds.width, viewport.clientWidth - bounds.left - 8),
      height: Math.max(0, viewport.clientHeight - bounds.bottom - 12)
    });
  }

  private openMenu(): void {
    this.query.set('');
    this.activeRef.set(this.selectedOption()?.ref);
    this.open.set(true);
    this.updatePopupMaxSize();
  }

  private close(): void {
    this.open.set(false);
    this.trigger().nativeElement.focus();
  }
}
